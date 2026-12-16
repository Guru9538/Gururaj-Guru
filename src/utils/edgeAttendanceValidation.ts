export const EDGE_POLICY_VERSION = 'arcface-v3';

export interface EdgeRecognitionSample {
  student_id: string;
  observed_at?: string;
  score: number;
  margin: number;
  face_size_px?: number;
  aggregated?: boolean;
}

export interface EdgeRecognitionDiagnostics {
  policy_version?: string;
  agent_version?: string;
  best_score?: number;
  second_score?: number;
  margin?: number;
  confirmations?: number;
  face_size_px?: number;
  det_score?: number;
  evidence_window_s?: number;
  revisit_s?: number;
  recognition_tier?: 'NEAR' | 'FAR_AGGREGATED' | string;
  aggregated_samples?: number;
  attempts_in_window?: number;
  unknown_attempts?: number;
  samples?: EdgeRecognitionSample[];
}

export interface EdgeRecognitionPayload {
  camera_id: string;
  student_id: string;
  recognition_time?: string;
  confidence?: number;
  direction?: 'ENTRY' | 'EXIT' | 'BIDIRECTIONAL' | string;
  recognition_source?: string;
  event_uid: string;
  dedupe_scope?: string;
  snapshot_b64?: string;
  diagnostics?: EdgeRecognitionDiagnostics;
}

export interface CloudAttendancePolicy {
  ai_enabled: boolean;
  camera_enabled: boolean;
  attendance_start: string;
  attendance_close: string;
  afternoon_enabled: boolean;
  pm_attendance_start: string;
  pm_attendance_close: string;
  min_similarity: number;
  far_min_similarity: number;
}

export const DEFAULT_CLOUD_POLICY: CloudAttendancePolicy = {
  ai_enabled: true,
  camera_enabled: true,
  attendance_start: '00:00',
  attendance_close: '23:59',
  afternoon_enabled: false,
  pm_attendance_start: '13:00',
  pm_attendance_close: '17:00',
  min_similarity: 0.40,
  far_min_similarity: 0.40,
};

export interface EdgeValidationResult {
  validRequest: boolean;
  httpStatus: number;
  attendanceStatus:
    | 'PRESENT'
    | 'LATE'
    | 'ALREADY_MARKED'
    | 'PENDING_REVIEW'
    | 'LOW_CONFIDENCE'
    | 'EXIT_LOGGED'
    | 'AI_ATTENDANCE_DISABLED'
    | 'CAMERA_DISABLED';
  accepted: boolean;
  confidencePct: number;
  tier: 'NEAR' | 'FAR_AGGREGATED';
  detail: string;
}

export interface EdgeCameraStateSummary {
  cameraId: string;
  name: string;
  rtspUrl: string;
  direction: 'ENTRY' | 'EXIT' | 'BIDIRECTIONAL';
  enabled: boolean;
  rtspConnected: boolean;
  fps: number;
  agentVersion: string;
  detections: number;
  lastHeartbeatAt: string | null;
  lastSnapshotAt: string | null;
  snapshotSeq: number;
  createdAt: string;
}

export function normalizeConfidencePct(rawConfidence?: number, bestScore?: number): number {
  if (typeof rawConfidence === 'number' && Number.isFinite(rawConfidence) && rawConfidence > 0) {
    const scaled = rawConfidence <= 1 ? rawConfidence * 100 : rawConfidence;
    return Number(Math.min(99.9, Math.max(0, scaled)).toFixed(1));
  }
  if (typeof bestScore === 'number' && Number.isFinite(bestScore)) {
    const pct = Math.min(0.5 + bestScore / 2, 0.99) * 100;
    return Number(Math.max(0, pct).toFixed(1));
  }
  return 0;
}

export function isValidJpegBytes(bytes: Uint8Array | Buffer): boolean {
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

export function isEdgeCameraLive(
  cam: Pick<
    EdgeCameraStateSummary,
    'enabled' | 'rtspConnected' | 'lastHeartbeatAt' | 'lastSnapshotAt' | 'snapshotSeq'
  >,
  nowMs: number = Date.now()
): boolean {
  if (!cam.enabled) return false;
  const hbMs = cam.lastHeartbeatAt ? Date.parse(cam.lastHeartbeatAt) : NaN;
  const snapMs = cam.lastSnapshotAt ? Date.parse(cam.lastSnapshotAt) : NaN;
  const recentHb = Number.isFinite(hbMs) && nowMs - hbMs <= 45_000;
  const recentSnap = Number.isFinite(snapMs) && nowMs - snapMs <= 25_000;
  if (recentSnap) return true;
  if (cam.rtspConnected && recentHb) return true;
  if (recentHb && cam.snapshotSeq > 0 && Number.isFinite(snapMs) && nowMs - snapMs <= 60_000) {
    return true;
  }
  return false;
}

export function validateEdgeRecognitionEvent(
  payload: Partial<EdgeRecognitionPayload>,
  policy: CloudAttendancePolicy = DEFAULT_CLOUD_POLICY
): EdgeValidationResult {
  if (
    !payload ||
    typeof payload.camera_id !== 'string' ||
    !payload.camera_id.trim() ||
    typeof payload.student_id !== 'string' ||
    !payload.student_id.trim() ||
    typeof payload.event_uid !== 'string' ||
    !payload.event_uid.trim()
  ) {
    return {
      validRequest: false,
      httpStatus: 400,
      attendanceStatus: 'LOW_CONFIDENCE',
      accepted: false,
      confidencePct: 0,
      tier: 'NEAR',
      detail: 'Missing required camera_id, student_id, or event_uid.',
    };
  }

  const diag = payload.diagnostics ?? {};
  const tier = diag.recognition_tier === 'FAR_AGGREGATED' ? 'FAR_AGGREGATED' : 'NEAR';
  const confidencePct = normalizeConfidencePct(payload.confidence, diag.best_score);

  if (!policy.ai_enabled) {
    return {
      validRequest: true,
      httpStatus: 200,
      attendanceStatus: 'AI_ATTENDANCE_DISABLED',
      accepted: false,
      confidencePct,
      tier,
      detail: 'AI attendance is disabled in school policy.',
    };
  }

  if (!policy.camera_enabled) {
    return {
      validRequest: true,
      httpStatus: 200,
      attendanceStatus: 'CAMERA_DISABLED',
      accepted: false,
      confidencePct,
      tier,
      detail: 'Camera attendance is disabled in school policy.',
    };
  }

  const direction = String(payload.direction || 'ENTRY').toUpperCase();
  if (direction === 'EXIT') {
    return {
      validRequest: true,
      httpStatus: 200,
      attendanceStatus: 'EXIT_LOGGED',
      accepted: true,
      confidencePct,
      tier,
      detail: 'Exit scan logged without modifying entry attendance.',
    };
  }

  if (
    diag.policy_version &&
    diag.policy_version !== EDGE_POLICY_VERSION
  ) {
    return {
      validRequest: true,
      httpStatus: 200,
      attendanceStatus: 'PENDING_REVIEW',
      accepted: false,
      confidencePct,
      tier,
      detail: `Unsupported policy_version (${diag.policy_version}); routed to review.`,
    };
  }

  const faceSize = Number(diag.face_size_px ?? 0);
  const evidenceWindow = Number(diag.evidence_window_s ?? 0);
  const bestScore = Number(diag.best_score ?? 0);
  const margin = Number(diag.margin ?? 0);
  const samples = Array.isArray(diag.samples) ? diag.samples : [];

  if (evidenceWindow > 180) {
    return {
      validRequest: true,
      httpStatus: 200,
      attendanceStatus: 'PENDING_REVIEW',
      accepted: false,
      confidencePct,
      tier,
      detail: 'Recognition evidence is outside the 180s confirmation window.',
    };
  }

  if (tier === 'FAR_AGGREGATED') {
    if (faceSize < 32 || faceSize >= 55) {
      return {
        validRequest: true,
        httpStatus: 200,
        attendanceStatus: 'PENDING_REVIEW',
        accepted: false,
        confidencePct,
        tier,
        detail: 'Back-bench FAR_AGGREGATED face size must be between 32 and 54 px.',
      };
    }
    if (samples.length < 3) {
      return {
        validRequest: true,
        httpStatus: 200,
        attendanceStatus: 'PENDING_REVIEW',
        accepted: false,
        confidencePct,
        tier,
        detail: 'Back-bench FAR_AGGREGATED requires at least 3 aggregated samples.',
      };
    }
    const minFarSim = policy.far_min_similarity;
    const allConsistent = samples.every(
      (s) =>
        s &&
        s.student_id === payload.student_id &&
        s.aggregated === true &&
        Number(s.score) >= minFarSim &&
        Number(s.margin) >= 0.10
    );
    if (!allConsistent) {
      return {
        validRequest: true,
        httpStatus: 200,
        attendanceStatus: 'PENDING_REVIEW',
        accepted: false,
        confidencePct,
        tier,
        detail: 'Back-bench FAR_AGGREGATED samples did not meet similarity, margin, or consistency rules.',
      };
    }
    return {
      validRequest: true,
      httpStatus: 200,
      attendanceStatus: 'PRESENT',
      accepted: true,
      confidencePct,
      tier,
      detail: 'Back bench (aggregated) confirmation accepted.',
    };
  }

  // NEAR tier validation
  if (faceSize < 55) {
    return {
      validRequest: true,
      httpStatus: 200,
      attendanceStatus: 'PENDING_REVIEW',
      accepted: false,
      confidencePct,
      tier,
      detail: 'Face size below 55 px for NEAR tier; use FAR_AGGREGATED or verify manually.',
    };
  }

  if (bestScore < policy.min_similarity || margin < 0.08) {
    return {
      validRequest: true,
      httpStatus: 200,
      attendanceStatus: 'LOW_CONFIDENCE',
      accepted: false,
      confidencePct,
      tier,
      detail: 'Local evidence does not meet similarity or runner-up margin requirements.',
    };
  }

  if (samples.some((s) => s && s.student_id && s.student_id !== payload.student_id)) {
    return {
      validRequest: true,
      httpStatus: 200,
      attendanceStatus: 'PENDING_REVIEW',
      accepted: false,
      confidencePct,
      tier,
      detail: 'Conflicting student candidate inside evidence window.',
    };
  }

  return {
    validRequest: true,
    httpStatus: 200,
    attendanceStatus: 'PRESENT',
    accepted: true,
    confidencePct,
    tier,
    detail: 'Local AI recognition verified and marked Present.',
  };
}
