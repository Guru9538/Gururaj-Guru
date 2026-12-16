import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { AttendanceRecord, Student } from '../types';

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export interface ExportRow {
  studentId: string;
  name: string;
  classLabel: string;
  status: 'Present' | 'Absent';
  timeDetected: string;
  confidence: string;
  method: string;
  parentPhone: string;
}

export function buildExportRows(
  students: Student[],
  dayRecords: Record<string, AttendanceRecord> | undefined
): ExportRow[] {
  const map = dayRecords ?? {};
  return students.map((s) => {
    const rec = map[s.id];
    const isPresent = rec?.status === 'Present';
    return {
      studentId: s.id,
      name: s.name,
      classLabel: `Class ${s.classLabel}`,
      status: isPresent ? 'Present' : 'Absent',
      timeDetected: isPresent ? rec.timeDetected : '-',
      confidence: isPresent ? `${rec.confidence.toFixed(1)}%` : '-',
      method: isPresent ? rec.method : '-',
      parentPhone: s.parentPhone,
    };
  });
}

export function exportAttendanceCsv(
  students: Student[],
  dayRecords: Record<string, AttendanceRecord> | undefined,
  dateIso: string,
  classFilter: string
): void {
  const rows = buildExportRows(students, dayRecords);
  const headers = [
    'Student ID',
    'Student Name',
    'Class',
    'Status',
    'Time Detected',
    'Confidence',
    'Method',
    'Parent Phone',
  ];

  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) =>
      [
        r.studentId,
        r.name,
        r.classLabel,
        r.status,
        r.timeDetected,
        r.confidence,
        r.method,
        r.parentPhone,
      ]
        .map(escapeCsvCell)
        .join(',')
    ),
  ];

  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const suffix = classFilter === 'ALL' ? 'all-classes' : `class-${classFilter}`;
  triggerDownload(blob, `trishul-attendance-${dateIso}-${suffix}.csv`);
}

export function exportAttendanceExcel(
  students: Student[],
  dayRecords: Record<string, AttendanceRecord> | undefined,
  dateIso: string,
  classFilter: string
): void {
  const rows = buildExportRows(students, dayRecords);
  const sheetData = rows.map((r) => ({
    'Student ID': r.studentId,
    'Student Name': r.name,
    Class: r.classLabel,
    Status: r.status,
    'Time Detected': r.timeDetected,
    Confidence: r.confidence,
    Method: r.method,
    'Parent Phone': r.parentPhone,
  }));

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.json_to_sheet(sheetData);
  worksheet['!cols'] = [
    { wch: 14 },
    { wch: 22 },
    { wch: 12 },
    { wch: 10 },
    { wch: 15 },
    { wch: 12 },
    { wch: 16 },
    { wch: 18 },
  ];
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Attendance');

  const arrayBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const suffix = classFilter === 'ALL' ? 'all-classes' : `class-${classFilter}`;
  triggerDownload(blob, `trishul-attendance-${dateIso}-${suffix}.xlsx`);
}

export function exportAttendancePdf(
  students: Student[],
  dayRecords: Record<string, AttendanceRecord> | undefined,
  dateIso: string,
  classFilter: string
): void {
  const rows = buildExportRows(students, dayRecords);
  const presentCount = rows.filter((r) => r.status === 'Present').length;
  const absentCount = rows.length - presentCount;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  doc.setFillColor(30, 58, 138); // #1E3A8A
  doc.rect(0, 0, doc.internal.pageSize.getWidth(), 72, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(16);
  doc.text('Trishul High School', 40, 32);
  doc.setFontSize(10);
  doc.text('AI Face Recognition Attendance Report', 40, 50);

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(10);
  const scopeLabel = classFilter === 'ALL' ? 'All Classes' : `Class ${classFilter}`;
  doc.text(`Date: ${dateIso}   |   Scope: ${scopeLabel}`, 40, 96);
  doc.text(
    `Total Enrolled: ${rows.length}   |   Present: ${presentCount}   |   Absent: ${absentCount}`,
    40,
    112
  );

  autoTable(doc, {
    startY: 128,
    head: [['Student ID', 'Name', 'Class', 'Status', 'Time', 'Confidence', 'Parent Contact']],
    body: rows.map((r) => [
      r.studentId,
      r.name,
      r.classLabel,
      r.status,
      r.timeDetected,
      r.confidence,
      r.parentPhone,
    ]),
    styles: { fontSize: 8.5, cellPadding: 5 },
    headStyles: { fillColor: [30, 58, 138], textColor: 255 },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 3) {
        if (data.cell.raw === 'Present') {
          data.cell.styles.textColor = [22, 163, 74];
          data.cell.styles.fontStyle = 'bold';
        } else {
          data.cell.styles.textColor = [220, 38, 38];
          data.cell.styles.fontStyle = 'bold';
        }
      }
    },
  });

  const suffix = classFilter === 'ALL' ? 'all-classes' : `class-${classFilter}`;
  doc.save(`trishul-attendance-${dateIso}-${suffix}.pdf`);
}

export function downloadSampleStudentsCsv(): void {
  const sample = [
    'Student ID,Name,Class,Section,Parent Phone',
    '999999415,Aadhya.N,PG,A,7975794104',
    '283721549,Aryan..B,LKG,A,7337676645',
    '267861806,Adiba,UKG,A,9686213231',
    '259334047,Akshay M Ingalalli,1,A,9380797357',
    '124710604,A Meshach Gershom,10,A,8951708032',
  ].join('\r\n');

  const blob = new Blob([`\uFEFF${sample}`], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, 'trishul-sample-students.csv');
}

export function downloadSampleStudentsExcel(): void {
  const wb = XLSX.utils.book_new();
  const sheets: Array<{ tab: string; rows: Array<Record<string, string>> }> = [
    {
      tab: 'PG',
      rows: [
        { 'Student ID': '999999415', Name: 'Aadhya.N', Class: 'PG', Section: 'A', 'Parent Phone': '7975794104' },
        { 'Student ID': '999999402', Name: 'Aarush.V', Class: 'PG', Section: 'A', 'Parent Phone': '9844070099' },
      ],
    },
    {
      tab: 'LKG',
      rows: [
        { 'Student ID': '283721549', Name: 'Aryan..B', Class: 'LKG', Section: 'A', 'Parent Phone': '7337676645' },
        { 'Student ID': '275855448', Name: 'Advith T Naik', Class: 'LKG', Section: 'B', 'Parent Phone': '7353961757' },
      ],
    },
    {
      tab: 'UKG',
      rows: [
        { 'Student ID': '267861806', Name: 'Adiba', Class: 'UKG', Section: 'A', 'Parent Phone': '9686213231' },
      ],
    },
    {
      tab: 'Class 1 to 10',
      rows: [
        { 'Student ID': '259334047', Name: 'Akshay M Ingalalli', Class: '1', Section: 'A', 'Parent Phone': '9380797357' },
        { 'Student ID': '258283347', Name: 'Adithya. J. K', Class: '2', Section: 'A', 'Parent Phone': '8618074075' },
        { 'Student ID': '235436151', Name: 'Afeefa K', Class: '3', Section: 'A', 'Parent Phone': '9844826868' },
        { 'Student ID': '237564037', Name: 'Aanya P', Class: '4', Section: 'A', 'Parent Phone': '9986158468' },
        { 'Student ID': '224279852', Name: 'Abdul Rashid', Class: '5', Section: 'A', 'Parent Phone': '9035814086' },
        { 'Student ID': '189782903', Name: 'Ajay Kumar.M', Class: '6', Section: 'A', 'Parent Phone': '7353047361' },
        { 'Student ID': '221592105', Name: 'Afiya Makandar', Class: '7', Section: 'A', 'Parent Phone': '9964258363' },
        { 'Student ID': '183059448', Name: 'Akhilesh Gowdru A', Class: '8', Section: 'A', 'Parent Phone': '8431791929' },
        { 'Student ID': '151879036', Name: 'Abubakkar Siddiq', Class: '9', Section: 'A', 'Parent Phone': '9036712491' },
        { 'Student ID': '124710604', Name: 'A Meshach Gershom', Class: '10', Section: 'A', 'Parent Phone': '8951708032' },
      ],
    },
  ];

  for (const s of sheets) {
    const ws = XLSX.utils.json_to_sheet(s.rows);
    ws['!cols'] = [{ wch: 14 }, { wch: 22 }, { wch: 10 }, { wch: 10 }, { wch: 16 }];
    XLSX.utils.book_append_sheet(wb, ws, s.tab);
  }

  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([buf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerDownload(blob, 'trishul-students-pg-to-10-template.xlsx');
}
