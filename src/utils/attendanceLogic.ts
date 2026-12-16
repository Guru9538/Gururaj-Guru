import {
  AttendanceByDate,
  AttendanceRecord,
  CsvPreviewRow,
  DetectionMethod,
  Student,
} from '../types';

export function formatDateIso(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatTimeShort(date: Date = new Date()): string {
  return date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export interface DashboardSnapshot {
  filteredStudents: Student[];
  presentList: Array<{ student: Student; record: AttendanceRecord }>;
  absentList: Student[];
  totalEnrolled: number;
  presentCount: number;
  absentCount: number;
  presentPercent: number;
  absentPercent: number;
  lastScanTime: string;
}

export function getDashboardSnapshot(
  students: Student[],
  dayRecords: Record<string, AttendanceRecord> | undefined,
  classFilter: string,
  searchQuery: string
): DashboardSnapshot {
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredStudents = students.filter((s) => {
    const classMatch = classFilter === 'ALL' || s.classLabel === classFilter;
    if (!classMatch) return false;
    if (!normalizedQuery) return true;
    return (
      s.name.toLowerCase().includes(normalizedQuery) ||
      s.id.toLowerCase().includes(normalizedQuery) ||
      s.classLabel.toLowerCase().includes(normalizedQuery) ||
      s.parentPhone.toLowerCase().includes(normalizedQuery)
    );
  });

  const records = dayRecords ?? {};
  const presentList: Array<{ student: Student; record: AttendanceRecord }> = [];
  const absentList: Student[] = [];

  for (const student of filteredStudents) {
    const rec = records[student.id];
    if (rec && rec.status === 'Present') {
      presentList.push({ student, record: rec });
    } else {
      absentList.push(student);
    }
  }

  // Sort present list by most recently detected first
  presentList.sort((a, b) => b.record.timestampIso.localeCompare(a.record.timestampIso));

  const totalEnrolled = filteredStudents.length;
  const presentCount = presentList.length;
  const absentCount = absentList.length;
  const presentPercent = totalEnrolled > 0 ? Math.round((presentCount / totalEnrolled) * 100) : 0;
  const absentPercent = totalEnrolled > 0 ? Math.round((absentCount / totalEnrolled) * 100) : 0;

  // Determine last scan time across filtered present records (or overall day records)
  let lastScanTime = 'No scans yet';
  if (presentList.length > 0) {
    lastScanTime = presentList[0].record.timeDetected;
  }

  return {
    filteredStudents,
    presentList,
    absentList,
    totalEnrolled,
    presentCount,
    absentCount,
    presentPercent,
    absentPercent,
    lastScanTime,
  };
}

export interface MarkPresentResult {
  updatedDayRecords: Record<string, AttendanceRecord>;
  newlyMarked: boolean;
  record: AttendanceRecord;
}

/**
 * Marks a student present for a specific date.
 * Enforces no duplicate attendance record for the same student on the same day.
 */
export function markStudentPresent(
  dayRecords: Record<string, AttendanceRecord> | undefined,
  studentId: string,
  date: string,
  options: {
    confidence: number;
    method: DetectionMethod;
    now?: Date;
  }
): MarkPresentResult {
  const existingMap = dayRecords ?? {};
  const existing = existingMap[studentId];

  if (existing && existing.status === 'Present') {
    return {
      updatedDayRecords: existingMap,
      newlyMarked: false,
      record: existing,
    };
  }

  const now = options.now ?? new Date();
  const newRecord: AttendanceRecord = {
    studentId,
    date,
    status: 'Present',
    timeDetected: formatTimeShort(now),
    timestampIso: now.toISOString(),
    confidence: Math.min(100, Math.max(0, Math.round(options.confidence * 10) / 10)),
    method: options.method,
  };

  return {
    updatedDayRecords: {
      ...existingMap,
      [studentId]: newRecord,
    },
    newlyMarked: true,
    record: newRecord,
  };
}

export interface WeeklyDayPoint {
  date: string;
  label: string;
  present: number;
  absent: number;
  total: number;
  rate: number;
}

export function getWeeklyAttendanceSeries(
  students: Student[],
  attendanceByDate: AttendanceByDate,
  referenceDateIso: string,
  classFilter: string = 'ALL',
  daysCount: number = 7
): WeeklyDayPoint[] {
  const scopedStudents = students.filter(
    (s) => classFilter === 'ALL' || s.classLabel === classFilter
  );
  const total = scopedStudents.length;
  const scopedIds = new Set(scopedStudents.map((s) => s.id));

  const [year, month, day] = referenceDateIso.split('-').map(Number);
  const baseDate = new Date(year, (month || 1) - 1, day || 1);
  const points: WeeklyDayPoint[] = [];

  for (let offset = daysCount - 1; offset >= 0; offset--) {
    const dt = new Date(baseDate);
    dt.setDate(baseDate.getDate() - offset);
    const iso = formatDateIso(dt);
    const dayRecs = attendanceByDate[iso] ?? {};

    let present = 0;
    for (const sid of scopedIds) {
      if (dayRecs[sid]?.status === 'Present') {
        present++;
      }
    }

    const absent = Math.max(0, total - present);
    const rate = total > 0 ? Math.round((present / total) * 100) : 0;
    const label = dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

    points.push({
      date: iso,
      label,
      present,
      absent,
      total,
      rate,
    });
  }

  return points;
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

/**
 * Parses CSV content with columns: Student ID, Name, Class, Section, Parent Phone
 */
export function parseStudentsCsv(csvText: string): CsvPreviewRow[] {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) return [];

  const firstCells = splitCsvLine(lines[0]).map((c) => c.toLowerCase());
  const hasHeader =
    firstCells[0]?.includes('student') ||
    firstCells[0]?.includes('id') ||
    firstCells[1]?.includes('name');

  const dataLines = hasHeader ? lines.slice(1) : lines;
  const seenIds = new Set<string>();
  const rows: CsvPreviewRow[] = [];

  for (const line of dataLines) {
    const cells = splitCsvLine(line);
    const studentId = (cells[0] ?? '').trim();
    const name = (cells[1] ?? '').trim();
    const className = (cells[2] ?? '').trim().replace(/^class\s+/i, '');
    const section = (cells[3] ?? 'A').trim().toUpperCase();
    const parentPhone = (cells[4] ?? '').trim();

    let error: string | undefined;
    if (!studentId) {
      error = 'Missing Student ID';
    } else if (seenIds.has(studentId.toUpperCase())) {
      error = 'Duplicate Student ID in CSV';
    } else if (!name) {
      error = 'Missing Student Name';
    } else if (!className) {
      error = 'Missing Class';
    } else if (!parentPhone) {
      error = 'Missing Parent Phone';
    }

    if (studentId) seenIds.add(studentId.toUpperCase());

    rows.push({
      studentId,
      name,
      className,
      section: section || 'A',
      parentPhone,
      valid: !error,
      error,
    });
  }

  return rows;
}

function buildIdMatcher(candidateIds: string[]): (filename: string) => { id: string; isExact: boolean } | null {
  const exactMap = new Map<string, string>();
  const uniqueSorted: Array<{ id: string; upper: string }> = [];
  const seen = new Set<string>();

  for (const rawId of candidateIds) {
    const id = rawId.trim();
    if (!id) continue;
    const upper = id.toUpperCase();
    if (seen.has(upper)) continue;
    seen.add(upper);
    exactMap.set(upper, id);
    uniqueSorted.push({ id, upper });
  }

  // Sort longer IDs first so prefix checks never match a shorter prefix prematurely
  uniqueSorted.sort((a, b) => b.upper.length - a.upper.length);

  return (filename: string) => {
    const baseName = filename.split('/').pop()?.split('\\').pop() ?? filename;
    const stem = baseName.replace(/\.[^.]+$/, '').trim().toUpperCase();
    if (!stem) return null;

    const exact = exactMap.get(stem);
    if (exact) {
      return { id: exact, isExact: true };
    }

    for (const candidate of uniqueSorted) {
      if (
        stem.startsWith(`${candidate.upper}_`) ||
        stem.startsWith(`${candidate.upper}-`) ||
        stem.startsWith(`${candidate.upper} `) ||
        stem.startsWith(`${candidate.upper}(`)
      ) {
        return { id: candidate.id, isExact: false };
      }
    }

    return null;
  };
}

/**
 * Matches a photo filename (e.g., "Faces/999999415.jpg" or "THS-8A-01_front.png")
 * strictly against valid Student IDs. Returns null when the ID is wrong/unrecognized.
 */
export function matchFilenameToStudentId(
  filename: string,
  candidateIds: string[]
): string | null {
  return buildIdMatcher(candidateIds)(filename)?.id ?? null;
}

export interface BatchPhotoMatchResult<T extends { filename: string }> {
  matchedById: Record<string, T & { studentId: string; isExact: boolean }>;
  unmatched: T[];
}

/**
 * Batch-matches uploaded photo files strictly against valid Student IDs.
 * Wrong/unmatched IDs are collected into `unmatched` so they are never uploaded.
 */
export function matchPhotoBatchToIds<T extends { filename: string }>(
  items: T[],
  candidateIds: string[]
): BatchPhotoMatchResult<T> {
  const matchFn = buildIdMatcher(candidateIds);
  const matchedById: Record<string, T & { studentId: string; isExact: boolean }> = {};
  const unmatched: T[] = [];

  for (const item of items) {
    const hit = matchFn(item.filename);
    if (!hit) {
      unmatched.push(item);
      continue;
    }

    const existing = matchedById[hit.id];
    if (!existing || (!existing.isExact && hit.isExact)) {
      matchedById[hit.id] = {
        ...item,
        studentId: hit.id,
        isExact: hit.isExact,
      };
    }
  }

  return { matchedById, unmatched };
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(12, trimmed.length - 4))}${trimmed.slice(-4)}`;
}

const ROMAN_MAP: Record<string, string> = {
  I: '1',
  II: '2',
  III: '3',
  IV: '4',
  V: '5',
  VI: '6',
  VII: '7',
  VIII: '8',
  IX: '9',
  X: '10',
  XI: '11',
  XII: '12',
};

/**
 * Normalizes class and section values across PG, Nursery, LKG, UKG, and Class 1..12.
 * Examples: "Play Group" -> PG/A, "8A" -> 8/A, "Class 10 - B" -> 10/B, "VIII" -> 8/A.
 */
export function normalizeClassAndSection(
  rawClass: string,
  rawSection?: string
): { className: string; section: string; classLabel: string } {
  let cls = String(rawClass ?? '')
    .trim()
    .replace(/^(class|grade|std|standard)\s*[:.-]?\s*/i, '')
    .trim();
  let sec = String(rawSection ?? '')
    .trim()
    .replace(/^(sec|section)\s*[:.-]?\s*/i, '')
    .toUpperCase();

  // Extract trailing section from formats like "8A", "10 - B", "Class 10 Sec B", "PG-A"
  if (!sec) {
    const prePrimaryMatch = cls.match(
      /^(play\s*group|playgroup|p\.g\.?|pg|nursery|nur|l\.k\.g\.?|lkg|u\.k\.g\.?|ukg)\s*[-\s/]*([a-z])$/i
    );
    if (prePrimaryMatch) {
      cls = prePrimaryMatch[1];
      sec = prePrimaryMatch[2].toUpperCase();
    } else {
      const numSecMatch = cls.match(
        /^(\d{1,2})\s*(?:st|nd|rd|th)?\s*(?:[-\s/]+|(?:sec|section)\s*[:.-]?\s*)?([a-z])$/i
      );
      if (numSecMatch) {
        cls = numSecMatch[1];
        sec = numSecMatch[2].toUpperCase();
      }
    }
  }

  const upperCls = cls.replace(/\./g, '').replace(/\s+/g, ' ').trim().toUpperCase();

  if (upperCls === 'PG' || upperCls === 'PLAY GROUP' || upperCls === 'PLAYGROUP') {
    cls = 'PG';
  } else if (upperCls === 'NUR' || upperCls === 'NURSERY') {
    cls = 'Nursery';
  } else if (upperCls === 'LKG' || upperCls === 'PP1' || upperCls === 'LOWER KG') {
    cls = 'LKG';
  } else if (upperCls === 'UKG' || upperCls === 'PP2' || upperCls === 'UPPER KG') {
    cls = 'UKG';
  } else if (ROMAN_MAP[upperCls]) {
    cls = ROMAN_MAP[upperCls];
  } else {
    const ordinal = upperCls.match(/^(\d{1,2})(?:ST|ND|RD|TH)$/);
    if (ordinal) {
      cls = ordinal[1];
    } else if (/^\d{1,2}$/.test(upperCls)) {
      cls = String(Number(upperCls));
    }
  }

  const cleanSec = sec ? sec.slice(0, 2) : 'A';
  const classLabel = cls ? `${cls}${cleanSec}` : '';

  return {
    className: cls,
    section: cleanSec,
    classLabel,
  };
}

function classRank(classLabel: string): [number, string] {
  const { className, section } = normalizeClassAndSection(classLabel);
  const upper = className.toUpperCase();
  if (upper === 'PG') return [-4, section];
  if (upper === 'NURSERY') return [-3, section];
  if (upper === 'LKG') return [-2, section];
  if (upper === 'UKG') return [-1, section];
  const n = Number(className);
  if (!Number.isNaN(n) && n > 0) return [n, section];
  return [999, classLabel];
}

export function sortClassLabels(labels: string[]): string[] {
  return [...labels].sort((a, b) => {
    const [ra, sa] = classRank(a);
    const [rb, sb] = classRank(b);
    if (ra !== rb) return ra - rb;
    return sa.localeCompare(sb);
  });
}

function isLikelyClassSheetName(sheetName: string): boolean {
  const cleaned = sheetName.trim();
  if (!cleaned) return false;
  if (/^(sheet\d+|students?|roster|summary|all|master|index)$/i.test(cleaned)) {
    return false;
  }
  const { className } = normalizeClassAndSection(cleaned);
  return /^(PG|Nursery|LKG|UKG|\d{1,2})$/i.test(className);
}

/**
 * Parses a 2D array (from an Excel worksheet or CSV) into validated student preview rows.
 * Supports PG through Class 10, class-wise worksheet tabs, flexible column names,
 * and automatic Student ID generation when an Excel sheet omits an ID column.
 */
export function parseStudentMatrix(
  matrix: unknown[][],
  sheetName: string = '',
  seenIds: Set<string> = new Set<string>()
): CsvPreviewRow[] {
  const cleanedRows = matrix
    .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []))
    .filter((r) => r.some((cell) => cell.length > 0));

  if (cleanedRows.length === 0) return [];

  const headerTokens = [
    'name',
    'student',
    'id',
    'roll',
    'adm',
    'class',
    'grade',
    'std',
    'section',
    'sec',
    'phone',
    'mobile',
    'contact',
  ];

  let headerRowIdx = -1;
  for (let i = 0; i < Math.min(8, cleanedRows.length); i++) {
    const rowLower = cleanedRows[i].map((c) => c.toLowerCase());
    const hits = rowLower.filter((cell) =>
      headerTokens.some((tok) => cell.includes(tok))
    ).length;
    if (hits >= 2) {
      headerRowIdx = i;
      break;
    }
  }

  let idCol = 0;
  let nameCol = 1;
  let classCol = 2;
  let sectionCol = 3;
  let phoneCol = 4;
  let startIdx = 0;

  if (headerRowIdx >= 0) {
    startIdx = headerRowIdx + 1;
    const hdr = cleanedRows[headerRowIdx].map((h) => h.toLowerCase().trim());

    const findCol = (patterns: RegExp[]): number =>
      hdr.findIndex((h) => patterns.some((p) => p.test(h)));

    idCol = findCol([
      /student[\s_-]*id/i,
      /admission/i,
      /adm[\s._-]*no/i,
      /roll[\s._-]*(no|num|number)?/i,
      /reg[\s._-]*(no|id)?/i,
      /sats/i,
      /^id$/i,
    ]);
    nameCol = findCol([/student[\s_-]*name/i, /full[\s_-]*name/i, /pupil/i, /\bname\b/i]);
    classCol = findCol([/^class$/i, /class[\s_-]*name/i, /\bgrade\b/i, /\bstd\b/i, /standard/i]);
    sectionCol = findCol([/^sec$/i, /section/i, /division/i, /\bdiv\b/i]);
    phoneCol = findCol([
      /parent[\s_-]*(phone|mobile|contact)/i,
      /father[\s_-]*(phone|mobile)/i,
      /mother[\s_-]*(phone|mobile)/i,
      /mobile/i,
      /phone/i,
      /contact/i,
    ]);
  }

  const sheetClassHint = isLikelyClassSheetName(sheetName) ? sheetName : '';
  const results: CsvPreviewRow[] = [];
  let autoSeq = 1;

  for (let r = startIdx; r < cleanedRows.length; r++) {
    const row = cleanedRows[r];
    const name = nameCol >= 0 ? (row[nameCol] ?? '').trim() : '';
    const rawId = idCol >= 0 ? (row[idCol] ?? '').trim() : '';
    const rawClass = classCol >= 0 ? (row[classCol] ?? '').trim() : '';
    const rawSection = sectionCol >= 0 ? (row[sectionCol] ?? '').trim() : '';
    const rawPhone = phoneCol >= 0 ? (row[phoneCol] ?? '').trim() : '';

    // Skip footer/summary rows or repeated empty rows
    if (!name && !rawId) continue;
    if (/^(total|grand total|summary|count)\b/i.test(name)) continue;

    const classSource = rawClass || sheetClassHint;
    const { className, section, classLabel } = normalizeClassAndSection(
      classSource,
      rawSection
    );

    let studentId = rawId;
    if (!studentId && name && className) {
      const prefix = `THS-${classLabel.toUpperCase()}`;
      let candidate = `${prefix}-${String(autoSeq).padStart(2, '0')}`;
      while (seenIds.has(candidate.toUpperCase())) {
        autoSeq++;
        candidate = `${prefix}-${String(autoSeq).padStart(2, '0')}`;
      }
      studentId = candidate;
      autoSeq++;
    }

    let error: string | undefined;
    if (!name) {
      error = 'Missing Student Name';
    } else if (!className) {
      error = 'Missing Class (PG–10)';
    } else if (!studentId) {
      error = 'Missing Student ID';
    } else if (seenIds.has(studentId.toUpperCase())) {
      error = 'Duplicate Student ID';
    }

    if (studentId) {
      seenIds.add(studentId.toUpperCase());
    }

    results.push({
      studentId,
      name,
      className,
      section: section || 'A',
      parentPhone: rawPhone || 'Not provided',
      valid: !error,
      error,
    });
  }

  return results;
}

