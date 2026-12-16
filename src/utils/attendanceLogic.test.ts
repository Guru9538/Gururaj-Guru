import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDashboardSnapshot,
  getWeeklyAttendanceSeries,
  markStudentPresent,
  maskSecret,
  matchFilenameToStudentId,
  matchPhotoBatchToIds,
  normalizeClassAndSection,
  parseStudentMatrix,
  parseStudentsCsv,
  sortClassLabels,
} from './attendanceLogic';
import { AttendanceByDate, AttendanceRecord, Student } from '../types';

const SAMPLE_STUDENTS: Student[] = [
  {
    id: 'THS-8A-01',
    name: 'Aarav Sharma',
    className: '8',
    section: 'A',
    classLabel: '8A',
    parentPhone: '+91 98765 11001',
    photoUrl: 'data:image/svg+xml;utf8,test',
    biometricEnrolled: true,
    parentalConsent: true,
  },
  {
    id: 'THS-8A-02',
    name: 'Ananya Patel',
    className: '8',
    section: 'A',
    classLabel: '8A',
    parentPhone: '+91 98765 11002',
    photoUrl: 'data:image/svg+xml;utf8,test',
    biometricEnrolled: true,
    parentalConsent: true,
  },
  {
    id: 'THS-9A-01',
    name: 'Rohan Verma',
    className: '9',
    section: 'A',
    classLabel: '9A',
    parentPhone: '+91 98765 11003',
    photoUrl: 'data:image/svg+xml;utf8,test',
    biometricEnrolled: true,
    parentalConsent: true,
  },
];

test('getDashboardSnapshot computes KPIs and respects class & search filters', () => {
  const dayRecords: Record<string, AttendanceRecord> = {
    'THS-8A-01': {
      studentId: 'THS-8A-01',
      date: '2026-12-16',
      status: 'Present',
      timeDetected: '08:15 AM',
      timestampIso: '2026-12-16T08:15:00.000Z',
      confidence: 96.4,
      method: 'AI Face Scan',
    },
  };

  const allSnap = getDashboardSnapshot(SAMPLE_STUDENTS, dayRecords, 'ALL', '');
  assert.equal(allSnap.totalEnrolled, 3);
  assert.equal(allSnap.presentCount, 1);
  assert.equal(allSnap.absentCount, 2);
  assert.equal(allSnap.presentPercent, 33);
  assert.equal(allSnap.absentPercent, 67);
  assert.equal(allSnap.lastScanTime, '08:15 AM');

  const class9Snap = getDashboardSnapshot(SAMPLE_STUDENTS, dayRecords, '9A', '');
  assert.equal(class9Snap.totalEnrolled, 1);
  assert.equal(class9Snap.presentCount, 0);
  assert.equal(class9Snap.absentCount, 1);

  const searchSnap = getDashboardSnapshot(SAMPLE_STUDENTS, dayRecords, 'ALL', 'Ananya');
  assert.equal(searchSnap.totalEnrolled, 1);
  assert.equal(searchSnap.absentList[0].id, 'THS-8A-02');
});

test('markStudentPresent prevents duplicate attendance on the same day', () => {
  const t1 = new Date('2026-12-16T08:30:00.000Z');
  const first = markStudentPresent(undefined, 'THS-8A-02', '2026-12-16', {
    confidence: 95.2,
    method: 'AI Face Scan',
    now: t1,
  });

  assert.equal(first.newlyMarked, true);
  assert.equal(first.updatedDayRecords['THS-8A-02'].status, 'Present');

  const t2 = new Date('2026-12-16T09:00:00.000Z');
  const duplicate = markStudentPresent(first.updatedDayRecords, 'THS-8A-02', '2026-12-16', {
    confidence: 99.1,
    method: 'Manual Override',
    now: t2,
  });

  assert.equal(duplicate.newlyMarked, false);
  assert.equal(duplicate.record.timestampIso, first.record.timestampIso);
  assert.equal(duplicate.record.method, 'AI Face Scan');
});

test('parseStudentsCsv validates headers, rows, and duplicate IDs', () => {
  const csv = [
    'Student ID,Name,Class,Section,Parent Phone',
    'THS-8A-09,Vivaan Joshi,8,A,+91 98111 22334',
    'THS-8A-09,Duplicate Boy,8,A,+91 98111 22335',
    ',Missing Id,9,A,+91 98111 22336',
    'THS-9A-10,Kavya Menon,Class 9,a,+91 98111 22337',
  ].join('\n');

  const rows = parseStudentsCsv(csv);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].valid, true);
  assert.equal(rows[0].className, '8');
  assert.equal(rows[1].valid, false);
  assert.equal(rows[1].error, 'Duplicate Student ID in CSV');
  assert.equal(rows[2].valid, false);
  assert.equal(rows[2].error, 'Missing Student ID');
  assert.equal(rows[3].valid, true);
  assert.equal(rows[3].className, '9');
  assert.equal(rows[3].section, 'A');
});

test('matchFilenameToStudentId handles exact stems, Windows paths, and rejects wrong IDs', () => {
  const ids = ['THS-8A-01', 'THS-8A-10', '999999415', '119216936'];
  assert.equal(matchFilenameToStudentId('photos/THS-8A-10.jpg', ids), 'THS-8A-10');
  assert.equal(matchFilenameToStudentId('THS-8A-01_front.png', ids), 'THS-8A-01');
  assert.equal(matchFilenameToStudentId('Faces\\999999415.jpg', ids), '999999415');
  assert.equal(matchFilenameToStudentId('C:\\Users\\User\\Downloads\\Faces\\119216936 (1).png', ids), '119216936');
  // Wrong / extra-digit / partial IDs must NOT match
  assert.equal(matchFilenameToStudentId('9999994151.jpg', ids), null);
  assert.equal(matchFilenameToStudentId('99999941.jpg', ids), null);
  assert.equal(matchFilenameToStudentId('unknown_person.jpg', ids), null);
});

test('matchPhotoBatchToIds keeps valid IDs and filters out wrong-ID files', () => {
  const ids = ['999999415', '283721549', '119216936'];
  const files = [
    { filename: 'Faces/999999415_old.jpg', tag: 'suffix' },
    { filename: 'Faces/999999415.jpg', tag: 'exact' },
    { filename: 'Faces/WRONG_ID_999.jpg', tag: 'wrong1' },
    { filename: 'Faces/283721549.png', tag: 'valid2' },
    { filename: 'Faces/1192169369.jpg', tag: 'wrong_extra_digit' },
  ];

  const result = matchPhotoBatchToIds(files, ids);
  assert.equal(Object.keys(result.matchedById).length, 2);
  assert.equal(result.matchedById['999999415']?.tag, 'exact');
  assert.equal(result.matchedById['283721549']?.filename, 'Faces/283721549.png');
  assert.deepEqual(
    result.unmatched.map((f) => f.filename),
    ['Faces/WRONG_ID_999.jpg', 'Faces/1192169369.jpg']
  );
});

test('getWeeklyAttendanceSeries returns 7 daily attendance points', () => {
  const attendanceByDate: AttendanceByDate = {
    '2026-12-16': {
      'THS-8A-01': {
        studentId: 'THS-8A-01',
        date: '2026-12-16',
        status: 'Present',
        timeDetected: '08:10 AM',
        timestampIso: '2026-12-16T08:10:00.000Z',
        confidence: 94,
        method: 'AI Face Scan',
      },
      'THS-9A-01': {
        studentId: 'THS-9A-01',
        date: '2026-12-16',
        status: 'Present',
        timeDetected: '08:12 AM',
        timestampIso: '2026-12-16T08:12:00.000Z',
        confidence: 92,
        method: 'AI Face Scan',
      },
    },
  };

  const series = getWeeklyAttendanceSeries(SAMPLE_STUDENTS, attendanceByDate, '2026-12-16', 'ALL', 7);
  assert.equal(series.length, 7);
  assert.equal(series[6].date, '2026-12-16');
  assert.equal(series[6].present, 2);
  assert.equal(series[6].absent, 1);
  assert.equal(series[6].rate, 67);
});

test('maskSecret masks sensitive keys while preserving last 4 characters', () => {
  assert.equal(maskSecret('AKIAIOSFODNN7EXAMPLE'), '••••••••••••MPLE');
  assert.equal(maskSecret('abc'), '••••');
  assert.equal(maskSecret(''), '');
});

test('normalizeClassAndSection and sortClassLabels handle PG through Class 10 accurately', () => {
  assert.deepEqual(normalizeClassAndSection('Play Group'), {
    className: 'PG',
    section: 'A',
    classLabel: 'PGA',
  });
  assert.deepEqual(normalizeClassAndSection('Class 10 - B'), {
    className: '10',
    section: 'B',
    classLabel: '10B',
  });
  assert.deepEqual(normalizeClassAndSection('VIII'), {
    className: '8',
    section: 'A',
    classLabel: '8A',
  });

  const sorted = sortClassLabels(['10A', '2A', 'LKG', 'PGA', '1A', 'Nursery', 'UKGB']);
  assert.deepEqual(sorted, ['PGA', 'Nursery', 'LKG', 'UKGB', '1A', '2A', '10A']);
});

test('parseStudentMatrix supports class-wise Excel tabs without explicit Class or ID columns', () => {
  const sharedSeen = new Set<string>();
  const pgRows = parseStudentMatrix(
    [
      ['Trishul High School - PG Roster'],
      ['Student Name', 'Parent Mobile'],
      ['Riya Gowda', '+91 99001 11223'],
      ['Kiran Rao', '+91 99001 11224'],
      ['Total Students', '2'],
    ],
    'PG',
    sharedSeen
  );

  assert.equal(pgRows.length, 2);
  assert.equal(pgRows[0].valid, true);
  assert.equal(pgRows[0].className, 'PG');
  assert.equal(pgRows[0].section, 'A');
  assert.equal(pgRows[0].studentId, 'THS-PGA-01');
  assert.equal(pgRows[1].studentId, 'THS-PGA-02');

  const class10Rows = parseStudentMatrix(
    [
      ['Adm No', 'Full Name', 'Grade', 'Sec', 'Contact'],
      ['THS-10B-01', 'Aryan Kulkarni', 'Class 10', 'b', '9845012345'],
    ],
    'Sheet1',
    sharedSeen
  );

  assert.equal(class10Rows.length, 1);
  assert.equal(class10Rows[0].valid, true);
  assert.equal(class10Rows[0].className, '10');
  assert.equal(class10Rows[0].section, 'B');
});

