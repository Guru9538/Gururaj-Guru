import React, { useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  RefreshCw,
  Search,
  UserCheck,
  Users,
  UserX,
} from 'lucide-react';
import { AttendanceByDate, Student } from '../types';
import {
  getDashboardSnapshot,
  getWeeklyAttendanceSeries,
  sortClassLabels,
} from '../utils/attendanceLogic';
import {
  exportAttendanceCsv,
  exportAttendanceExcel,
  exportAttendancePdf,
} from '../utils/exportUtils';
import { StudentAvatar } from '../components/StudentAvatar';
import { WeeklyAttendanceChart } from '../components/WeeklyAttendanceChart';

interface DashboardPageProps {
  students: Student[];
  attendanceByDate: AttendanceByDate;
  selectedDate: string;
  onChangeDate: (date: string) => void;
  onMarkManualPresent: (student: Student, date: string) => void;
  onExportLogged: (format: 'CSV' | 'Excel' | 'PDF', date: string, classFilter: string) => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  students,
  attendanceByDate,
  selectedDate,
  onChangeDate,
  onMarkManualPresent,
  onExportLogged,
}) => {
  const [classFilter, setClassFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [absentLimit, setAbsentLimit] = useState<number>(50);
  const [presentLimit, setPresentLimit] = useState<number>(50);

  const dayRecords = attendanceByDate[selectedDate];

  const snapshot = useMemo(
    () => getDashboardSnapshot(students, dayRecords, classFilter, searchQuery),
    [students, dayRecords, classFilter, searchQuery]
  );

  const weeklySeries = useMemo(
    () => getWeeklyAttendanceSeries(students, attendanceByDate, selectedDate, classFilter, 7),
    [students, attendanceByDate, selectedDate, classFilter]
  );

  const classOptions = useMemo(() => {
    const set = new Set(students.map((s) => s.classLabel));
    return sortClassLabels(Array.from(set));
  }, [students]);

  const triggerBriefSkeleton = (action: () => void) => {
    setIsLoading(true);
    action();
    setTimeout(() => setIsLoading(false), 220);
  };

  const handleExport = (format: 'CSV' | 'Excel' | 'PDF') => {
    if (format === 'CSV') {
      exportAttendanceCsv(snapshot.filteredStudents, dayRecords, selectedDate, classFilter);
    } else if (format === 'Excel') {
      exportAttendanceExcel(snapshot.filteredStudents, dayRecords, selectedDate, classFilter);
    } else {
      exportAttendancePdf(snapshot.filteredStudents, dayRecords, selectedDate, classFilter);
    }
    onExportLogged(format, selectedDate, classFilter);
  };

  const clearFilters = () => {
    setClassFilter('ALL');
    setSearchQuery('');
  };

  return (
    <div className="space-y-6">
      {/* Toolbar: Date, Class Filter, Search, and Export Actions */}
      <section
        aria-label="Dashboard filters and export actions"
        className="rounded-xl border border-slate-200 bg-white p-4"
      >
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 xl:flex xl:flex-nowrap xl:items-center">
            <div className="relative xl:w-40">
              <label htmlFor="dashboard-date" className="sr-only">
                Attendance Date
              </label>
              <Calendar
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="dashboard-date"
                type="date"
                value={selectedDate}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val) triggerBriefSkeleton(() => onChangeDate(val));
                }}
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-2.5 text-sm text-slate-800 tabular-nums focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              />
            </div>

            <div className="xl:w-44">
              <label htmlFor="dashboard-class-filter" className="sr-only">
                Filter by class
              </label>
              <select
                id="dashboard-class-filter"
                value={classFilter}
                onChange={(e) => setClassFilter(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              >
                <option value="ALL">All Classes ({classOptions.length})</option>
                {classOptions.map((cls) => (
                  <option key={cls} value={cls}>
                    Class {cls}
                  </option>
                ))}
              </select>
            </div>

            <div className="relative xl:w-48">
              <label htmlFor="dashboard-search" className="sr-only">
                Search students
              </label>
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="dashboard-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name or ID..."
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => triggerBriefSkeleton(() => {})}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              title="Refresh attendance view"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={() => handleExport('CSV')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              <span>Export CSV</span>
            </button>

            <button
              type="button"
              onClick={() => handleExport('Excel')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
              <span>Export Excel</span>
            </button>

            <button
              type="button"
              onClick={() => handleExport('PDF')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1E3A8A] px-3 py-2 text-xs font-semibold text-white hover:bg-[#172E6E] whitespace-nowrap"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export PDF</span>
            </button>
          </div>
        </div>
      </section>

      {/* 4 KPI Cards */}
      <section aria-label="Attendance summary metrics" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {isLoading ? (
          Array.from({ length: 4 }).map((_, idx) => (
            <div key={idx} className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="h-4 w-28 animate-pulse rounded bg-slate-200" />
              <div className="mt-3 h-8 w-20 animate-pulse rounded bg-slate-200" />
              <div className="mt-2 h-3.5 w-32 animate-pulse rounded bg-slate-100" />
            </div>
          ))
        ) : (
          <>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-slate-500">Total Enrolled</p>
                <Users className="h-4 w-4 text-[#1E3A8A]" aria-hidden="true" />
              </div>
              <p className="mt-2 text-3xl font-bold text-slate-900 tabular-nums" data-testid="kpi-total">
                {snapshot.totalEnrolled}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {classFilter === 'ALL'
                  ? `Across ${classOptions.length} Class${classOptions.length === 1 ? '' : 'es'}`
                  : `Filtered to Class ${classFilter}`}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-slate-500">Present Today</p>
                <UserCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              </div>
              <div className="mt-2 flex items-baseline gap-2.5">
                <p className="text-3xl font-bold text-slate-900 tabular-nums" data-testid="kpi-present">
                  {snapshot.presentCount}
                </p>
                <span className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 tabular-nums">
                  {snapshot.presentPercent}%
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">Verified on {selectedDate}</p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-slate-500">Absent Today</p>
                <UserX className="h-4 w-4 text-red-600" aria-hidden="true" />
              </div>
              <div className="mt-2 flex items-baseline gap-2.5">
                <p className="text-3xl font-bold text-slate-900 tabular-nums" data-testid="kpi-absent">
                  {snapshot.absentCount}
                </p>
                <span className="inline-flex items-center rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700 tabular-nums">
                  {snapshot.absentPercent}%
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">Pending scan or manual mark</p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-slate-500">Last Scan Time</p>
                <Clock className="h-4 w-4 text-[#1E3A8A]" aria-hidden="true" />
              </div>
              <p className="mt-2 text-2xl font-bold text-slate-900 tabular-nums" data-testid="kpi-last-scan">
                {snapshot.lastScanTime}
              </p>
              <p className="mt-1 text-xs text-slate-500">Latest classroom recognition event</p>
            </div>
          </>
        )}
      </section>

      {/* Weekly Attendance Chart */}
      <WeeklyAttendanceChart data={weeklySeries} loading={isLoading} />

      {/* Side-by-Side Present & Absent Tables */}
      <section className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        {/* Present Students Table */}
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Present Students</h2>
              <p className="text-xs text-slate-500 tabular-nums">
                {snapshot.presentCount} students verified for {selectedDate}
              </p>
            </div>
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 tabular-nums">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Present ({snapshot.presentCount})</span>
            </span>
          </div>

          {isLoading ? (
            <div className="divide-y divide-slate-100 p-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3 py-3">
                  <div className="h-9 w-9 animate-pulse rounded-full bg-slate-200" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-36 animate-pulse rounded bg-slate-200" />
                    <div className="h-3 w-24 animate-pulse rounded bg-slate-100" />
                  </div>
                </div>
              ))}
            </div>
          ) : snapshot.presentList.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
              <UserCheck className="h-9 w-9 text-slate-300" aria-hidden="true" />
              <p className="mt-3 text-sm font-semibold text-slate-800">No present students match</p>
              <p className="mt-1 max-w-xs text-xs text-slate-500">
                No students are marked present for this date or search filter yet.
              </p>
              {(classFilter !== 'ALL' || searchQuery) && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="mt-4 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Clear Filters
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5">Student</th>
                    <th className="px-2.5 py-2.5">ID</th>
                    <th className="px-2.5 py-2.5">Class</th>
                    <th className="px-2.5 py-2.5">Time</th>
                    <th className="px-3 py-2.5 text-right">Conf.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {snapshot.presentList.slice(0, presentLimit).map(({ student, record }) => (
                    <tr key={student.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <StudentAvatar src={student.photoUrl} name={student.name} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate max-w-[130px] font-medium text-slate-900">
                              {student.name}
                            </p>
                            <p className="text-[11px] text-slate-500">{record.method}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-2.5 py-2.5 font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                        {student.id}
                      </td>
                      <td className="px-2.5 py-2.5 font-medium text-slate-700 whitespace-nowrap">
                        {student.classLabel}
                      </td>
                      <td className="px-2.5 py-2.5 text-slate-600 tabular-nums whitespace-nowrap">
                        {record.timeDetected}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <span className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 tabular-nums">
                          {record.confidence.toFixed(1)}%
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {snapshot.presentList.length > presentLimit && (
                <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
                  <span className="tabular-nums">
                    Showing {presentLimit} of {snapshot.presentList.length} present students
                  </span>
                  <button
                    type="button"
                    onClick={() => setPresentLimit((n) => n + 100)}
                    className="font-semibold text-[#1E3A8A] hover:underline"
                  >
                    Show more
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Absent Students Table */}
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Absent Students</h2>
              <p className="text-xs text-slate-500 tabular-nums">
                {snapshot.absentCount} students awaiting arrival or manual mark
              </p>
            </div>
            <span className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 tabular-nums">
              <UserX className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Absent ({snapshot.absentCount})</span>
            </span>
          </div>

          {isLoading ? (
            <div className="divide-y divide-slate-100 p-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3 py-3">
                  <div className="h-9 w-9 animate-pulse rounded-full bg-slate-200" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-36 animate-pulse rounded bg-slate-200" />
                    <div className="h-3 w-24 animate-pulse rounded bg-slate-100" />
                  </div>
                </div>
              ))}
            </div>
          ) : snapshot.absentList.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
              <CheckCircle2 className="h-9 w-9 text-emerald-500" aria-hidden="true" />
              <p className="mt-3 text-sm font-semibold text-slate-800">
                {snapshot.totalEnrolled === 0 ? 'No matching students' : '100% Attendance Achieved'}
              </p>
              <p className="mt-1 max-w-xs text-xs text-slate-500">
                {snapshot.totalEnrolled === 0
                  ? 'No students matched your current class or search filter.'
                  : 'Every student in this selection is marked Present.'}
              </p>
              {(classFilter !== 'ALL' || searchQuery) && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="mt-4 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Clear Filters
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5">Student</th>
                    <th className="px-2.5 py-2.5">ID / Class</th>
                    <th className="px-2.5 py-2.5">Parent Contact</th>
                    <th className="px-3 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {snapshot.absentList.slice(0, absentLimit).map((student) => (
                    <tr key={student.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <StudentAvatar src={student.photoUrl} name={student.name} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate max-w-[130px] font-medium text-slate-900">
                              {student.name}
                            </p>
                            <span className="inline-flex items-center rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                              Absent
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-2.5 py-2.5 whitespace-nowrap">
                        <p className="font-mono text-[11px] text-slate-700 tabular-nums">
                          {student.id}
                        </p>
                        <p className="text-[11px] text-slate-500">Class {student.classLabel}</p>
                      </td>
                      <td className="px-2.5 py-2.5 font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                        {student.parentPhone}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onMarkManualPresent(student, selectedDate)}
                          className="rounded-lg border border-[#1E3A8A]/30 bg-blue-50 px-2.5 py-1.5 text-[11px] font-semibold text-[#1E3A8A] hover:bg-[#1E3A8A] hover:text-white transition-colors"
                        >
                          Mark Manual Present
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {snapshot.absentList.length > absentLimit && (
                <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
                  <span className="tabular-nums">
                    Showing {absentLimit} of {snapshot.absentList.length} absent students
                  </span>
                  <button
                    type="button"
                    onClick={() => setAbsentLimit((n) => n + 100)}
                    className="font-semibold text-[#1E3A8A] hover:underline"
                  >
                    Show more
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
