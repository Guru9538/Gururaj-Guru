import {
  AdminUser,
  AppSettings,
  AttendanceByDate,
  AuditLogEntry,
  Student,
} from '../types';
import {
  createSeedAttendance,
  createSeedAuditLog,
  createSeedStudents,
  DEFAULT_SETTINGS,
} from '../data/seedData';

const KEYS = {
  AUTH: 'trishul_auth_user_v1',
  STUDENTS: 'trishul_students_v2',
  ATTENDANCE: 'trishul_attendance_v2',
  AUDIT: 'trishul_audit_log_v2',
  SETTINGS: 'trishul_settings_v2',
  LEGACY_SETTINGS: 'trishul_settings_v1',
} as const;

const IDB_NAME = 'trishul_face_attendance_db';
const IDB_STORE = 'roster_store';
const IDB_STUDENTS_KEY = 'students_v2';

function openRosterDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeStudentsToIdb(students: Student[]): Promise<void> {
  const db = await openRosterDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(students, IDB_STUDENTS_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore IDB errors gracefully
  } finally {
    db.close();
  }
}

export async function loadStudentsFromIdb(): Promise<Student[] | null> {
  const db = await openRosterDb();
  if (!db) return null;
  try {
    return await new Promise<Student[] | null>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_STUDENTS_KEY);
      req.onsuccess = () => {
        const val = req.result;
        resolve(Array.isArray(val) ? (val as Student[]) : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

function safeRead<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeWrite<T>(key: string, value: T): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function loadAuthUser(): AdminUser | null {
  return safeRead<AdminUser>(KEYS.AUTH);
}

export function saveAuthUser(user: AdminUser | null): void {
  try {
    if (!user) {
      window.localStorage.removeItem(KEYS.AUTH);
    } else {
      safeWrite(KEYS.AUTH, user);
    }
  } catch {
    // Ignore
  }
}

export function loadInitialData(): {
  students: Student[];
  attendanceByDate: AttendanceByDate;
  auditLog: AuditLogEntry[];
  settings: AppSettings;
} {
  let students = safeRead<Student[]>(KEYS.STUDENTS);
  if (!students || !Array.isArray(students)) {
    students = createSeedStudents();
    safeWrite(KEYS.STUDENTS, students);
  }

  let attendanceByDate = safeRead<AttendanceByDate>(KEYS.ATTENDANCE);
  if (!attendanceByDate || typeof attendanceByDate !== 'object') {
    attendanceByDate = createSeedAttendance(students);
    safeWrite(KEYS.ATTENDANCE, attendanceByDate);
  }

  let auditLog = safeRead<AuditLogEntry[]>(KEYS.AUDIT);
  if (!auditLog || !Array.isArray(auditLog)) {
    auditLog = createSeedAuditLog();
    safeWrite(KEYS.AUDIT, auditLog);
  }

  let settings = safeRead<AppSettings>(KEYS.SETTINGS);
  if (!settings || typeof settings !== 'object') {
    const legacy = safeRead<Partial<AppSettings>>(KEYS.LEGACY_SETTINGS);
    settings = {
      ...DEFAULT_SETTINGS,
      ...(legacy && typeof legacy === 'object' ? legacy : {}),
      demoMode: false,
    };
    safeWrite(KEYS.SETTINGS, settings);
  }

  return { students, attendanceByDate, auditLog, settings };
}

export function saveStudents(students: Student[]): void {
  const wroteFull = safeWrite(KEYS.STUDENTS, students);
  if (!wroteFull) {
    // Strip large raster data URLs from localStorage fallback; IndexedDB keeps full photos
    const compact = students.map((s) =>
      s.photoUrl && !s.photoUrl.startsWith('data:image/svg+xml')
        ? { ...s, photoUrl: '' }
        : s
    );
    safeWrite(KEYS.STUDENTS, compact);
  }
  void writeStudentsToIdb(students);
}

export function saveAttendanceByDate(attendanceByDate: AttendanceByDate): void {
  safeWrite(KEYS.ATTENDANCE, attendanceByDate);
}

export function saveAuditLog(auditLog: AuditLogEntry[]): void {
  safeWrite(KEYS.AUDIT, auditLog);
}

export function saveSettings(settings: AppSettings): void {
  safeWrite(KEYS.SETTINGS, settings);
}

export function resetAllDemoData(): {
  students: Student[];
  attendanceByDate: AttendanceByDate;
  auditLog: AuditLogEntry[];
  settings: AppSettings;
} {
  const students = createSeedStudents();
  const attendanceByDate = createSeedAttendance(students);
  const auditLog = createSeedAuditLog();
  const settings = DEFAULT_SETTINGS;

  saveStudents(students);
  saveAttendanceByDate(attendanceByDate);
  saveAuditLog(auditLog);
  saveSettings(settings);

  return { students, attendanceByDate, auditLog, settings };
}
