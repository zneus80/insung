'use client';

import { useState } from 'react';
import { Trophy } from 'lucide-react';
import { getTier, getTierProgress, getPointsToNextTier } from '@/lib/mileage-tier';
import { cn } from '@/lib/utils';
import MileageTop10Modal from './MileageTop10Modal';

interface MileageCardProps {
  points: number;
  className?: string;
}

// v0.75: 대시보드 마일리지 표시는 필수사항인 총 마일리지 점수만 표시.
//        제출 TDS / 지시 TDS 구분 표기는 제거 (마일리지 관리 페이지의 지급 내역으로 일원화)
export default function MileageCard({ points, className }: MileageCardProps) {
  const tier = getTier(points);
  const progress = getTierProgress(points);
  const remaining = getPointsToNextTier(points);
  const [showTop10, setShowTop10] = useState(false);

  return (
    <div className={cn(`rounded-xl border-2 p-4 space-y-3 ${tier.bg} ${tier.border}`, className)}>
      {/* 등급 + 점수 */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-2xl">{tier.icon}</span>
          <div>
            <p className={`text-xs font-semibold uppercase tracking-wide ${tier.color}`}>
              내 마일리지
            </p>
            <p className={`text-lg font-bold ${tier.color}`}>
              {tier.label}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {/* TOP 10 버튼 — 카드 톤에 맞춘 차분한 흰색 칩 (마일리지 Top 10 팝업) */}
          <button
            type="button"
            onClick={() => setShowTop10(true)}
            title="마일리지 TOP 10 보기"
            className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-white/70 hover:bg-white px-2 py-1 text-[11px] font-semibold text-gray-500 ring-1 ring-black/5 transition-colors cursor-pointer"
          >
            <Trophy className="h-3.5 w-3.5 text-amber-500" />
            TOP 10
          </button>
          <div className="text-right">
            <p className={`text-3xl font-bold ${tier.color}`}>
              {points.toLocaleString()}
            </p>
            <p className="text-xs text-gray-400">점</p>
          </div>
        </div>
      </div>

      {/* 진행 바 */}
      <div className="space-y-1">
        <div className="h-2 w-full rounded-full bg-white/60">
          <div
            className={`h-2 rounded-full transition-all ${tier.progressColor}`}
            style={{ width: `${progress}%` }}
          />
        </div>
        <p className="text-xs text-gray-500">
          {remaining !== null
            ? `다음 등급까지 ${remaining}점`
            : '최고 등급 달성! 🎉'}
        </p>
      </div>

      {showTop10 && <MileageTop10Modal onClose={() => setShowTop10(false)} />}
    </div>
  );
}
