'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { onSnapshot, doc } from 'firebase/firestore';
import { db } from '@/lib/firebase';

const CALENDAR_YEAR = new Date().getFullYear();

interface ActiveYearContextValue {
  activeYear: number;       // HR관리자가 설정한 활성 연도
  calendarYear: number;     // 실제 달력상 현재 연도
  loading: boolean;
  lockedYears: number[];    // 확정(잠금)된 연도 목록
  isYearLocked: (year: number) => boolean;  // 해당 연도가 확정(읽기 전용)인지
  activeYearLocked: boolean; // 현재 활성 연도가 확정 상태인지
}

const ActiveYearContext = createContext<ActiveYearContextValue>({
  activeYear: CALENDAR_YEAR,
  calendarYear: CALENDAR_YEAR,
  loading: true,
  lockedYears: [],
  isYearLocked: () => false,
  activeYearLocked: false,
});

export function ActiveYearProvider({ children }: { children: React.ReactNode }) {
  const [activeYear, setActiveYear] = useState(CALENDAR_YEAR);
  const [lockedYears, setLockedYears] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);

  // 실시간 구독 — HR 관리자가 연도 전환·확정을 하면 모든 열린 탭에서 자동 반영
  useEffect(() => {
    const ref = doc(db, 'systemSettings', 'global');
    const unsub = onSnapshot(
      ref,
      snap => {
        if (snap.exists()) {
          const d = snap.data();
          if (typeof d.activeYear === 'number') setActiveYear(d.activeYear);
          setLockedYears(Array.isArray(d.lockedYears)
            ? d.lockedYears.filter((y: unknown): y is number => typeof y === 'number')
            : []);
        }
        setLoading(false);
      },
      () => setLoading(false),
    );
    return () => unsub();
  }, []);

  const isYearLocked = (year: number) => lockedYears.includes(year);

  // 활성 연도를 읽어오기 전에는 하위 화면을 그리지 않는다.
  //  달력 연도(초기값)와 활성 연도가 다른 기간(예: 1월 — 전년도 평가 진행 중)에 화면이 달력 연도로 먼저 열리면,
  //  처음 값으로 연도를 고정하는 화면(육성면담서·평가결과)과 처음 한 번만 조회하는 화면(팀원평가·대시보드)이
  //  엉뚱한 연도로 굳는다. 첫 응답까지 잠깐 로딩을 보여 주고, 구독 실패 시에는 기존처럼 달력 연도로 진행한다.
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
      </div>
    );
  }

  return (
    <ActiveYearContext.Provider value={{
      activeYear, calendarYear: CALENDAR_YEAR, loading,
      lockedYears, isYearLocked, activeYearLocked: lockedYears.includes(activeYear),
    }}>
      {children}
    </ActiveYearContext.Provider>
  );
}

export function useActiveYear(): ActiveYearContextValue {
  return useContext(ActiveYearContext);
}
