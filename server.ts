import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  DEFAULT_CLOUD_POLICY,
  EDGE_POLICY_VERSION,
  EdgeCameraStateSummary,
  isEdgeCameraLive,
  isValidJpegBytes,
  validateEdgeRecognitionEvent,
} from './src/utils/edgeAttendanceValidation.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Ephemeral in-memory signing secret fallback when SESSION_SECRET env is unset
const SESSION_SIGNING_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const DATA_DIR = path.resolve(__dirname, '.edge-agent-data');
const CAMERAS_FILE = resolveInDir(DATA_DIR, 'cameras.json');
const ADMIN_AUTH_FILE = resolveInDir(DATA_DIR, 'admin-auth.json');
const EDGE_AGENT_TEMPLATE_DIR = path.resolve(__dirname, 'src', 'edgeAgent');

const EDGE_AGENT_ALLOWLIST = [
  'trishul_edge_agent.py',
  'agent_config.py',
  'config.example.yaml',
  'requirements.txt',
  'README.md',
  'CLOUD_FAR_TIER.md',
  'install.bat',
  'enroll.bat',
  'start.bat',
  'update.bat',
  'diagnose.bat',
  'coverage.bat',
  'setup-autostart.bat',
  'remove-autostart.bat',
] as const;

function resolveInDir(baseDir: string, filename: string): string {
  const safeBase = path.resolve(baseDir);
  const resolved = path.resolve(safeBase, filename);
  if (!resolved.startsWith(safeBase + path.sep)) {
    throw new Error('Unsafe file path rejected.');
  }
  return resolved;
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  ensureDataDir();
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

interface StoredCameraRecord {
  cameraId: string;
  name: string;
  rtspUrl: string;
  direction: 'ENTRY' | 'EXIT' | 'BIDIRECTIONAL';
  enabled: boolean;
  deviceKeyHash: string;
  createdAt: string;
}

interface StoredAdminCredential {
  email: string;
  salt: string;
  passwordHash: string;
  createdAt: string;
}

interface EdgeRuntimeState {
  rtspConnected: boolean;
  fps: number;
  agentVersion: string;
  detections: number;
  lastHeartbeatAt: string | null;
  lastSnapshotAt: string | null;
  snapshotSeq: number;
}

interface StoredEdgeEvent {
  eventUid: string;
  cameraId: string;
  studentId: string;
  recognitionTime: string;
  confidencePct: number;
  tier: 'NEAR' | 'FAR_AGGREGATED';
  attendanceId: string | null;
  attendanceStatus: string;
  detail: string;
  receivedAt: string;
}

function hashDeviceKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

function timingSafeHexEquals(aHex: string, bHex: string): boolean {
  const aBuf = Buffer.from(aHex, 'hex');
  const bBuf = Buffer.from(bHex, 'hex');
  if (aBuf.length === 0 || aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function loadStoredCameras(): StoredCameraRecord[] {
  try {
    if (!fs.existsSync(CAMERAS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(CAMERAS_FILE, 'utf8'));
    return Array.isArray(parsed) ? (parsed as StoredCameraRecord[]) : [];
  } catch {
    return [];
  }
}

function saveStoredCameras(list: StoredCameraRecord[]): void {
  atomicWriteJson(CAMERAS_FILE, list);
}

function loadAdminCreds(): StoredAdminCredential | null {
  try {
    if (!fs.existsSync(ADMIN_AUTH_FILE)) return null;
    const parsed = JSON.parse(fs.readFileSync(ADMIN_AUTH_FILE, 'utf8')) as StoredAdminCredential;
    if (parsed && parsed.email && parsed.salt && parsed.passwordHash) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function verifyScryptPassword(password: string, saltHex: string, expectedHashHex: string): boolean {
  const derived = crypto.scryptSync(password, saltHex, 64).toString('hex');
  return timingSafeHexEquals(derived, expectedHashHex);
}

function signSessionToken(email: string): string {
  const payload = {
    sub: email,
    role: 'Principal Admin',
    exp: Date.now() + 12 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(token: string): { sub: string; role: string } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      sub?: string;
      role?: string;
      exp?: number;
    };
    if (!parsed.sub || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
      return null;
    }
    return { sub: parsed.sub, role: parsed.role || 'Principal Admin' };
  } catch {
    return null;
  }
}

function sanitizeCameraId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
  return cleaned.slice(0, 32);
}

function sanitizeRtspUrlInput(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '0';
  if (/^\d{1,2}$/.test(trimmed)) return trimmed;
  if (/^(rtsp|rtsps|http|https):\/\/[^\s]+$/i.test(trimmed)) {
    return trimmed;
  }
  throw new Error('Camera URL must be rtsp://..., http(s)://..., or a local camera index like 0.');
}

interface SyncedPortalStudent {
  id: string;
  name: string;
  className: string;
  section: string;
  classLabel: string;
  parentPhone: string;
  photoUrl: string;
  biometricEnrolled: boolean;
  parentalConsent: boolean;
}

function validateExternalPortalOrigin(rawUrl: string): string {
  const trimmed = (rawUrl || 'https://trishulschool.in').trim();
  const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  if (parsed.protocol !== 'https:') {
    throw new Error('Portal URL must use HTTPS.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.endsWith('.internal') ||
    host.endsWith('.local')
  ) {
    throw new Error('Internal or private network portal URLs are not allowed.');
  }
  return parsed.origin;
}

function normalizePhoneInput(rawPhone: string): string {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits;
}

async function fetchJsonWithAuth(
  url: string,
  token: string
): Promise<{ status: number; data: unknown }> {
  const resp = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });
  let data: unknown = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }
  return { status: resp.status, data };
}

async function fetchImageAsDataUrl(url: string, token: string): Promise<string | null> {
  try {
    const resp = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!resp.ok) return null;
    const contentType = resp.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) return null;
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > 2_500_000) return null;
    return `data:${contentType.split(';')[0]};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

function extractStudentsArray(payload: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(payload)) {
    return payload as Array<Record<string, unknown>>;
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    for (const key of ['students', 'rows', 'roster', 'items', 'data']) {
      if (Array.isArray(obj[key])) {
        return obj[key] as Array<Record<string, unknown>>;
      }
    }
  }
  return [];
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function runWorker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  }

  const runners = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () =>
    runWorker()
  );
  await Promise.all(runners);
  return results;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // In-memory runtime state for live Edge Agent telemetry, snapshots, and events
  let camerasStore: StoredCameraRecord[] = loadStoredCameras();
  const runtimeState = new Map<string, EdgeRuntimeState>();
  const latestSnapshots = new Map<string, { jpeg: Buffer; updatedAt: string; seq: number }>();
  const processedEventsByUid = new Map<string, Record<string, unknown>>();
  const recentEdgeEvents: StoredEdgeEvent[] = [];

  function getOrInitRuntime(cameraId: string): EdgeRuntimeState {
    let st = runtimeState.get(cameraId);
    if (!st) {
      st = {
        rtspConnected: false,
        fps: 0,
        agentVersion: '',
        detections: 0,
        lastHeartbeatAt: null,
        lastSnapshotAt: null,
        snapshotSeq: 0,
      };
      runtimeState.set(cameraId, st);
    }
    return st;
  }

  function toCameraSummary(rec: StoredCameraRecord): EdgeCameraStateSummary & { isLive: boolean } {
    const rt = getOrInitRuntime(rec.cameraId);
    const summary: EdgeCameraStateSummary = {
      cameraId: rec.cameraId,
      name: rec.name,
      rtspUrl: rec.rtspUrl,
      direction: rec.direction,
      enabled: rec.enabled,
      rtspConnected: rt.rtspConnected,
      fps: rt.fps,
      agentVersion: rt.agentVersion,
      detections: rt.detections,
      lastHeartbeatAt: rt.lastHeartbeatAt,
      lastSnapshotAt: rt.lastSnapshotAt,
      snapshotSeq: rt.snapshotSeq,
      createdAt: rec.createdAt,
    };
    return {
      ...summary,
      isLive: isEdgeCameraLive(summary),
    };
  }

  function requireAdminBearer(req: Request, res: Response, next: NextFunction) {
    const header = req.header('authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (!match) {
      res.status(401).json({ error: 'Administrator sign-in required.' });
      return;
    }
    const claims = verifySessionToken(match[1]);
    if (!claims) {
      res.status(401).json({ error: 'Session expired. Please sign in again.' });
      return;
    }
    (req as Request & { adminUser?: { sub: string; role: string } }).adminUser = claims;
    next();
  }

  function authenticateDeviceKey(cameraIdRaw: string, deviceKeyRaw: string): StoredCameraRecord | null {
    const cameraId = sanitizeCameraId(cameraIdRaw);
    const deviceKey = String(deviceKeyRaw || '').trim();
    if (!cameraId || !deviceKey) return null;
    const rec = camerasStore.find((c) => c.cameraId === cameraId);
    if (!rec) return null;
    const incomingHash = hashDeviceKey(deviceKey);
    if (!timingSafeHexEquals(incomingHash, rec.deviceKeyHash)) {
      return null;
    }
    return rec;
  }

  // ── Public Health Check (expected by trishul_edge_agent.py) ──────────
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, policy: EDGE_POLICY_VERSION });
  });

  // ── Server-verified Admin Session Auth ───────────────────────────────
  app.get('/api/auth/status', (_req: Request, res: Response) => {
    const envPass = (process.env.ADMIN_PASSCODE || '').trim();
    const stored = loadAdminCreds();
    res.json({
      configured: Boolean(envPass) || Boolean(stored),
      emailHint: stored?.email || 'admin@trishul.in',
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { email?: string; password?: string };
    const email = String(body.email || '').trim().toLowerCase() || 'admin@trishul.in';
    const password = String(body.password || '');

    if (!password) {
      res.status(400).json({ error: 'Enter your administrator password.' });
      return;
    }

    const envPass = (process.env.ADMIN_PASSCODE || '').trim();
    if (envPass) {
      const a = crypto.createHash('sha256').update(password, 'utf8').digest('hex');
      const b = crypto.createHash('sha256').update(envPass, 'utf8').digest('hex');
      if (!timingSafeHexEquals(a, b)) {
        res.status(401).json({ error: 'Invalid administrator credentials.' });
        return;
      }
      const token = signSessionToken(email);
      res.json({
        token,
        user: {
          email,
          name: 'School Administrator',
          role: 'Principal Admin',
          loggedInAt: new Date().toISOString(),
        },
      });
      return;
    }

    const existing = loadAdminCreds();
    if (existing) {
      const emailOk = email === existing.email.toLowerCase();
      const passOk = verifyScryptPassword(password, existing.salt, existing.passwordHash);
      if (!emailOk || !passOk) {
        res.status(401).json({ error: 'Invalid email or administrator passcode.' });
        return;
      }
      const token = signSessionToken(existing.email);
      res.json({
        token,
        user: {
          email: existing.email,
          name: 'School Administrator',
          role: 'Principal Admin',
          loggedInAt: new Date().toISOString(),
        },
      });
      return;
    }

    // First-run atomic bootstrap when ADMIN_PASSCODE env is unset and no admin exists yet
    if (password.length < 6) {
      res.status(400).json({ error: 'Choose an administrator passcode with at least 6 characters.' });
      return;
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex');
    const record: StoredAdminCredential = {
      email,
      salt,
      passwordHash,
      createdAt: new Date().toISOString(),
    };
    atomicWriteJson(ADMIN_AUTH_FILE, record);

    const token = signSessionToken(email);
    res.json({
      token,
      claimed: true,
      user: {
        email,
        name: 'School Administrator',
        role: 'Principal Admin',
        loggedInAt: new Date().toISOString(),
      },
    });
  });

  // ── Edge Agent Endpoints (Device-Key Authenticated) ──────────────────
  app.post('/api/v1/attendance/camera-heartbeat', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const cameraId = String(body.camera_id || '');
    const deviceKey = req.header('x-device-key') || '';
    const cam = authenticateDeviceKey(cameraId, deviceKey);
    if (!cam) {
      res.status(401).json({ error: 'Invalid camera_id or X-Device-Key.' });
      return;
    }

    const rt = getOrInitRuntime(cam.cameraId);
    rt.fps = typeof body.fps === 'number' && Number.isFinite(body.fps) ? body.fps : rt.fps;
    rt.rtspConnected = Boolean(body.rtsp_connected);
    rt.agentVersion = String(body.agent_version || rt.agentVersion || '');
    if (typeof body.detections === 'number' && Number.isFinite(body.detections)) {
      rt.detections += Math.max(0, Math.round(body.detections));
    }
    rt.lastHeartbeatAt = new Date().toISOString();

    res.json({
      ok: true,
      camera_id: cam.cameraId,
      attendance_policy: {
        ai_enabled: DEFAULT_CLOUD_POLICY.ai_enabled,
        camera_enabled: cam.enabled && DEFAULT_CLOUD_POLICY.camera_enabled,
        attendance_start: DEFAULT_CLOUD_POLICY.attendance_start,
        attendance_close: DEFAULT_CLOUD_POLICY.attendance_close,
        afternoon_enabled: DEFAULT_CLOUD_POLICY.afternoon_enabled,
        pm_attendance_start: DEFAULT_CLOUD_POLICY.pm_attendance_start,
        pm_attendance_close: DEFAULT_CLOUD_POLICY.pm_attendance_close,
      },
      local_ai_policy: {
        version: EDGE_POLICY_VERSION,
        supported_versions: [EDGE_POLICY_VERSION],
        min_similarity: DEFAULT_CLOUD_POLICY.min_similarity,
        far_min_similarity: DEFAULT_CLOUD_POLICY.far_min_similarity,
        far_tier_enabled: true,
      },
    });
  });

  app.post(
    '/api/v1/attendance/camera-snapshot',
    express.raw({ type: ['image/jpeg', 'application/octet-stream'], limit: '5mb' }),
    (req: Request, res: Response) => {
      const cameraId = String(req.query.camera_id || '');
      const deviceKey = req.header('x-device-key') || '';
      const cam = authenticateDeviceKey(cameraId, deviceKey);
      if (!cam) {
        res.status(401).json({ error: 'Invalid camera_id or X-Device-Key.' });
        return;
      }

      if (!Buffer.isBuffer(req.body) || !isValidJpegBytes(req.body)) {
        res.status(400).json({ error: 'Snapshot body must be valid JPEG image bytes.' });
        return;
      }

      const rt = getOrInitRuntime(cam.cameraId);
      const nextSeq = rt.snapshotSeq + 1;
      const nowIso = new Date().toISOString();
      rt.snapshotSeq = nextSeq;
      rt.lastSnapshotAt = nowIso;
      if (!rt.lastHeartbeatAt) {
        rt.lastHeartbeatAt = nowIso;
      }
      rt.rtspConnected = true;

      latestSnapshots.set(cam.cameraId, {
        jpeg: req.body,
        updatedAt: nowIso,
        seq: nextSeq,
      });

      res.json({
        ok: true,
        camera_id: cam.cameraId,
        seq: nextSeq,
        bytes: req.body.byteLength,
      });
    }
  );

  app.post('/api/v1/attendance/face-recognition', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const cameraId = String(body.camera_id || '');
    const deviceKey = req.header('x-device-key') || '';
    const cam = authenticateDeviceKey(cameraId, deviceKey);
    if (!cam) {
      res.status(401).json({ error: 'Invalid camera_id or X-Device-Key.' });
      return;
    }

    const eventUid = String(body.event_uid || '').trim();
    if (eventUid && processedEventsByUid.has(eventUid)) {
      const cached = processedEventsByUid.get(eventUid)!;
      res.json({
        ...cached,
        attendance_status:
          cached.success === true ? 'ALREADY_MARKED' : cached.attendance_status,
      });
      return;
    }

    const validation = validateEdgeRecognitionEvent(body, {
      ...DEFAULT_CLOUD_POLICY,
      camera_enabled: cam.enabled && DEFAULT_CLOUD_POLICY.camera_enabled,
    });

    if (!validation.validRequest) {
      res.status(validation.httpStatus).json({
        success: false,
        detail: validation.detail,
      });
      return;
    }

    const studentId = String(body.student_id || '').trim();
    const attendanceId =
      validation.accepted && validation.attendanceStatus !== 'EXIT_LOGGED'
        ? `EDGE-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
        : null;

    const responsePayload: Record<string, unknown> = {
      success: validation.accepted,
      attendance_id: attendanceId,
      attendance_status: validation.attendanceStatus,
      detail: validation.detail,
      tier: validation.tier,
      confidence_pct: validation.confidencePct,
    };

    if (eventUid) {
      processedEventsByUid.set(eventUid, responsePayload);
    }

    recentEdgeEvents.unshift({
      eventUid,
      cameraId: cam.cameraId,
      studentId,
      recognitionTime: String(body.recognition_time || new Date().toISOString()),
      confidencePct: validation.confidencePct,
      tier: validation.tier,
      attendanceId,
      attendanceStatus: validation.attendanceStatus,
      detail: validation.detail,
      receivedAt: new Date().toISOString(),
    });
    if (recentEdgeEvents.length > 200) {
      recentEdgeEvents.length = 200;
    }

    res.json(responsePayload);
  });

  // ── Admin Camera & Edge Agent Management Routes (Bearer Authenticated) ──
  app.get('/api/v1/cameras', requireAdminBearer, (_req: Request, res: Response) => {
    res.json({
      cameras: camerasStore.map(toCameraSummary),
    });
  });

  app.post('/api/v1/cameras', requireAdminBearer, (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as {
        cameraId?: string;
        name?: string;
        rtspUrl?: string;
        direction?: string;
      };
      const name = String(body.name || 'Classroom Camera 1').trim().slice(0, 60);
      const customId = sanitizeCameraId(body.cameraId || '');
      const cameraId =
        customId || `CAM_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

      if (camerasStore.some((c) => c.cameraId === cameraId)) {
        res.status(409).json({ error: `Camera ID ${cameraId} already exists.` });
        return;
      }

      const rtspUrl = sanitizeRtspUrlInput(body.rtspUrl || '0');
      const dirRaw = String(body.direction || 'ENTRY').toUpperCase();
      const direction: 'ENTRY' | 'EXIT' | 'BIDIRECTIONAL' =
        dirRaw === 'EXIT' || dirRaw === 'BIDIRECTIONAL' ? dirRaw : 'ENTRY';

      const deviceKey = crypto.randomBytes(24).toString('hex');
      const rec: StoredCameraRecord = {
        cameraId,
        name: name || cameraId,
        rtspUrl,
        direction,
        enabled: true,
        deviceKeyHash: hashDeviceKey(deviceKey),
        createdAt: new Date().toISOString(),
      };
      camerasStore = [rec, ...camerasStore];
      saveStoredCameras(camerasStore);

      res.status(201).json({
        camera: toCameraSummary(rec),
        deviceKey,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid camera details.' });
    }
  });

  app.post('/api/v1/cameras/:cameraId/rotate-key', requireAdminBearer, (req: Request, res: Response) => {
    const targetId = sanitizeCameraId(String(req.params.cameraId || ''));
    const idx = camerasStore.findIndex((c) => c.cameraId === targetId);
    if (idx === -1) {
      res.status(404).json({ error: 'Camera not found.' });
      return;
    }

    const body = (req.body ?? {}) as { rtspUrl?: string; name?: string; direction?: string };
    const current = camerasStore[idx];
    let nextRtsp = current.rtspUrl;
    if (typeof body.rtspUrl === 'string' && body.rtspUrl.trim()) {
      try {
        nextRtsp = sanitizeRtspUrlInput(body.rtspUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid RTSP URL.' });
        return;
      }
    }

    const deviceKey = crypto.randomBytes(24).toString('hex');
    const updated: StoredCameraRecord = {
      ...current,
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 60) : current.name,
      rtspUrl: nextRtsp,
      direction:
        body.direction === 'EXIT' || body.direction === 'BIDIRECTIONAL' || body.direction === 'ENTRY'
          ? body.direction
          : current.direction,
      deviceKeyHash: hashDeviceKey(deviceKey),
    };
    camerasStore[idx] = updated;
    saveStoredCameras(camerasStore);

    res.json({
      camera: toCameraSummary(updated),
      deviceKey,
    });
  });

  app.delete('/api/v1/cameras/:cameraId', requireAdminBearer, (req: Request, res: Response) => {
    const targetId = sanitizeCameraId(String(req.params.cameraId || ''));
    const before = camerasStore.length;
    camerasStore = camerasStore.filter((c) => c.cameraId !== targetId);
    if (camerasStore.length === before) {
      res.status(404).json({ error: 'Camera not found.' });
      return;
    }
    saveStoredCameras(camerasStore);
    runtimeState.delete(targetId);
    latestSnapshots.delete(targetId);
    res.json({ ok: true });
  });

  app.get('/api/v1/attendance/edge-events', requireAdminBearer, (_req: Request, res: Response) => {
    res.json({
      cameras: camerasStore.map(toCameraSummary),
      events: recentEdgeEvents.slice(0, 40),
      serverTime: new Date().toISOString(),
    });
  });

  app.get(
    '/api/v1/attendance/camera-snapshot/:cameraId',
    requireAdminBearer,
    (req: Request, res: Response) => {
      const targetId = sanitizeCameraId(String(req.params.cameraId || ''));
      const snap = latestSnapshots.get(targetId);
      if (!snap) {
        res.status(404).json({ error: 'No live snapshot uploaded by this camera yet.' });
        return;
      }
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.send(snap.jpeg);
    }
  );

  app.get('/api/v1/edge-agent/template-files', requireAdminBearer, (_req: Request, res: Response) => {
    try {
      const files: Record<string, string> = {};
      for (const fileName of EDGE_AGENT_ALLOWLIST) {
        const fullPath = resolveInDir(EDGE_AGENT_TEMPLATE_DIR, fileName);
        if (fs.existsSync(fullPath)) {
          files[fileName] = fs.readFileSync(fullPath, 'utf8');
        }
      }
      res.json({
        ok: true,
        version: '1.5.3',
        policyVersion: EDGE_POLICY_VERSION,
        files,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to read Edge Agent package templates.',
      });
    }
  });

  // ── Existing Trishul School Portal Sync ──────────────────────────────
  app.post('/api/trishul-portal/sync', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as {
        portalUrl?: string;
        phone?: string;
        password?: string;
        token?: string;
      };

      const origin = validateExternalPortalOrigin(body.portalUrl || 'https://trishulschool.in');
      let authToken = String(body.token || '').trim();

      if (!authToken) {
        const phone = normalizePhoneInput(body.phone || '');
        const password = String(body.password || '');
        if (!phone || !password) {
          res.status(400).json({
            error: 'Enter your Trishul Portal mobile number and password (or an active Bearer token).',
          });
          return;
        }

        const loginResp = await fetch(`${origin}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ phone, password }),
        });

        const loginData = (await loginResp.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;

        if (!loginResp.ok || !loginData || typeof loginData.token !== 'string') {
          const detail =
            (loginData && (loginData.detail || loginData.message || loginData.error)) ||
            'Invalid portal mobile number or password.';
          res.status(loginResp.status === 401 || loginResp.status === 403 ? 401 : 400).json({
            error: String(detail),
          });
          return;
        }

        authToken = loginData.token;
      }

      const [rosterRes, studentsRes, searchRes] = await Promise.all([
        fetchJsonWithAuth(`${origin}/api/admin/face-enrollment/roster`, authToken),
        fetchJsonWithAuth(`${origin}/api/students`, authToken),
        fetchJsonWithAuth(`${origin}/api/admin/face-attendance/students-search?q=`, authToken),
      ]);

      if (
        rosterRes.status === 401 &&
        studentsRes.status === 401 &&
        searchRes.status === 401
      ) {
        res.status(401).json({
          error: 'Portal session rejected or expired (401). Please sign in again with Teacher/Admin credentials.',
        });
        return;
      }

      const rawRecords = [
        ...extractStudentsArray(rosterRes.data),
        ...extractStudentsArray(studentsRes.data),
        ...extractStudentsArray(searchRes.data),
      ];

      const mergedMap = new Map<string, Record<string, unknown>>();
      for (const rec of rawRecords) {
        const key = String(
          rec.student_id || rec.roll_number || rec.admission_no || rec.id || ''
        ).trim();
        if (!key) continue;
        const existing = mergedMap.get(key) || {};
        mergedMap.set(key, { ...existing, ...rec });
      }

      const mergedList = Array.from(mergedMap.entries());
      if (mergedList.length === 0) {
        res.status(404).json({
          error: 'Connected to the portal, but no student records were returned for this account.',
        });
        return;
      }

      const syncedStudents: SyncedPortalStudent[] = await mapWithConcurrency(
        mergedList,
        6,
        async ([key, rec]) => {
          const internalId = String(rec.id || rec.student_id || key);
          const studentCode = String(
            rec.roll_number || rec.student_id || rec.admission_no || internalId
          ).trim();
          const name = String(rec.name || rec.full_name || rec.student_name || studentCode).trim();
          const rawClass = String(rec.class_name || rec.grade || rec.class || '8')
            .replace(/^Class\s+/i, '')
            .trim();
          const rawSection = String(rec.section || rec.division || 'A').trim();
          const classLabel = `${rawClass}${rawSection}`;
          const parentPhone = String(
            rec.parent_phone || rec.father_phone || rec.mother_phone || rec.phone || 'Not provided'
          ).trim();

          let photoDataUrl = '';
          const enrollmentDetail = await fetchJsonWithAuth(
            `${origin}/api/admin/face-enrollment/students/${encodeURIComponent(
              String(rec.student_id || internalId)
            )}`,
            authToken
          );
          if (
            enrollmentDetail.status === 200 &&
            enrollmentDetail.data &&
            typeof enrollmentDetail.data === 'object'
          ) {
            const detailObj = enrollmentDetail.data as Record<string, unknown>;
            const photos = Array.isArray(detailObj.photos)
              ? (detailObj.photos as Array<Record<string, unknown>>)
              : [];
            const activePhoto = photos.find(
              (p) => p && p.status === 'active' && p.photo_id
            ) || photos[0];
            if (activePhoto && activePhoto.photo_id) {
              const fetched = await fetchImageAsDataUrl(
                `${origin}/api/admin/face-enrollment/photos/${encodeURIComponent(
                  String(activePhoto.photo_id)
                )}`,
                authToken
              );
              if (fetched) photoDataUrl = fetched;
            }
          }

          if (!photoDataUrl && (rec.has_photo || rec.id)) {
            const fetchedProfile = await fetchImageAsDataUrl(
              `${origin}/api/profile/photo/${encodeURIComponent(internalId)}`,
              authToken
            );
            if (fetchedProfile) photoDataUrl = fetchedProfile;
          }

          const consentObj =
            rec.consent && typeof rec.consent === 'object'
              ? (rec.consent as Record<string, unknown>)
              : null;
          const parentalConsent = consentObj ? Boolean(consentObj.consent) : true;

          return {
            id: studentCode,
            name,
            className: rawClass || '8',
            section: rawSection || 'A',
            classLabel,
            parentPhone,
            photoUrl: photoDataUrl,
            biometricEnrolled: Boolean(photoDataUrl) || Boolean(rec.photo_count),
            parentalConsent,
          };
        }
      );

      const photoCount = syncedStudents.filter((s) => Boolean(s.photoUrl)).length;
      res.json({
        ok: true,
        portalOrigin: origin,
        count: syncedStudents.length,
        photoCount,
        students: syncedStudents,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Portal sync failed.';
      res.status(400).json({ error: msg });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Trishul Attendance server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
