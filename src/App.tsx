import React, { useCallback, useMemo, useState } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import {
  AdminUser,
  AppSettings,
  AttendanceByDate,
  AuditLogEntry,
  DetectionMethod,
  PageId,
  Student,
} from './types';
import { formatDateIso, markStudentPresent } from './utils/attendanceLogic';
import {
  loadInitialData,
  loadStudentsFromIdb,
  resetAllDemoData,
  saveAttendanceByDate,
  saveAuditLog,
  saveAuthUser,
  saveSettings,
  saveStudents,
} from './utils/storage';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { LiveMonitorPage } from './pages/LiveMonitorPage';
import { ImportEnrollPage } from './pages/ImportEnrollPage';
import { StudentsDirectoryPage } from './pages/StudentsDirectoryPage';
import { AttendanceHistoryPage } from './pages/AttendanceHistoryPage';
import { SettingsPage } from './pages/SettingsPage';
import { AuditLogPage } from './pages/AuditLogPage';

interface ToastState {
  id: number;
  message: string;
}

export default function App() {
  const initial = useMemo(() => loadInitialData(), []);
  // Keep authenticated session + Bearer token strictly in React memory (never persisted in localStorage)
  const [user, setUser] = useState<AdminUser | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [activePage, setActivePage] = useState<PageId>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [students, setStudents] = useState<Student[]>(initial.students);
  const [attendanceByDate, setAttendanceByDate] = useState<AttendanceByDate>(
    initial.attendanceByDate
  );
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>(initial.auditLog);
  const [settings, setSettings] = useState<AppSettings>(initial.settings);

  const todayIso = useMemo(() => formatDateIso(new Date()), []);
  const [dashboardDate, setDashboardDate] = useState<string>(todayIso);
  const [toast, setToast] = useState<ToastState | null>(null);
  const attendanceRef = React.useRef<AttendanceByDate>(attendanceByDate);
  attendanceRef.current = attendanceByDate;

  React.useEffect(() => {
    // Clear any legacy localStorage auth cache so only live server-verified sessions are active
    saveAuthUser(null);
  }, []);

  React.useEffect(() => {
    let active = true;
    loadStudentsFromIdb().then((idbStudents) => {
      if (!active || !idbStudents) return;
      setStudents((prev) => {
        if (idbStudents.length !== prev.length) return prev;
        const hasRestorablePhotos = idbStudents.some(
          (s, idx) => s.photoUrl && s.photoUrl !== prev[idx]?.photoUrl
        );
        return hasRestorablePhotos ? idbStudents : prev;
      });
    });
    return () => {
      active = false;
    };
  }, []);

  const showToast = useCallback((message: string) => {
    const id = Date.now();
    setToast({ id, message });
    window.setTimeout(() => {
      setToast((prev) => (prev?.id === id ? null : prev));
    }, 3600);
  }, []);

  const appendAudit = useCallback(
    (
      action: AuditLogEntry['action'],
      target: string,
      details: string,
      actorEmail?: string
    ) => {
      const entry: AuditLogEntry = {
        id: `AUD-${Date.now().toString().slice(-6)}`,
        timestamp: new Date().toISOString(),
        actor: actorEmail || user?.email || 'admin@trishul.in',
        action,
        target,
        details,
      };
      setAuditLog((prev) => {
        const next = [entry, ...prev];
        saveAuditLog(next);
        return next;
      });
    },
    [user]
  );

  const handleLogin = (loggedInUser: AdminUser, token: string) => {
    setUser(loggedInUser);
    setAuthToken(token);
    setActivePage('dashboard');
    appendAudit(
      'ADMIN_LOGIN',
      loggedInUser.email,
      'Signed in to Trishul High School Attendance Console.',
      loggedInUser.email
    );
  };

  const handleLogout = () => {
    setAuthToken(null);
    setUser(null);
  };

  const handleMarkManualPresent = (student: Student, date: string) => {
    const currentDay = attendanceRef.current[date];
    const res = markStudentPresent(currentDay, student.id, date, {
      confidence: 100,
      method: 'Manual Override',
    });
    if (!res.newlyMarked) {
      showToast(`${student.name} (${student.id}) is already Present for ${date}.`);
      return;
    }

    const next = {
      ...attendanceRef.current,
      [date]: res.updatedDayRecords,
    };
    attendanceRef.current = next;
    setAttendanceByDate(next);
    saveAttendanceByDate(next);

    appendAudit(
      'MANUAL_MARK_PRESENT',
      `${student.id} (${student.name})`,
      `Marked Present manually for ${date}.`
    );
    showToast(`${student.name} (${student.id}) marked Present.`);
  };

  const handleScanMatchedStudents = useCallback(
    (
      matches: Array<{ student: Student; confidence: number }>,
      method: DetectionMethod
    ): number => {
      let newlyMarkedCount = 0;
      const newlyMarkedNames: string[] = [];
      let dayMap = attendanceRef.current[todayIso] ?? {};
      let changed = false;

      for (const match of matches) {
        const res = markStudentPresent(dayMap, match.student.id, todayIso, {
          confidence: match.confidence,
          method,
        });
        if (res.newlyMarked) {
          dayMap = res.updatedDayRecords;
          changed = true;
          newlyMarkedCount++;
          newlyMarkedNames.push(`${match.student.name} (${match.confidence.toFixed(1)}%)`);
        }
      }

      if (changed) {
        const next = { ...attendanceRef.current, [todayIso]: dayMap };
        attendanceRef.current = next;
        setAttendanceByDate(next);
        saveAttendanceByDate(next);
      }

      if (newlyMarkedCount > 0) {
        appendAudit(
          method === 'Edge Agent AI' ? 'EDGE_AGENT_EVENT' : 'AUTO_FACE_DETECTED',
          `${newlyMarkedCount} student${newlyMarkedCount > 1 ? 's' : ''}`,
          `${method} marked Present: ${newlyMarkedNames.join(', ')}.`
        );
        showToast(
          `Marked ${newlyMarkedCount} student${newlyMarkedCount > 1 ? 's' : ''} Present: ${newlyMarkedNames.join(', ')}`
        );
      } else if (matches.length > 0 && method !== 'Edge Agent AI') {
        showToast(`Recognized ${matches.length} face(s) — already marked Present today.`);
      }

      return newlyMarkedCount;
    },
    [todayIso, appendAudit, showToast]
  );

  const handleEnrollStudents = (
    newStudents: Student[],
    options?: { replaceExisting?: boolean; sourceLabel?: string }
  ) => {
    let nextStudents: Student[] = [];
    setStudents((prev) => {
      if (options?.replaceExisting) {
        nextStudents = [...newStudents];
      } else {
        const map = new Map(prev.map((s) => [s.id, s]));
        for (const s of newStudents) {
          map.set(s.id, s);
        }
        nextStudents = Array.from(map.values());
      }
      saveStudents(nextStudents);
      return nextStudents;
    });

    if (options?.replaceExisting) {
      attendanceRef.current = {};
      setAttendanceByDate({});
      saveAttendanceByDate({});
    }

    const source = options?.sourceLabel
      ? `Imported from ${options.sourceLabel}`
      : 'Enrolled student roster with verified parental consent';

    appendAudit(
      'BULK_ENROLLMENT',
      `${newStudents.length} student(s)`,
      `${source}: ${newStudents
        .slice(0, 12)
        .map((s) => s.id)
        .join(', ')}${newStudents.length > 12 ? ` (+${newStudents.length - 12} more)` : ''}.`
    );
    showToast(
      options?.sourceLabel
        ? `Synced ${newStudents.length} student profile(s) from ${options.sourceLabel}.`
        : `Successfully imported ${newStudents.length} student(s).`
    );
  };

  const handleApplyMatchedPhotos = (
    photoByStudentId: Record<string, { name: string; dataUrl: string }>,
    skippedWrongIdCount: number
  ): number => {
    const validIds = new Set(students.map((s) => s.id));
    const matchedValidIds = Object.keys(photoByStudentId).filter((id) => validIds.has(id));
    if (matchedValidIds.length === 0) return 0;

    const nowIso = new Date().toISOString();
    const nextStudents = students.map((student) => {
      const match = photoByStudentId[student.id];
      if (!match) return student;
      return {
        ...student,
        photoUrl: match.dataUrl,
        biometricEnrolled: true,
        parentalConsent: true,
        enrolledAt: nowIso,
      };
    });

    setStudents(nextStudents);
    saveStudents(nextStudents);

    const previewIds = matchedValidIds.slice(0, 10).join(', ');
    const moreText =
      matchedValidIds.length > 10 ? `, +${matchedValidIds.length - 10} more` : '';
    const skipText =
      skippedWrongIdCount > 0
        ? `; skipped ${skippedWrongIdCount} wrong/unknown ID image(s)`
        : '';

    appendAudit(
      'PHOTO_REPLACED',
      `${matchedValidIds.length} student photo(s)`,
      `Bulk-uploaded photos by Student ID (${previewIds}${moreText})${skipText}.`
    );
    showToast(
      skippedWrongIdCount > 0
        ? `Uploaded ${matchedValidIds.length} student photo(s). Skipped ${skippedWrongIdCount} wrong-ID image(s).`
        : `Uploaded ${matchedValidIds.length} student photo(s) by Student ID.`
    );

    return matchedValidIds.length;
  };

  const handleClearStudents = () => {
    const removedCount = students.length;
    setStudents([]);
    saveStudents([]);
    attendanceRef.current = {};
    setAttendanceByDate({});
    saveAttendanceByDate({});
    appendAudit(
      'STUDENTS_CLEARED',
      `${removedCount} student(s)`,
      'Removed existing/demo student list and cleared attendance records ready for new roster upload.'
    );
    showToast('Existing student list removed. Upload your Excel file in Import & Enroll.');
  };

  const handleUpdateStudent = (updated: Student) => {
    setStudents((prev) => {
      const next = prev.map((s) => (s.id === updated.id ? updated : s));
      saveStudents(next);
      return next;
    });
    appendAudit(
      'STUDENT_UPDATED',
      `${updated.id} (${updated.name})`,
      `Updated profile details (Class ${updated.classLabel}, Phone ${updated.parentPhone}).`
    );
    showToast(`Updated profile for ${updated.name}.`);
  };

  const handleReplacePhoto = (studentId: string, photoDataUrl: string) => {
    let targetName = studentId;
    setStudents((prev) => {
      const next = prev.map((s) => {
        if (s.id === studentId) {
          targetName = s.name;
          return {
            ...s,
            photoUrl: photoDataUrl,
            biometricEnrolled: true,
            enrolledAt: new Date().toISOString(),
          };
        }
        return s;
      });
      saveStudents(next);
      return next;
    });
    appendAudit(
      'PHOTO_REPLACED',
      `${studentId} (${targetName})`,
      'Uploaded replacement student photo and refreshed biometric enrollment.'
    );
    showToast(`Photo updated for ${targetName}.`);
  };

  const handleDeleteBiometrics = (studentId: string) => {
    let targetName = studentId;
    setStudents((prev) => {
      const next = prev.map((s) => {
        if (s.id === studentId) {
          targetName = s.name;
          return {
            ...s,
            photoUrl: '',
            biometricEnrolled: false,
          };
        }
        return s;
      });
      saveStudents(next);
      return next;
    });
    appendAudit(
      'BIOMETRICS_DELETED',
      `${studentId} (${targetName})`,
      'Removed facial biometric template and student ID photo.'
    );
    showToast(`Biometrics deleted for ${targetName}.`);
  };

  const handleSaveSettings = (nextSettings: AppSettings) => {
    setSettings(nextSettings);
    saveSettings(nextSettings);
    appendAudit(
      'SETTINGS_UPDATED',
      'System Configuration',
      `Threshold ${nextSettings.confidenceThreshold}%, Scan Interval ${nextSettings.scanIntervalSeconds}s, Mode: ${
        nextSettings.demoMode ? 'Offline Simulation' : 'Live Recognition'
      }.`
    );
    showToast('System settings saved.');
  };

  const handleResetDemoData = () => {
    const fresh = resetAllDemoData();
    setStudents(fresh.students);
    setAttendanceByDate(fresh.attendanceByDate);
    setAuditLog(fresh.auditLog);
    setSettings(fresh.settings);
    setDashboardDate(todayIso);
    showToast(`Default PG–Class 10 school roster (${fresh.students.length} students) restored.`);
  };

  const handleExportLogged = (format: 'CSV' | 'Excel' | 'PDF', date: string, classFilter: string) => {
    appendAudit(
      'REPORT_EXPORTED',
      `${format} Attendance Report`,
      `Exported ${format} report for ${date} (${classFilter === 'ALL' ? 'All Classes' : `Class ${classFilter}`}).`
    );
    showToast(`Downloaded ${format} attendance report for ${date}.`);
  };

  if (!user || !authToken) {
    return <LoginPage onLogin={handleLogin} />;
  }

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      <Sidebar
        activePage={activePage}
        onNavigate={setActivePage}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        user={user}
        onLogout={handleLogout}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          activePage={activePage}
          demoMode={settings.demoMode}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNavigate={setActivePage}
        />

        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-7xl">
            {activePage === 'dashboard' && (
              <DashboardPage
                students={students}
                attendanceByDate={attendanceByDate}
                selectedDate={dashboardDate}
                onChangeDate={setDashboardDate}
                onMarkManualPresent={handleMarkManualPresent}
                onExportLogged={handleExportLogged}
              />
            )}

            {activePage === 'live-monitor' && (
              <LiveMonitorPage
                students={students}
                attendanceByDate={attendanceByDate}
                todayIso={todayIso}
                settings={settings}
                authToken={authToken}
                onScanMatchedStudents={handleScanMatchedStudents}
              />
            )}

            {activePage === 'import-enroll' && (
              <ImportEnrollPage
                existingStudents={students}
                defaultPortalUrl="https://trishulschool.in"
                onEnrollStudents={handleEnrollStudents}
                onApplyMatchedPhotos={handleApplyMatchedPhotos}
                onClearStudents={handleClearStudents}
              />
            )}

            {activePage === 'students' && (
              <StudentsDirectoryPage
                students={students}
                onUpdateStudent={handleUpdateStudent}
                onReplacePhoto={handleReplacePhoto}
                onDeleteBiometrics={handleDeleteBiometrics}
                onClearStudents={handleClearStudents}
                onGoToImport={() => setActivePage('import-enroll')}
              />
            )}

            {activePage === 'history' && (
              <AttendanceHistoryPage
                students={students}
                attendanceByDate={attendanceByDate}
                todayIso={todayIso}
                onExportLogged={handleExportLogged}
              />
            )}

            {activePage === 'settings' && (
              <SettingsPage
                settings={settings}
                onSaveSettings={handleSaveSettings}
                onResetDemoData={handleResetDemoData}
              />
            )}

            {activePage === 'audit-log' && <AuditLogPage entries={auditLog} />}
          </div>
        </main>
      </div>

      {/* Green Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="app-toast"
          className="fixed bottom-5 right-5 z-50 flex max-w-md items-center gap-2.5 rounded-xl border border-emerald-300 bg-emerald-600 px-4 py-3 text-xs font-semibold text-white shadow-lg"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="rounded p-0.5 text-emerald-100 hover:bg-emerald-700 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
