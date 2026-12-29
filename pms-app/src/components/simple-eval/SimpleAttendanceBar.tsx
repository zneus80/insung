'use client';

/**
 * 간편평가 평가 화면의 근태현황 — 그 해 지각·결근 횟수를 한 줄로 보여 준다. (2026-12-29)
 *
 * 표준 평가 화면(팀원평가)의 근태현황(`components/evaluation/AttendanceBody`)과 같은 자료·같은 표기이고,
 * 점수표 위에 육성면담서와 나란히 두려고 높이만 줄였다. 자료는 HR 이 근태 관리에서 넣은 연도별 한 건이다.
 */

import { CalendarClock } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Attendance } from '@/types';

export type SimpleAttendanceLoad = 'loading' | 'ready' | 'error';

interface Props {
  year: number;
  attendance: Attendance | null;
  load: SimpleAttendanceLoad;
}

export default function SimpleAttendanceBar({ year, attendance, load }: Props) {
  return (
    <section
      aria-label="근태현황"
      className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-gray-200 bg-white px-4 py-3"
    >
      <span className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
          <CalendarClock className="h-4 w-4" />
        </span>
        <span className="text-sm font-semibold text-gray-900">근태현황</span>
        <span className="text-xs text-gray-400">{year}년</span>
      </span>

      {load === 'loading' && <span className="text-sm text-gray-400">불러오는 중입니다.</span>}
      {load === 'error' && <span className="text-sm text-gray-500">근태현황을 불러오지 못했습니다.</span>}
      {load === 'ready' && (attendance ? (
        <dl className="flex items-center gap-6 text-sm">
          <div className="flex items-baseline gap-1.5">
            <dt className="text-gray-500">지각</dt>
            <dd className={cn('text-base font-bold', attendance.latenessCount > 0 ? 'text-amber-600' : 'text-gray-700')}>
              {attendance.latenessCount}회
            </dd>
          </div>
          <div className="flex items-baseline gap-1.5">
            <dt className="text-gray-500">결근</dt>
            <dd className={cn('text-base font-bold', attendance.absenceCount > 0 ? 'text-red-600' : 'text-gray-700')}>
              {attendance.absenceCount}회
            </dd>
          </div>
        </dl>
      ) : (
        <span className="text-sm text-gray-400">근태 입력 없음</span>
      ))}
    </section>
  );
}
