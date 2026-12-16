import {
  AppSettings,
  AttendanceByDate,
  AuditLogEntry,
  Student,
} from '../types';
import { createStudentAvatarDataUrl } from '../utils/avatars';
import { TRISHUL_PG_TO_10_ROSTER } from './trishulRoster';

export function createSeedStudents(): Student[] {
  return TRISHUL_PG_TO_10_ROSTER.map((s) => ({
    id: s.id,
    rollNo: s.rollNo,
    name: s.name,
    className: s.className,
    section: s.section,
    classLabel: `${s.className}${s.section}`,
    parentPhone: s.parentPhone,
    photoUrl: createStudentAvatarDataUrl(s.id, s.name, s.isFemale),
    biometricEnrolled: true,
    enrolledAt: '2026-12-16T14:41:00.000Z',
    parentalConsent: true,
  }));
}

export function createSeedAttendance(_students: Student[]): AttendanceByDate {
  return {};
}

export function createSeedAuditLog(): AuditLogEntry[] {
  const now = new Date().toISOString();

  return [
    {
      id: 'AUD-1001',
      timestamp: now,
      actor: 'admin@trishul.in',
      action: 'BULK_ENROLLMENT',
      target: '655 Students (PG – Class 10)',
      details:
        'Loaded Trishul High School class-wise student roster from Play Group (PG) through Class 10 (24 sections) and removed demo sample data.',
    },
  ];
}

export const DEFAULT_SETTINGS: AppSettings = {
  awsAccessKey: '',
  awsSecretKey: '',
  awsRegion: 'ap-south-1',
  s3Bucket: 'trishul-attendance-faces-prod',
  portalApiUrl: 'https://trishulschool.in/api/v1/attendance',
  portalApiKey: '',
  confidenceThreshold: 90,
  scanIntervalSeconds: 4,
  demoMode: false,
  secretsSaved: false,
};
