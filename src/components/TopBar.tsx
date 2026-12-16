import React from 'react';
import { Camera, Menu } from 'lucide-react';
import { PageId } from '../types';

interface TopBarProps {
  activePage: PageId;
  demoMode: boolean;
  onOpenMobileMenu: () => void;
  onNavigate: (page: PageId) => void;
}

const PAGE_TITLES: Record<PageId, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Attendance Overview',
    subtitle: 'Daily presence, class breakdown, and exportable records',
  },
  'live-monitor': {
    title: 'Live Classroom Monitor',
    subtitle: 'Real-time facial recognition camera feed and scan controls',
  },
  'import-enroll': {
    title: 'Import & Enroll Students',
    subtitle: 'Batch roster upload and biometric face photo indexing',
  },
  students: {
    title: 'Students Directory',
    subtitle: 'Manage student profiles, uniform ID photos, and biometrics',
  },
  history: {
    title: 'Attendance History',
    subtitle: 'Browse and export past daily attendance logs by date',
  },
  settings: {
    title: 'System Settings',
    subtitle: 'Recognition threshold, scan cadence, and cloud integration credentials',
  },
  'audit-log': {
    title: 'Admin Audit Log',
    subtitle: 'Chronological record of manual overrides, enrollments, and updates',
  },
};

export const TopBar: React.FC<TopBarProps> = ({
  activePage,
  demoMode,
  onOpenMobileMenu,
  onNavigate,
}) => {
  const meta = PAGE_TITLES[activePage];

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6 lg:px-8">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>

        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 truncate">
            <span className="truncate">{meta.title}</span>
          </div>
          <p className="hidden text-xs text-slate-500 sm:block truncate">{meta.subtitle}</p>
        </div>
      </div>

      <div className="flex items-center gap-3 shrink-0">
        {demoMode && (
          <span className="hidden sm:inline-block text-xs font-medium text-amber-700 whitespace-nowrap">
            Simulation Active
          </span>
        )}
        {activePage !== 'live-monitor' && (
          <button
            type="button"
            onClick={() => onNavigate('live-monitor')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#1E3A8A] px-3 py-2 text-xs font-semibold text-white hover:bg-[#172E6E] transition-colors whitespace-nowrap shrink-0 sm:px-4"
          >
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="sm:hidden">Live Monitor</span>
            <span className="hidden sm:inline">Open Live Monitor</span>
          </button>
        )}
      </div>
    </header>
  );
};
