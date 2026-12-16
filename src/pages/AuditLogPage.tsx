import React, { useMemo, useState } from 'react';
import { ClipboardList, Search } from 'lucide-react';
import { AuditLogEntry } from '../types';

interface AuditLogPageProps {
  entries: AuditLogEntry[];
}

const ACTION_LABELS: Record<AuditLogEntry['action'], string> = {
  MANUAL_MARK_PRESENT: 'Manual Present',
  AUTO_FACE_DETECTED: 'Face Recognition Scan',
  BULK_ENROLLMENT: 'Bulk Enrollment',
  STUDENT_UPDATED: 'Student Updated',
  PHOTO_REPLACED: 'Photo Replaced',
  BIOMETRICS_DELETED: 'Biometrics Deleted',
  STUDENTS_CLEARED: 'Roster Cleared',
  SETTINGS_UPDATED: 'Settings Updated',
  ADMIN_LOGIN: 'Admin Login',
  REPORT_EXPORTED: 'Report Exported',
  EDGE_AGENT_EVENT: 'Edge Agent Recognition',
};

export const AuditLogPage: React.FC<AuditLogPageProps> = ({ entries }) => {
  const [actionFilter, setActionFilter] = useState<string>('ALL');
  const [search, setSearch] = useState<string>('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (actionFilter !== 'ALL' && entry.action !== actionFilter) return false;
      if (!q) return true;
      return (
        entry.target.toLowerCase().includes(q) ||
        entry.details.toLowerCase().includes(q) ||
        entry.actor.toLowerCase().includes(q)
      );
    });
  }, [entries, actionFilter, search]);

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative sm:w-64">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search audit log"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search target, action, or actor..."
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              />
            </div>

            <select
              aria-label="Filter by action type"
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
            >
              <option value="ALL">All Admin Actions</option>
              {Object.entries(ACTION_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <p className="text-xs font-medium text-slate-600 tabular-nums">
            {filtered.length} recorded event{filtered.length === 1 ? '' : 's'}
          </p>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <ClipboardList className="h-9 w-9 text-slate-300" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-slate-800">No audit events match</p>
            <p className="mt-1 text-xs text-slate-500">
              Admin actions such as manual marks, enrollments, and settings changes appear here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Target</th>
                  <th className="px-4 py-3">Details</th>
                  <th className="px-4 py-3">Admin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((entry) => {
                  const formattedTime = new Date(entry.timestamp).toLocaleString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  });
                  return (
                    <tr key={entry.id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {formattedTime}
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold text-[#1E3A8A] whitespace-nowrap">
                        {ACTION_LABELS[entry.action] ?? entry.action}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium text-slate-900 whitespace-nowrap">
                        {entry.target}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">{entry.details}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500 whitespace-nowrap">
                        {entry.actor}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
