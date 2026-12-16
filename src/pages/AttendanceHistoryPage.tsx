import React, { useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  History,
  Search,
  UserX,
} from 'lucide-react';
import { AttendanceByDate, Student } from '../types';
import {
  formatDateIso,
  getDashboardSnapshot,
  sortClassLabels,
} from '../utils/attendanceLogic';
import {
  exportAttendanceCsv,
  exportAttendanceExcel,
  exportAttendancePdf,
} from '../utils/exportUtils';
import { StudentAvatar } from '../components/StudentAvatar';

interface AttendanceHistoryPageProps {
  students: Student[];
  attendanceByDate: AttendanceByDate;
  todayIso: string;
  onExportLogged: (format: 'CSV' | 'Excel' | 'PDF', date: string, classFilter: string) => void;
}

export const AttendanceHistoryPage: React.FC<AttendanceHistoryPageProps> = ({
  students,
  attendanceByDate,
  todayIso,
  onExportLogged,
}) => {
  const [pickedDate, setPickedDate] = useState<string>(() => {
    const dt = new Date();
    dt.setDate(dt.getDate() - 1);
    return formatDateIso(dt);
  });
  const [classFilter, setClassFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const recentDates = useMemo(() => {
    const dates: string[] = [];
    const base = new Date();
    for (let i = 0; i < 7; i++) {
      const d = new Date(base);
      d.setDate(base.getDate() - i);
      dates.push(formatDateIso(d));
    }
    return dates;
  }, []);

  const classOptions = useMemo(() => {
    const set = new Set(students.map((s) => s.classLabel));
    return sortClassLabels(Array.from(set));
  }, [students]);

  const dayRecords = attendanceByDate[pickedDate];

  const snapshot = useMemo(
    () => getDashboardSnapshot(students, dayRecords, classFilter, searchQuery),
    [students, dayRecords, classFilter, searchQuery]
  );

  const combinedRows = useMemo(() => {
    return snapshot.filteredStudents.map((student) => {
      const rec = dayRecords?.[student.id];
      return {
        student,
        record: rec,
        isPresent: rec?.status === 'Present',
      };
    });
  }, [snapshot.filteredStudents, dayRecords]);

  const handleExport = (format: 'CSV' | 'Excel' | 'PDF') => {
    if (format === 'CSV') {
      exportAttendanceCsv(snapshot.filteredStudents, dayRecords, pickedDate, classFilter);
    } else if (format === 'Excel') {
      exportAttendanceExcel(snapshot.filteredStudents, dayRecords, pickedDate, classFilter);
    } else {
      exportAttendancePdf(snapshot.filteredStudents, dayRecords, pickedDate, classFilter);
    }
    onExportLogged(format, pickedDate, classFilter);
  };

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <label htmlFor="history-date-picker" className="sr-only">
                Select attendance history date
              </label>
              <Calendar
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="history-date-picker"
                type="date"
                value={pickedDate}
                max={todayIso}
                onChange={(e) => {
                  if (e.target.value) setPickedDate(e.target.value);
                }}
                className="rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-800 tabular-nums focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              />
            </div>

            <select
              aria-label="Filter history by class"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
            >
              <option value="ALL">All Classes ({classOptions.length})</option>
              {classOptions.map((cls) => (
                <option key={cls} value={cls}>
                  Class {cls}
                </option>
              ))}
            </select>

            <div className="relative sm:w-60">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search historical records"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search student..."
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleExport('CSV')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('Excel')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
              <span>Export Excel</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('PDF')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1E3A8A] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#172E6E]"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export PDF</span>
            </button>
          </div>
        </div>

        {/* Quick 7-day date strip */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <span className="text-xs font-medium text-slate-500">Quick Dates:</span>
          {recentDates.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setPickedDate(d)}
              className={`rounded-md px-2.5 py-1 font-mono text-xs tabular-nums transition-colors ${
                pickedDate === d
                  ? 'bg-[#1E3A8A] text-white font-semibold'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {d === todayIso ? `${d} (Today)` : d}
            </button>
          ))}
        </div>
      </section>

      {/* Date Summary Strip */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Selected Date</p>
          <p className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">{pickedDate}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Present</p>
          <p className="mt-1 text-xl font-bold text-emerald-700 tabular-nums">
            {snapshot.presentCount} / {snapshot.totalEnrolled} ({snapshot.presentPercent}%)
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Absent</p>
          <p className="mt-1 text-xl font-bold text-red-700 tabular-nums">
            {snapshot.absentCount} ({snapshot.absentPercent}%)
          </p>
        </div>
      </section>

      {/* Historical Table */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {!dayRecords ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <History className="h-9 w-9 text-slate-300" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-slate-800">
              No attendance scans recorded on {pickedDate}
            </p>
            <p className="mt-1 max-w-sm text-xs text-slate-500">
              Select one of the recent school days above or switch back to today&apos;s date.
            </p>
          </div>
        ) : combinedRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <History className="h-9 w-9 text-slate-300" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-slate-800">No matching students</p>
            <p className="mt-1 text-xs text-slate-500">Clear your filter to view all records.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Student</th>
                  <th className="px-4 py-3">ID</th>
                  <th className="px-4 py-3">Class</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Time Detected</th>
                  <th className="px-4 py-3">Method</th>
                  <th className="px-4 py-3 text-right">Confidence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {combinedRows.map(({ student, record, isPresent }) => (
                  <tr key={student.id} className="hover:bg-slate-50/80">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <StudentAvatar src={student.photoUrl} name={student.name} size="sm" />
                        <span className="font-medium text-slate-900">{student.name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600 tabular-nums">
                      {student.id}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">
                      Class {student.classLabel}
                    </td>
                    <td className="px-4 py-2.5">
                      {isPresent ? (
                        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          Present
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">
                          <UserX className="h-3 w-3" aria-hidden="true" />
                          Absent
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 tabular-nums">
                      {isPresent && record ? record.timeDetected : '-'}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">
                      {isPresent && record ? record.method : '-'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-700">
                      {isPresent && record ? `${record.confidence.toFixed(1)}%` : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
