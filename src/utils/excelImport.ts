import * as XLSX from 'xlsx';
import { CsvPreviewRow } from '../types';
import { parseStudentMatrix } from './attendanceLogic';

export interface ParsedRosterFile {
  rows: CsvPreviewRow[];
  sheetNames: string[];
}

/**
 * Parses an uploaded Excel (.xlsx, .xls) or CSV workbook across all sheets.
 * Supports both single-sheet rosters (PG..10 in a Class column) and class-wise
 * multi-sheet workbooks (tabs named PG, LKG, UKG, Class 1 .. Class 10).
 */
export async function parseStudentsFile(file: File): Promise<ParsedRosterFile> {
  const lower = file.name.toLowerCase();
  const seenIds = new Set<string>();

  if (lower.endsWith('.csv')) {
    const text = await file.text();
    const workbook = XLSX.read(text, { type: 'string' });
    const sheetNames = workbook.SheetNames;
    const rows: CsvPreviewRow[] = [];
    for (const sheetName of sheetNames) {
      const sheet = workbook.Sheets[sheetName];
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        defval: '',
        blankrows: false,
      });
      rows.push(...parseStudentMatrix(matrix, sheetName, seenIds));
    }
    return { rows, sheetNames };
  }

  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheetNames = workbook.SheetNames;
  const rows: CsvPreviewRow[] = [];

  for (const sheetName of sheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      blankrows: false,
    });
    rows.push(...parseStudentMatrix(matrix, sheetName, seenIds));
  }

  return { rows, sheetNames };
}
