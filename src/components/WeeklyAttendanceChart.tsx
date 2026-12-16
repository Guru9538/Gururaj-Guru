import React, { useState } from 'react';
import { WeeklyDayPoint } from '../utils/attendanceLogic';

interface WeeklyAttendanceChartProps {
  data: WeeklyDayPoint[];
  loading?: boolean;
}

export const WeeklyAttendanceChart: React.FC<WeeklyAttendanceChartProps> = ({
  data,
  loading = false,
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="mb-4 flex items-center justify-between">
          <div className="h-5 w-48 animate-pulse rounded bg-slate-200" />
          <div className="h-4 w-32 animate-pulse rounded bg-slate-200" />
        </div>
        <div className="h-56 w-full animate-pulse rounded-lg bg-slate-100" />
      </div>
    );
  }

  const maxTotal = Math.max(1, ...data.map((d) => d.total));
  const chartHeight = 200;
  const chartWidth = 680;
  const padLeft = 36;
  const padRight = 16;
  const padTop = 16;
  const padBottom = 34;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;
  const slotW = plotW / Math.max(1, data.length);
  const barW = Math.min(34, slotW * 0.48);

  const gridTicks = [0, 0.25, 0.5, 0.75, 1];
  const hoveredPoint = hoveredIdx !== null ? data[hoveredIdx] : null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Weekly Attendance Trend</h2>
          <p className="text-xs text-slate-500">
            7-day Present vs. Absent headcount ending on selected date
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-[#16A34A]" aria-hidden="true" />
            Present
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-[#DC2626]" aria-hidden="true" />
            Absent
          </span>
        </div>
      </div>

      <div className="relative w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          className="h-56 w-full min-w-[460px]"
          role="img"
          aria-label="Weekly attendance bar chart"
        >
          {gridTicks.map((ratio) => {
            const y = padTop + plotH * (1 - ratio);
            const val = Math.round(maxTotal * ratio);
            return (
              <g key={ratio}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={chartWidth - padRight}
                  y2={y}
                  stroke="#E2E8F0"
                  strokeDasharray={ratio === 0 ? undefined : '3 3'}
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-slate-400 text-[10px] font-mono tabular-nums"
                >
                  {val}
                </text>
              </g>
            );
          })}

          {data.map((point, idx) => {
            const cx = padLeft + slotW * idx + slotW / 2;
            const presentH = (point.present / maxTotal) * plotH;
            const absentH = (point.absent / maxTotal) * plotH;
            const presentY = padTop + plotH - presentH;
            const absentY = presentY - absentH;
            const isHovered = hoveredIdx === idx;

            return (
              <g
                key={point.date}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="cursor-pointer"
              >
                {isHovered && (
                  <rect
                    x={cx - slotW * 0.42}
                    y={padTop}
                    width={slotW * 0.84}
                    height={plotH}
                    rx={6}
                    fill="#F1F5F9"
                  />
                )}

                {/* Absent segment stacked on top */}
                {point.absent > 0 && (
                  <rect
                    x={cx - barW / 2}
                    y={absentY}
                    width={barW}
                    height={Math.max(2, absentH)}
                    rx={3}
                    fill="#FCA5A5"
                    stroke="#DC2626"
                    strokeWidth="0.75"
                  />
                )}

                {/* Present segment at base */}
                {point.present > 0 && (
                  <rect
                    x={cx - barW / 2}
                    y={presentY}
                    width={barW}
                    height={Math.max(2, presentH)}
                    rx={3}
                    fill="#16A34A"
                  />
                )}

                <text
                  x={cx}
                  y={chartHeight - 10}
                  textAnchor="middle"
                  className={`text-[10px] tabular-nums ${
                    isHovered ? 'fill-slate-900 font-semibold' : 'fill-slate-500'
                  }`}
                >
                  {point.label.split(',')[0]}
                </text>
              </g>
            );
          })}
        </svg>

        {hoveredPoint && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 tabular-nums">
            <span className="font-semibold text-slate-900">{hoveredPoint.label}</span>
            <div className="flex items-center gap-4">
              <span className="text-emerald-700 font-medium">
                Present: {hoveredPoint.present} ({hoveredPoint.rate}%)
              </span>
              <span className="text-red-700 font-medium">Absent: {hoveredPoint.absent}</span>
              <span className="text-slate-500">Enrolled: {hoveredPoint.total}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
