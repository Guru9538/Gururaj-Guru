export type PageId =
  | 'dashboard'
  | 'live-monitor'
  | 'import-enroll'
  | 'students'
  | 'history'
  | 'settings'
  | 'audit-log';

export type SchoolClass = '8A' | '9A' | '10A';

export interface Student {
  id: string; // e.g. 999999415 or THS-8A-01
  rollNo?: string;
  name: string;
  className: string; // e.g. 'PG', 'LKG', 'UKG', '1'..'10'
  section: string; // e.g. 'A', 'B'
  classLabel: string; // e.g. '8A', '9A', '10A'
  parentPhone: string;
  photoUrl: string;
  biometricEnrolled: boolean;
  enrolledAt?: string;
  parentalConsent: boolean;
}

export type DetectionMethod = 'AI Face Scan' | 'Manual Override' | 'Simulated Scan' | 'Edge Agent AI';

export interface AttendanceRecord {
  studentId: string;
  date: string; // YYYY-MM-DD
  status: 'Present' | 'Absent';
  timeDetected: string; // e.g. '08:14 AM'
  timestampIso: string;
  confidence: number; // 0 - 100
  method: DetectionMethod;
}

export type AttendanceByDate = Record<string, Record<string, AttendanceRecord>>;

export interface AuditLogEntry {
  id: string;
  timestamp: string; // ISO string
  actor: string;
  action:
    | 'MANUAL_MARK_PRESENT'
    | 'AUTO_FACE_DETECTED'
    | 'BULK_ENROLLMENT'
    | 'STUDENT_UPDATED'
    | 'PHOTO_REPLACED'
    | 'BIOMETRICS_DELETED'
    | 'STUDENTS_CLEARED'
    | 'SETTINGS_UPDATED'
    | 'ADMIN_LOGIN'
    | 'REPORT_EXPORTED'
    | 'EDGE_AGENT_EVENT';
  target: string;
  details: string;
}

export interface AppSettings {
  awsAccessKey: string;
  awsSecretKey: string;
  awsRegion: string;
  s3Bucket: string;
  portalApiUrl: string;
  portalApiKey: string;
  confidenceThreshold: number; // default 90
  scanIntervalSeconds: number; // default 4
  demoMode: boolean; // default false (Live Mode)
  secretsSaved: boolean;
  lastSavedAt?: string;
}

export interface AdminUser {
  email: string;
  name: string;
  role: string;
  loggedInAt: string;
}

export interface DetectedFaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  studentId: string | null;
  studentName: string;
  confidence: number;
  matched: boolean;
}

export interface CsvPreviewRow {
  studentId: string;
  name: string;
  className: string;
  section: string;
  parentPhone: string;
  valid: boolean;
  error?: string;
  matchedPhotoName?: string;
  matchedPhotoDataUrl?: string;
}

export interface EnrollResult {
  studentId: string;
  name: string;
  success: boolean;
  message: string;
}

export interface EdgeCameraInfo {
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
  isLive: boolean;
  createdAt: string;
}

export interface EdgeRecognitionEventRecord {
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

