'use client';

/**
 * 간편평가 업무목표계획서 — 단계 표시. (2026-12-28)
 *   계획서: 작성 → 팀장 승인 → 실장 승인 → 확정
 *   연말 실적: 실적 제출 → 팀장 평가 → 실장 평가 → 완료 (2026-12-29)
 * 단계는 서버가 조직 구조에서 계산해 내려준 것을 그대로 그린다.
 */

import { Check, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { SimplePlanStatus, SimpleReviewStatus } from '@/types';
import type { SimpleStepState } from '@/lib/simple-eval';

interface Step { label: string; leaderName: string; state: SimpleStepState }
interface Node { key: string; title: string; sub: string; state: SimpleStepState }

interface Props {
  ownerName: string;
  status: SimplePlanStatus | 'NONE' | null;
  steps: Step[];
  /** 좁은 자리(목록)용 — 이름 없이 작은 칩으로 */
  compact?: boolean;
}

const CHIP: Record<SimpleStepState, string> = {
  done: 'border-green-200 bg-green-50 text-green-700',
  current: 'border-blue-300 bg-blue-50 text-blue-700',
  todo: 'border-gray-200 bg-white text-gray-400',
};

function StepChips({ nodes, compact }: { nodes: Node[]; compact: boolean }) {
  return (
    <ol className={cn('flex flex-wrap items-center', compact ? 'gap-1' : 'gap-1.5')}>
      {nodes.map((n, i) => (
        <li key={n.key} className="flex items-center gap-1">
          {i > 0 && <ChevronRight className={cn('shrink-0 text-gray-300', compact ? 'h-3 w-3' : 'h-4 w-4')} aria-hidden />}
          <span
            className={cn(
              'inline-flex items-center gap-1 whitespace-nowrap rounded-full border font-medium',
              compact ? 'px-1.5 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs',
              CHIP[n.state],
            )}
            title={n.sub ? `${n.title} · ${n.sub}` : n.title}
          >
            {n.state === 'done' && <Check className="h-3 w-3" aria-hidden />}
            {n.title}
            {!compact && n.sub && <span className="font-normal opacity-80">· {n.sub}</span>}
            {n.state === 'current' && n.key !== 'write' && <span className="sr-only">(지금 차례)</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

export default function SimplePlanSteps({ ownerName, status, steps, compact = false }: Props) {
  const submitted = status === 'PENDING' || status === 'APPROVED';
  const approved = status === 'APPROVED';
  const nodes: Node[] = [
    { key: 'write', title: '작성', sub: ownerName, state: submitted ? 'done' : 'current' },
    ...steps.map((s, i) => ({ key: `s${i}`, title: `${s.label} 승인`, sub: s.leaderName || '미지정', state: s.state })),
    { key: 'final', title: '확정', sub: '', state: approved ? 'done' as const : 'todo' as const },
  ];
  return <StepChips nodes={nodes} compact={compact} />;
}

/** 연말 실적·평가 단계 — 평가자·전체 열람자 화면용(본인에게는 평가 진행 상황을 보여 주지 않는다) */
export function SimpleReviewSteps({ ownerName, status, steps, compact = false }: {
  ownerName: string;
  status: SimpleReviewStatus | 'NONE' | null;
  steps: Step[];
  compact?: boolean;
}) {
  const submitted = status === 'SUBMITTED' || status === 'DONE';
  const done = status === 'DONE';
  const nodes: Node[] = [
    { key: 'write', title: '실적 제출', sub: ownerName, state: submitted ? 'done' : 'current' },
    ...steps.map((s, i) => ({ key: `s${i}`, title: `${s.label} 평가`, sub: s.leaderName || '미지정', state: s.state })),
    { key: 'final', title: '완료', sub: '', state: done ? 'done' as const : 'todo' as const },
  ];
  return <StepChips nodes={nodes} compact={compact} />;
}
