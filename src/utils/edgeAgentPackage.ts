import JSZip from 'jszip';
import { Student } from '../types';

function isRasterStudentPhoto(photoUrl?: string): boolean {
  return Boolean(photoUrl && !photoUrl.startsWith('data:image/svg+xml'));
}

export interface EdgeAgentConfigParams {
  apiBase: string;
  cameraId: string;
  deviceKey: string;
  rtspUrl: string;
  direction?: 'ENTRY' | 'EXIT' | 'BIDIRECTIONAL';
  liveViewIntervalSeconds?: number;
}

function escapeYamlDoubleQuoted(val: string): string {
  return String(val ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ');
}

export function renderEdgeAgentConfigYaml(params: EdgeAgentConfigParams): string {
  const apiBase = escapeYamlDoubleQuoted(params.apiBase.replace(/\/+$/, ''));
  const cameraId = escapeYamlDoubleQuoted(params.cameraId.trim());
  const deviceKey = escapeYamlDoubleQuoted(params.deviceKey.trim() || 'PASTE_DEVICE_KEY');
  const rtspUrl = escapeYamlDoubleQuoted(params.rtspUrl.trim() || '0');
  const direction = params.direction || 'ENTRY';
  const interval = Math.max(2, Math.round(params.liveViewIntervalSeconds ?? 3));

  return `config_revision: 4
api_base: "${apiBase}"

face:
  det_size: 640
  det_size_fallback: 480
  max_detect_ms: 900
  keep_det_size_min_width: 2560
  min_face_px: 55
  max_embeds_per_cycle: 16
  det_thresh: 0.5
  hires_pass: true
  hires_rois:
    - [0.0, 0.0, 1.0, 0.6]
  hires_target_px: 18
  hires_max_pixels: 3000000
  hires_idle_cycles: 5
  hires_idle_every: 10
  provider: auto

far:
  enabled: true
  min_face_px: 32
  minimum_similarity: 0.48
  confirm_hits: 3
  minimum_margin: 0.10
  min_samples: 3
  min_span_seconds: 10
  max_samples: 12
  window_seconds: 180
  min_agreement: 0.6
  unknown_similarity: 0.30
  flip_tta: false

recognition:
  present_confidence: 0.70
  review_resend_if_stronger_by: 0.05
  sample_fps: 3
  minimum_similarity: 0.45
  strong_similarity: 0.55
  minimum_margin: 0.08
  required_hits: 2
  window_size: 5
  window_seconds: 30
  window_revisits: 4
  evidence_window_max_seconds: 180
  confirmed_recheck_seconds: 60
  low_detail_similarity_bonus: 0.03
  low_detail_extra_hits: 1
  fastpath_enabled: true
  fastpath_similarity: 0.52
  fastpath_margin: 0.16
  fastpath_min_face_px: 55
  fastpath_low_detail_bonus: 0.06
  cooldown_seconds: 60
  review_cooldown_seconds: 900
  once_per_day: true
  clahe: false
  debug_recognition: false
  batch_embed_enabled: true
  track_embed_max_fails: 3
  track_embed_cooldown_seconds: 20
  db_write_queue_max: 5000

tracking:
  ttl_seconds: 12
  iou_match: 0.30
  center_match_ratio: 0.75
  health_abnormal_cycles: 3

rtsp:
  stall_seconds: 8
  stable_seconds: 10
  max_frame_age_seconds: 2
  expected_min_width: 1920
  hw_decode: true

live_view:
  enabled: true
  interval_seconds: ${interval}
  jpeg_quality: 65
  max_width: 960

cameras:
  - camera_id: "${cameraId}"
    device_key: "${deviceKey}"
    rtsp_url: "${rtspUrl}"
    direction: "${direction}"
`;
}

function parseDataUrlImage(dataUrl: string): { ext: string; base64: string } | null {
  const match = /^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i.exec(dataUrl);
  if (!match) return null;
  const rawExt = match[1].toLowerCase();
  return {
    ext: rawExt === 'jpeg' ? 'jpg' : rawExt,
    base64: match[2],
  };
}

export async function assembleEdgeAgentZip(options: {
  templateFiles: Record<string, string>;
  configYaml: string;
  students?: Student[];
}): Promise<{ blob: Blob; bundledPhotoCount: number; fileCount: number }> {
  const zip = new JSZip();
  const root = zip.folder('trishul-edge-agent');
  if (!root) {
    throw new Error('Could not initialize Edge Agent zip folder.');
  }

  let fileCount = 0;
  for (const [name, content] of Object.entries(options.templateFiles)) {
    root.file(name, content);
    fileCount++;
  }

  root.file('config.yaml', options.configYaml);
  fileCount++;

  const facesFolder = root.folder('faces');
  let bundledPhotoCount = 0;
  if (facesFolder && Array.isArray(options.students)) {
    for (const student of options.students) {
      if (!isRasterStudentPhoto(student.photoUrl)) continue;
      const parsed = parseDataUrlImage(student.photoUrl);
      if (!parsed) continue;
      const safeId = student.id.replace(/[^A-Za-z0-9_-]/g, '');
      if (!safeId) continue;
      facesFolder.file(`${safeId}.${parsed.ext}`, parsed.base64, { base64: true });
      bundledPhotoCount++;
    }
  }

  if (facesFolder && bundledPhotoCount === 0) {
    facesFolder.file(
      'README.txt',
      'Place student photos here named as <STUDENT_ID>.jpg (for example 119244173.jpg), then run enroll.bat.\n'
    );
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  return { blob, bundledPhotoCount, fileCount };
}
