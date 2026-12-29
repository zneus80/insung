'use client';

/**
 * 간편평가 평가 화면의 육성면담서 — 점수표 바로 위에 내용을 그대로 펼쳐 보여 준다. (2026-12-29)
 *
 * 평가자가 따로 창을 열지 않아도 점수를 넣기 전에 자연스럽게 읽도록, 내 평가 차례이면 처음부터 펼쳐 둔다
 * (그 밖에는 접어 두고 한 줄로 보여 준다 — 누르면 펼친다).
 *
 * 보여 주는 자료는 종전의 '육성면담서 전체 보기' 창과 같다: 표준 평가와 같은 경로(api/evaluation/forms)가
 * 보는 사람에게 내려준 육성면담서 한 건이다. 열람 범위는 서버가 정하고, 이 화면은 받은 것만 그린다.
 */

import { useId, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, FileText, Loader2 } from 'lucide-react';
import MentoringPerfBody from '@/components/evaluation/MentoringPerfBody';
import { cn } from '@/lib/utils';
import type { SimpleMentoringState } from '@/lib/simple-eval-client';
import type { MentoringForm } from '@/types';

/** 육성면담서 내용을 읽어 온 결과 — none: 내려온 것이 없음(열람 범위 밖 등), error: 읽기 실패 */
export type SimpleMentoringLoad = 'loading' | 'ready' | 'none' | 'error';

interface Props {
  ownerName: string;
  /** 육성면담서 제출 상태 — 서버가 계획서와 함께 내려준 값 */
  state: SimpleMentoringState;
  form: MentoringForm | null;
  load: SimpleMentoringLoad;
  /** 지금 내가 평가할 차례인가 — 처음부터 펼쳐 두고, 미제출이면 평가 제출이 막힌다고 알린다 */
  myTurn: boolean;
}

function dateText(d: Date | undefined): string {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export default function SimpleMentoringCard({ ownerName, state, form, load, myTurn }: Props) {
  const [open, setOpen] = useState(myTurn);
  const bodyId = useId();

  const title = (
    <span className="flex items-center gap-2.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
        <FileText className="h-4 w-4" />
      </span>
      <span className="text-sm font-semibold text-gray-900">육성면담서</span>
    </span>
  );

  // 아직 제출되지 않음 — 펼칠 내용이 없다
  if (state !== 'SUBMITTED') {
    return (
      <section
        aria-label="육성면담서"
        className={cn('rounded-xl border px-4 py-3', myTurn ? 'border-amber-200 bg-amber-50' : 'border-gray-200 bg-white')}
      >
        <div className="flex flex-wrap items-center gap-2">
          {title}
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">
            {state === 'DRAFT' ? '작성 중' : '미제출'}
          </span>
        </div>
        {myTurn ? (
          <p className="mt-2 flex items-start gap-1.5 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>육성면담서가 아직 제출되지 않았습니다. 점수 임시저장은 되지만, 평가 제출은 육성면담서가 제출된 뒤에 할 수 있습니다.</span>
          </p>
        ) : (
          <p className="mt-2 text-sm text-gray-500">육성면담서가 아직 제출되지 않았습니다. 제출되면 이 자리에서 내용을 볼 수 있습니다.</p>
        )}
      </section>
    );
  }

  const submittedOn = dateText(form?.submittedAt);
  const meta = [
    submittedOn && `${submittedOn} 제출`,
    form?.interviewDate && `면담일 ${form.interviewDate}`,
    form?.interviewerName && `면담자 ${form.interviewerName}`,
    myTurn && '점수를 넣기 전에 확인해 주세요',
  ].filter(Boolean).join(' · ');

  return (
    <section
      aria-label="육성면담서"
      className={cn('overflow-hidden rounded-xl border bg-white', myTurn ? 'border-blue-200' : 'border-gray-200')}
    >
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 text-left transition-colors hover:bg-gray-50"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          {title}
          <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700">제출 완료</span>
          {meta && <span className="text-xs text-gray-500">{meta}</span>}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-gray-700">
          {open ? <>접기 <ChevronUp className="h-3.5 w-3.5" /></> : <>펼쳐 보기 <ChevronDown className="h-3.5 w-3.5" /></>}
        </span>
      </button>

      {open && (
        <div id={bodyId} className="border-t border-gray-100 bg-gray-50/70 p-4">
          {load === 'loading' && (
            <p className="flex items-center gap-2 py-6 text-sm text-gray-400">
              <Loader2 className="h-4 w-4 animate-spin" /> 육성면담서를 불러오는 중입니다.
            </p>
          )}
          {load === 'error' && (
            <p className="py-6 text-sm text-gray-500">육성면담서를 불러오지 못했습니다. 화면을 새로 고쳐 다시 열어 주세요.</p>
          )}
          {load === 'none' && (
            <p className="py-6 text-sm text-gray-500">
              {ownerName}님의 육성면담서 내용을 지금은 볼 수 없습니다(열람 범위가 아니거나 다시 작성 중일 수 있습니다).
            </p>
          )}
          {load === 'ready' && form && (
            <div className="space-y-4">
              <MentoringPerfBody form={form} layout="columns" />
              {form.interviewerOpinion?.trim() && (
                <div className="rounded-xl border border-gray-200 bg-white px-4 py-3">
                  <p className="mb-1.5 text-xs font-bold text-gray-500">면담자 의견</p>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-gray-800">{form.interviewerOpinion}</p>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
