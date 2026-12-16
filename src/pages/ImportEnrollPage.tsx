import React, { useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Download,
  FileArchive,
  FileSpreadsheet,
  FolderOpen,
  Globe,
  ImagePlus,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { CsvPreviewRow, EnrollResult, Student } from '../types';
import { matchPhotoBatchToIds, sortClassLabels } from '../utils/attendanceLogic';
import { compressStudentPhotoBlob, createStudentAvatarDataUrl } from '../utils/avatars';
import { parseStudentsFile } from '../utils/excelImport';
import { downloadSampleStudentsCsv, downloadSampleStudentsExcel } from '../utils/exportUtils';

interface ImportEnrollPageProps {
  existingStudents: Student[];
  defaultPortalUrl?: string;
  onEnrollStudents: (
    newStudents: Student[],
    options?: { replaceExisting?: boolean; sourceLabel?: string }
  ) => void;
  onApplyMatchedPhotos: (
    photoByStudentId: Record<string, { name: string; dataUrl: string }>,
    skippedWrongIdCount: number
  ) => number;
  onClearStudents: () => void;
}

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|jfif)$/i;

export const ImportEnrollPage: React.FC<ImportEnrollPageProps> = ({
  existingStudents,
  defaultPortalUrl = 'https://trishulschool.in',
  onEnrollStudents,
  onApplyMatchedPhotos,
  onClearStudents,
}) => {
  const [portalUrl, setPortalUrl] = useState<string>(defaultPortalUrl);
  const [portalAuthMode, setPortalAuthMode] = useState<'credentials' | 'token'>('credentials');
  const [portalPhone, setPortalPhone] = useState<string>('');
  const [portalPassword, setPortalPassword] = useState<string>('');
  const [portalToken, setPortalToken] = useState<string>('');
  const [replaceDemoRoster, setReplaceDemoRoster] = useState<boolean>(true);
  const [isSyncingPortal, setIsSyncingPortal] = useState<boolean>(false);
  const [portalSyncError, setPortalSyncError] = useState<string>('');
  const [portalSyncSuccess, setPortalSyncSuccess] = useState<string>('');

  const [csvFilename, setCsvFilename] = useState<string>('');
  const [sheetCount, setSheetCount] = useState<number>(0);
  const [previewRows, setPreviewRows] = useState<CsvPreviewRow[]>([]);
  const [previewClassFilter, setPreviewClassFilter] = useState<string>('ALL');
  const [replaceOnEnroll, setReplaceOnEnroll] = useState<boolean>(true);
  const [confirmClearDemo, setConfirmClearDemo] = useState<boolean>(false);

  const [photoMap, setPhotoMap] = useState<Record<string, { name: string; dataUrl: string }>>({});
  const [unmatchedFiles, setUnmatchedFiles] = useState<string[]>([]);
  const [photoViewTab, setPhotoViewTab] = useState<'matched' | 'skipped'>('matched');
  const [processingPhotos, setProcessingPhotos] = useState<boolean>(false);
  const [photoStatusText, setPhotoStatusText] = useState<string>('');

  const [consentChecked, setConsentChecked] = useState<boolean>(false);
  const [enrolling, setEnrolling] = useState<boolean>(false);
  const [progress, setProgress] = useState<number>(0);
  const [results, setResults] = useState<EnrollResult[]>([]);
  const [errorBanner, setErrorBanner] = useState<string>('');

  const folderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = folderInputRef.current;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, []);

  const existingStudentsById = useMemo(
    () => new Map(existingStudents.map((s) => [s.id, s])),
    [existingStudents]
  );

  const handlePortalSync = async (e: React.FormEvent) => {
    e.preventDefault();
    setPortalSyncError('');
    setPortalSyncSuccess('');

    if (portalAuthMode === 'credentials' && (!portalPhone.trim() || !portalPassword)) {
      setPortalSyncError('Enter your Trishul Portal Teacher/Admin mobile number and password.');
      return;
    }
    if (portalAuthMode === 'token' && !portalToken.trim()) {
      setPortalSyncError('Paste an active Bearer token from trishulschool.in.');
      return;
    }

    setIsSyncingPortal(true);
    try {
      const resp = await fetch('/api/trishul-portal/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          portalUrl: portalUrl.trim(),
          phone: portalAuthMode === 'credentials' ? portalPhone.trim() : undefined,
          password: portalAuthMode === 'credentials' ? portalPassword : undefined,
          token: portalAuthMode === 'token' ? portalToken.trim() : undefined,
        }),
      });

      const data = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        portalOrigin?: string;
        count?: number;
        photoCount?: number;
        students?: Array<{
          id: string;
          name: string;
          className: string;
          section: string;
          classLabel: string;
          parentPhone: string;
          photoUrl: string;
          biometricEnrolled: boolean;
          parentalConsent: boolean;
        }>;
      } | null;

      if (!resp.ok || !data?.ok || !Array.isArray(data.students)) {
        setPortalSyncError(
          data?.error || 'Could not sync student profiles from the Trishul portal.'
        );
        return;
      }

      const nowIso = new Date().toISOString();
      const imported: Student[] = data.students.map((s) => ({
        id: s.id,
        name: s.name,
        className: s.className,
        section: s.section,
        classLabel: s.classLabel,
        parentPhone: s.parentPhone,
        photoUrl: s.photoUrl || createStudentAvatarDataUrl(s.id, s.name),
        biometricEnrolled: s.biometricEnrolled || Boolean(s.photoUrl),
        enrolledAt: nowIso,
        parentalConsent: s.parentalConsent,
      }));

      onEnrollStudents(imported, {
        replaceExisting: replaceDemoRoster,
        sourceLabel: data.portalOrigin || 'trishulschool.in',
      });

      setPortalPassword('');
      setPortalToken('');
      setPortalSyncSuccess(
        `Imported ${imported.length} student profile(s) (${data.photoCount ?? 0} with portal photos) from ${
          data.portalOrigin || 'trishulschool.in'
        }.`
      );
    } catch {
      setPortalSyncError('Network error while connecting to the portal sync service.');
    } finally {
      setIsSyncingPortal(false);
    }
  };

  const handleRosterFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorBanner('');
    setResults([]);
    setProgress(0);
    setPreviewClassFilter('ALL');
    setCsvFilename(file.name);
    try {
      const parsed = await parseStudentsFile(file);
      setSheetCount(parsed.sheetNames.length);
      if (parsed.rows.length === 0) {
        setErrorBanner('No student rows were detected in the uploaded Excel/CSV file.');
      }
      setPreviewRows(parsed.rows);
    } catch {
      setErrorBanner(
        'Could not read this Excel/CSV file. Please ensure it is a valid .xlsx, .xls, or .csv file.'
      );
      setPreviewRows([]);
      setSheetCount(0);
    }
    e.target.value = '';
  };

  const classSummary = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of previewRows) {
      if (!r.className) continue;
      const lbl = `${r.className}${r.section || 'A'}`;
      counts.set(lbl, (counts.get(lbl) ?? 0) + 1);
    }
    const orderedLabels = sortClassLabels(Array.from(counts.keys()));
    return orderedLabels.map((label) => ({ label, count: counts.get(label) ?? 0 }));
  }, [previewRows]);

  const filteredPreviewRows = React.useMemo(() => {
    if (previewClassFilter === 'ALL') return previewRows;
    return previewRows.filter((r) => `${r.className}${r.section || 'A'}` === previewClassFilter);
  }, [previewRows, previewClassFilter]);

  const matchedPhotosList = useMemo(() => {
    return Object.entries(photoMap).map(([studentId, info]) => {
      const student = existingStudentsById.get(studentId);
      return {
        studentId,
        name: student?.name ?? 'Enrolled Student',
        classLabel: student?.classLabel ?? '',
        rollNo: student?.rollNo ?? '',
        filename: info.name,
        dataUrl: info.dataUrl,
      };
    });
  }, [photoMap, existingStudentsById]);

  const handlePhotosOrFolderUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setErrorBanner('');
    setResults([]);
    setProgress(0);
    setProcessingPhotos(true);
    setPhotoStatusText(`Scanning ${files.length} selected file(s) by Student ID...`);

    try {
      const imageItems: Array<{ filename: string; getBlob: () => Promise<Blob> }> = [];

      for (const file of files) {
        if (file.name.toLowerCase().endsWith('.zip')) {
          try {
            const zip = await JSZip.loadAsync(file);
            const entries = Object.values(zip.files);
            for (const entry of entries) {
              if (entry.dir) continue;
              if (!IMAGE_EXT_REGEX.test(entry.name)) continue;
              const mime = entry.name.toLowerCase().endsWith('.png')
                ? 'image/png'
                : 'image/jpeg';
              imageItems.push({
                filename: entry.name,
                getBlob: async () => new Blob([await entry.async('blob')], { type: mime }),
              });
            }
          } catch {
            setErrorBanner(
              'Could not extract the uploaded ZIP archive. Please verify it is a valid .zip file.'
            );
          }
        } else if (file.type.startsWith('image/') || IMAGE_EXT_REGEX.test(file.name)) {
          const displayName =
            (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
          imageItems.push({
            filename: displayName,
            getBlob: async () => file,
          });
        }
      }

      if (imageItems.length === 0) {
        setErrorBanner(
          'No image files (.jpg, .jpeg, .png, .webp) were found in the selected folder or files.'
        );
        setProcessingPhotos(false);
        setPhotoStatusText('');
        return;
      }

      // Target valid Student IDs: uploaded Excel rows (if any) or existing enrolled roster
      const targetIds =
        previewRows.length > 0
          ? [
              ...previewRows.filter((r) => r.valid).map((r) => r.studentId),
              ...(!replaceOnEnroll ? existingStudents.map((s) => s.id) : []),
            ]
          : existingStudents.map((s) => s.id);

      // Strict ID matching runs BEFORE reading/compressing image bytes, so wrong-ID files are never uploaded
      const batch = matchPhotoBatchToIds(imageItems, targetIds);
      const matchedEntries = Object.values(batch.matchedById);
      const rejectedFilenames = batch.unmatched.map((u) => u.filename);

      const nextMap: Record<string, { name: string; dataUrl: string }> = { ...photoMap };
      const CONCURRENCY = 10;

      for (let i = 0; i < matchedEntries.length; i += CONCURRENCY) {
        const chunk = matchedEntries.slice(i, i + CONCURRENCY);
        setPhotoStatusText(
          `Preparing matched student photos (${Math.min(
            i + chunk.length,
            matchedEntries.length
          )} / ${matchedEntries.length})...`
        );
        await Promise.all(
          chunk.map(async (entry) => {
            const blob = await entry.getBlob();
            const dataUrl = await compressStudentPhotoBlob(blob);
            if (dataUrl) {
              nextMap[entry.studentId] = { name: entry.filename, dataUrl };
            }
          })
        );
      }

      const uniqueSkipped = Array.from(new Set([...unmatchedFiles, ...rejectedFilenames]));
      setPhotoMap(nextMap);
      setUnmatchedFiles(uniqueSkipped);

      if (Object.keys(nextMap).length === 0 && uniqueSkipped.length > 0) {
        setPhotoViewTab('skipped');
        setErrorBanner(
          `No valid Student ID matches found. All ${uniqueSkipped.length} image(s) had wrong or unknown Student IDs and were skipped.`
        );
      } else {
        setPhotoViewTab('matched');
      }
    } finally {
      setProcessingPhotos(false);
      setPhotoStatusText('');
    }
  };

  const handleClearPhotoBatch = () => {
    setPhotoMap({});
    setUnmatchedFiles([]);
    setResults([]);
    setProgress(0);
    setErrorBanner('');
  };

  const handleUploadPhotosOnly = async () => {
    const matchedEntries = Object.entries(photoMap);
    if (matchedEntries.length === 0) {
      setErrorBanner(
        'No valid ID-matched student photos to upload. Images with wrong IDs are skipped automatically.'
      );
      return;
    }
    if (!consentChecked) {
      setErrorBanner('Parental consent confirmation is required before uploading student photos.');
      return;
    }

    setErrorBanner('');
    setEnrolling(true);
    setProgress(0);
    setResults([]);

    const stepResults: EnrollResult[] = [];
    const batchSize = matchedEntries.length > 30 ? 20 : 1;
    const stepDelay = matchedEntries.length > 30 ? 15 : 50;

    for (let i = 0; i < matchedEntries.length; i++) {
      const [studentId, info] = matchedEntries[i];
      const student = existingStudentsById.get(studentId);
      stepResults.push({
        studentId,
        name: student?.name ?? 'Enrolled Student',
        success: true,
        message: `Uploaded photo (${info.name})`,
      });

      if ((i + 1) % batchSize === 0 || i === matchedEntries.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, stepDelay));
        setProgress(Math.round(((i + 1) / matchedEntries.length) * 100));
        setResults([...stepResults]);
      }
    }

    for (const skippedName of unmatchedFiles) {
      stepResults.push({
        studentId: 'WRONG ID',
        name: skippedName,
        success: false,
        message: 'Skipped — Wrong or unknown Student ID (not uploaded)',
      });
    }

    onApplyMatchedPhotos(photoMap, unmatchedFiles.length);
    setResults(stepResults);
    setEnrolling(false);
  };

  const handleEnrollFaces = async () => {
    if (previewRows.length === 0) {
      await handleUploadPhotosOnly();
      return;
    }
    if (!consentChecked) {
      setErrorBanner('Parental consent confirmation is required before enrolling students.');
      return;
    }

    setErrorBanner('');
    setEnrolling(true);
    setProgress(0);
    setResults([]);

    const stepResults: EnrollResult[] = [];
    const enrolledStudents: Student[] = [];
    const batchSize = previewRows.length > 30 ? 15 : 1;
    const stepDelay = previewRows.length > 30 ? 20 : 80;

    for (let i = 0; i < previewRows.length; i++) {
      const row = previewRows[i];

      if (!row.valid) {
        stepResults.push({
          studentId: row.studentId || `Row ${i + 1}`,
          name: row.name || 'Unnamed Row',
          success: false,
          message: row.error || 'Invalid row',
        });
      } else {
        const matchedPhoto = photoMap[row.studentId];
        const photoUrl =
          matchedPhoto?.dataUrl ?? createStudentAvatarDataUrl(row.studentId, row.name);

        enrolledStudents.push({
          id: row.studentId,
          name: row.name,
          className: row.className,
          section: row.section,
          classLabel: `${row.className}${row.section}`,
          parentPhone: row.parentPhone,
          photoUrl,
          biometricEnrolled: true,
          enrolledAt: new Date().toISOString(),
          parentalConsent: true,
        });

        stepResults.push({
          studentId: row.studentId,
          name: row.name,
          success: true,
          message: matchedPhoto
            ? `Enrolled with uploaded photo (${matchedPhoto.name})`
            : 'Imported from Excel/CSV (upload photo anytime)',
        });
      }

      if ((i + 1) % batchSize === 0 || i === previewRows.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, stepDelay));
        setProgress(Math.round(((i + 1) / previewRows.length) * 100));
        setResults([...stepResults]);
      }
    }

    for (const skippedName of unmatchedFiles) {
      stepResults.push({
        studentId: 'WRONG ID',
        name: skippedName,
        success: false,
        message: 'Skipped — Wrong or unknown Student ID (not uploaded)',
      });
    }

    if (enrolledStudents.length > 0) {
      onEnrollStudents(enrolledStudents, {
        replaceExisting: replaceOnEnroll,
        sourceLabel: csvFilename || 'Excel Roster',
      });
    }
    setResults(stepResults);
    setEnrolling(false);
  };

  const hasPhotoBatch = matchedPhotosList.length > 0 || unmatchedFiles.length > 0;
  const isPhotosOnlyMode = previewRows.length === 0 && hasPhotoBatch;

  return (
    <div className="space-y-6">
      {/* Live Trishul School Portal Sync */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-[#1E3A8A]" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900">
                Sync Students from Trishul School Portal
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Connect your <span className="font-mono text-slate-700">trishulschool.in</span> Teacher
              or Admin account to import all enrolled student profiles and photos directly.
            </p>
          </div>

          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-medium">
            <button
              type="button"
              onClick={() => setPortalAuthMode('credentials')}
              className={`rounded-md px-2.5 py-1 transition-colors ${
                portalAuthMode === 'credentials'
                  ? 'bg-white text-[#1E3A8A] font-semibold shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Mobile &amp; Password
            </button>
            <button
              type="button"
              onClick={() => setPortalAuthMode('token')}
              className={`rounded-md px-2.5 py-1 transition-colors ${
                portalAuthMode === 'token'
                  ? 'bg-white text-[#1E3A8A] font-semibold shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Bearer Token
            </button>
          </div>
        </div>

        <form onSubmit={handlePortalSync} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="portal-sync-url" className="mb-1 block text-xs font-semibold text-slate-700">
                Portal URL
              </label>
              <input
                id="portal-sync-url"
                type="url"
                value={portalUrl}
                onChange={(e) => setPortalUrl(e.target.value)}
                placeholder="https://trishulschool.in"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              />
            </div>

            {portalAuthMode === 'credentials' ? (
              <>
                <div>
                  <label htmlFor="portal-sync-phone" className="mb-1 block text-xs font-semibold text-slate-700">
                    Admin Mobile Number
                  </label>
                  <input
                    id="portal-sync-phone"
                    type="tel"
                    value={portalPhone}
                    onChange={(e) => setPortalPhone(e.target.value)}
                    placeholder="10-digit mobile number"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                  />
                </div>
                <div>
                  <label htmlFor="portal-sync-password" className="mb-1 block text-xs font-semibold text-slate-700">
                    Portal Password
                  </label>
                  <input
                    id="portal-sync-password"
                    type="password"
                    value={portalPassword}
                    onChange={(e) => setPortalPassword(e.target.value)}
                    placeholder="Enter portal password"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                  />
                </div>
              </>
            ) : (
              <div className="sm:col-span-2">
                <label htmlFor="portal-sync-token" className="mb-1 block text-xs font-semibold text-slate-700">
                  Portal Auth Token
                </label>
                <div className="relative">
                  <KeyRound
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    id="portal-sync-token"
                    type="password"
                    value={portalToken}
                    onChange={(e) => setPortalToken(e.target.value)}
                    placeholder="Paste sa_token from trishulschool.in"
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 font-mono text-xs text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                  />
                </div>
              </div>
            )}
          </div>

          {portalSyncError && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
            >
              {portalSyncError}
            </div>
          )}

          {portalSyncSuccess && (
            <div
              role="status"
              className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700"
            >
              {portalSyncSuccess}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={replaceDemoRoster}
                onChange={(e) => setReplaceDemoRoster(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-[#1E3A8A] focus:ring-[#1E3A8A]"
              />
              <span>Replace current roster with synced portal students</span>
            </label>

            <button
              type="submit"
              disabled={isSyncingPortal}
              className="inline-flex items-center gap-2 rounded-lg bg-[#1E3A8A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#172E6E] disabled:opacity-60 transition-colors whitespace-nowrap"
            >
              {isSyncingPortal ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                {isSyncingPortal ? 'Syncing profiles & photos...' : 'Sync All Students from Portal'}
              </span>
            </button>
          </div>
        </form>
      </section>

      {/* Step 1 & Step 2 Cards */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                1. Upload Student Excel (.xlsx) or CSV (PG – Class 10)
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Optional if your {existingStudents.length} students are already loaded. Supports single or class-wise Excel sheets.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={downloadSampleStudentsExcel}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#1E3A8A] hover:bg-slate-50 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sample Excel</span>
              </button>
              <button
                type="button"
                onClick={downloadSampleStudentsCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap"
              >
                <span>Sample CSV</span>
              </button>
            </div>
          </div>

          <label
            htmlFor="csv-upload-input"
            className="mt-4 flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center hover:border-[#1E3A8A] hover:bg-blue-50/30 transition-colors"
          >
            <FileSpreadsheet className="h-8 w-8 text-[#1E3A8A]" aria-hidden="true" />
            <span className="mt-2 text-sm font-semibold text-slate-800">
              {csvFilename
                ? `${csvFilename}${sheetCount > 1 ? ` (${sheetCount} sheets)` : ''}`
                : 'Choose Excel (.xlsx / .xls) or CSV file'}
            </span>
            <span className="mt-1 text-xs text-slate-500">
              Columns: Student ID (optional), Name, Class (PG–10), Section, Parent Phone
            </span>
            <input
              id="csv-upload-input"
              type="file"
              accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
              onChange={handleRosterFileUpload}
              className="sr-only"
            />
          </label>
        </div>

        {/* Step 2: Upload Faces Folder, Images, or ZIP strictly matched by Student ID */}
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                2. Upload Student Faces by ID (Folder, Photos, or ZIP)
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Select your <span className="font-mono text-slate-700">Faces</span> folder (e.g.{' '}
                <span className="font-mono">C:\Users\User\Downloads\Faces</span>) with images named by
                Student ID (e.g. <span className="font-mono">999999415.jpg</span>). Wrong IDs are
                skipped and not uploaded.
              </p>
            </div>
            {hasPhotoBatch && (
              <button
                type="button"
                onClick={handleClearPhotoBatch}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Clear Photos
              </button>
            )}
          </div>

          <div className="mt-4 rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-center">
            <div className="flex items-center justify-center gap-2 text-[#1E3A8A]">
              <FolderOpen className="h-6 w-6" aria-hidden="true" />
              <ImagePlus className="h-6 w-6" aria-hidden="true" />
              <FileArchive className="h-6 w-6" aria-hidden="true" />
            </div>

            <p className="mt-2 text-sm font-semibold text-slate-800">
              {processingPhotos
                ? photoStatusText
                : hasPhotoBatch
                ? `${matchedPhotosList.length} matched · ${unmatchedFiles.length} wrong-ID skipped`
                : 'Select your Faces folder, photo files, or .ZIP archive'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Pairs directly with your {existingStudents.length} active student ID(s) or Excel preview
            </p>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <label
                htmlFor="faces-folder-input"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#1E3A8A] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#172E6E] transition-colors"
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Select Folder (Faces)</span>
                <input
                  ref={folderInputRef}
                  id="faces-folder-input"
                  type="file"
                  multiple
                  accept="image/*"
                  onChange={handlePhotosOrFolderUpload}
                  className="sr-only"
                />
              </label>

              <label
                htmlFor="photos-upload-input"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors"
              >
                <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Select Photos / .ZIP</span>
                <input
                  id="photos-upload-input"
                  type="file"
                  multiple
                  accept="image/*,.zip,application/zip"
                  onChange={handlePhotosOrFolderUpload}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          {unmatchedFiles.length > 0 && (
            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <span>
                <strong>{unmatchedFiles.length} wrong-ID image(s) skipped:</strong>{' '}
                {unmatchedFiles.slice(0, 3).join(', ')}
                {unmatchedFiles.length > 3 ? ` (+${unmatchedFiles.length - 3} more)` : ''} — will not be uploaded.
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Preview / Verification Table */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {isPhotosOnlyMode
                ? 'Student Photo ID Match Verification'
                : 'Excel / CSV Roster & Photo Preview'}
            </h2>
            <p className="text-xs text-slate-500 tabular-nums">
              {isPhotosOnlyMode
                ? `${matchedPhotosList.length} valid ID match(es) ready · ${unmatchedFiles.length} wrong ID(s) skipped · Current directory: ${existingStudents.length} student(s)`
                : `${previewRows.length} rows loaded · ${previewRows.filter((r) => r.valid).length} valid · ${matchedPhotosList.length} matched photo(s) · Current directory: ${existingStudents.length} student(s)`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {existingStudents.length > 0 && (
              confirmClearDemo ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onClearStudents();
                      setConfirmClearDemo(false);
                    }}
                    className="rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                  >
                    Confirm Remove All ({existingStudents.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearDemo(false)}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearDemo(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Remove Existing List ({existingStudents.length})</span>
                </button>
              )
            )}

            <div className="flex items-center gap-1.5 text-xs text-slate-500">
              <ShieldCheck className="h-4 w-4 text-[#1E3A8A]" aria-hidden="true" />
              <span>Face data is used only for attendance.</span>
            </div>
          </div>
        </div>

        {/* Photo-only ID verification view (when user picks Faces folder directly without Excel) */}
        {isPhotosOnlyMode && (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50/70 px-5 py-2.5">
              <button
                type="button"
                onClick={() => setPhotoViewTab('matched')}
                className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
                  photoViewTab === 'matched'
                    ? 'border-[#1E3A8A] bg-[#1E3A8A] text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Valid Student IDs ({matchedPhotosList.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setPhotoViewTab('skipped')}
                className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
                  photoViewTab === 'skipped'
                    ? 'border-red-600 bg-red-600 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Wrong IDs — Skipped ({unmatchedFiles.length})</span>
              </button>
            </div>

            <div className="max-h-[420px] overflow-auto">
              {photoViewTab === 'matched' ? (
                matchedPhotosList.length === 0 ? (
                  <div className="px-6 py-10 text-center text-xs text-slate-500">
                    No valid Student ID matches found in this selection. Switch to &ldquo;Wrong IDs —
                    Skipped&rdquo; to inspect rejected filenames.
                  </div>
                ) : (
                  <table className="w-full text-left text-sm">
                    <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Student ID</th>
                        <th className="px-4 py-3">Student Name</th>
                        <th className="px-4 py-3">Class</th>
                        <th className="px-4 py-3">Photo &amp; Filename</th>
                        <th className="px-4 py-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {matchedPhotosList.slice(0, 150).map((item) => (
                        <tr key={item.studentId} className="hover:bg-slate-50/80">
                          <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-800 tabular-nums">
                            {item.studentId}
                          </td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{item.name}</td>
                          <td className="px-4 py-2.5 text-xs text-slate-700">
                            {item.classLabel ? `Class ${item.classLabel}` : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-xs">
                            <div className="flex items-center gap-2">
                              <img
                                src={item.dataUrl}
                                alt={item.name}
                                className="h-8 w-8 rounded-full border border-slate-200 object-cover"
                              />
                              <span className="truncate max-w-[220px] font-mono text-slate-600">
                                {item.filename}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-xs">
                            <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              Matched ID
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : unmatchedFiles.length === 0 ? (
                <div className="px-6 py-10 text-center text-xs text-slate-500">
                  Every uploaded image filename matched a valid Student ID.
                </div>
              ) : (
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Image Filename</th>
                      <th className="px-4 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {unmatchedFiles.map((filename) => (
                      <tr key={filename} className="bg-red-50/30">
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-800">{filename}</td>
                        <td className="px-4 py-2.5 text-xs">
                          <span className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-0.5 font-semibold text-red-700">
                            <Ban className="h-3 w-3" aria-hidden="true" />
                            Wrong ID — Skipped (Not Uploaded)
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}

        {/* Excel/CSV class tabs + table */}
        {previewRows.length > 0 && classSummary.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-slate-50/70 px-5 py-2.5">
            <button
              type="button"
              onClick={() => setPreviewClassFilter('ALL')}
              className={`rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors ${
                previewClassFilter === 'ALL'
                  ? 'border-[#1E3A8A] bg-[#1E3A8A] text-white'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              All ({previewRows.length})
            </button>
            {classSummary.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => setPreviewClassFilter(item.label)}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium tabular-nums transition-colors ${
                  previewClassFilter === item.label
                    ? 'border-[#1E3A8A] bg-[#1E3A8A] text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {item.label}: {item.count}
              </button>
            ))}
          </div>
        )}

        {previewRows.length === 0 && !isPhotosOnlyMode ? (
          <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
            <Upload className="h-9 w-9 text-slate-300" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-slate-800">
              Ready for Student Photos or Excel Upload
            </p>
            <p className="mt-1 max-w-lg text-xs text-slate-500">
              Click <strong>Select Folder (Faces)</strong> above to upload student images by Student ID
              from <span className="font-mono">C:\Users\User\Downloads\Faces</span> (wrong IDs are
              automatically skipped), or upload an Excel/CSV file.
            </p>
          </div>
        ) : null}

        {previewRows.length > 0 && (
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Student ID</th>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">Class</th>
                  <th className="px-4 py-3">Parent Phone</th>
                  <th className="px-4 py-3">Matched Photo</th>
                  <th className="px-4 py-3">Validation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPreviewRows.map((row, idx) => {
                  const photo = photoMap[row.studentId];
                  return (
                    <tr key={`${row.studentId}-${idx}`} className="hover:bg-slate-50/80">
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-700 tabular-nums">
                        {row.studentId || '-'}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{row.name || '-'}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-700">
                        Class {row.className}
                        {row.section}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600 tabular-nums">
                        {row.parentPhone || '-'}
                      </td>
                      <td className="px-4 py-2.5 text-xs">
                        {photo ? (
                          <div className="flex items-center gap-2">
                            <img
                              src={photo.dataUrl}
                              alt={row.name}
                              className="h-7 w-7 rounded-full border border-slate-200 object-cover"
                            />
                            <span className="truncate max-w-[140px] text-emerald-700 font-medium">
                              {photo.name}
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-400">Default ID avatar</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-xs">
                        {row.valid ? (
                          <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            Ready
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-0.5 font-semibold text-red-700">
                            <AlertCircle className="h-3 w-3" aria-hidden="true" />
                            {row.error}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Consent & Enroll / Photo Upload Action Bar */}
        <div className="border-t border-slate-200 bg-slate-50 px-5 py-4 space-y-3.5">
          {!isPhotosOnlyMode && (
            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={replaceOnEnroll}
                onChange={(e) => setReplaceOnEnroll(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#1E3A8A] focus:ring-[#1E3A8A]"
              />
              <span>
                <strong>Replace Existing List on Import:</strong> Replace the current{' '}
                {existingStudents.length} student(s) with this uploaded Excel/CSV roster.
              </span>
            </label>
          )}

          <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#1E3A8A] focus:ring-[#1E3A8A]"
            />
            <span>
              <strong>Parental Consent Verified (Required):</strong> I confirm signed parental consent is
              on file for all listed students. Face data is used only for attendance.
            </span>
          </label>

          {errorBanner && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
            >
              {errorBanner}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-4">
            {isPhotosOnlyMode ? (
              <button
                type="button"
                onClick={handleUploadPhotosOnly}
                disabled={enrolling || processingPhotos || matchedPhotosList.length === 0}
                className="inline-flex items-center gap-2 rounded-lg bg-[#1E3A8A] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#172E6E] disabled:opacity-60 transition-colors"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>
                  {enrolling
                    ? `Uploading Matched Photos (${progress}%)...`
                    : `Upload Matched Photos (${matchedPhotosList.length})`}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleEnrollFaces}
                disabled={enrolling || processingPhotos}
                className="inline-flex items-center gap-2 rounded-lg bg-[#1E3A8A] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#172E6E] disabled:opacity-60 transition-colors"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>
                  {enrolling
                    ? `Importing Students (${progress}%)...`
                    : 'Enroll & Import Students'}
                </span>
              </button>
            )}

            {(enrolling || progress > 0) && (
              <div className="flex flex-1 min-w-[220px] items-center gap-3">
                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full bg-[#1E3A8A] transition-all duration-150"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                  {progress}%
                </span>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Per-student Enrollment / Photo Upload Result List */}
      {results.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">
            Upload Results ({results.filter((r) => r.success).length} uploaded ·{' '}
            {results.filter((r) => !r.success).length} skipped)
          </h3>
          <ul className="mt-3 max-h-[320px] divide-y divide-slate-100 overflow-y-auto">
            {results.map((res, idx) => (
              <li
                key={`${res.studentId}-${idx}`}
                className="flex items-center justify-between gap-3 py-2.5 text-xs"
              >
                <div className="flex items-center gap-2.5">
                  {res.success ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                  ) : (
                    <Ban className="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
                  )}
                  <span className="font-mono font-semibold text-slate-800">{res.studentId}</span>
                  <span className="font-medium text-slate-900">{res.name}</span>
                </div>
                <span className={res.success ? 'text-emerald-700' : 'text-red-700'}>
                  {res.message}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};
