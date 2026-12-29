'use client';

/**
 * 간편평가 세부 실적 내역 표 — 본인 작성, 평가자 점수 입력, 조회에 같이 쓴다. (2026-12-29)
 * 종이 양식(업무목표계획서 세부 실적 내역)의 열 순서를 따른다:
 *   구분 | 목표(평가)항목 | 만점(가중치) | 실적 내용 | 평가결과(본인 · 팀장 · 실장)
 * 점수는 그 항목의 가중치가 만점이다(가중치 20% → 20점 만점). 합계가 100점 만점 총점.
 * 평가 칸은 서버가 내려준 것만 그린다 — 볼 수 없는 평가는 칸 자체가 없다.
 */

import { Fragment } from 'react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  SIMPLE_PLAN_SECTIONS, SIMPLE_PLAN_SECTION_LABEL, SIMPLE_REVIEW_LIMITS,
  simpleScoreTotal, simpleSelfTotal, type SectionWeights,
} from '@/lib/simple-eval';
import type { SimplePlanItem, SimplePlanSection, SimpleReviewEntry, SimpleScoreItem } from '@/types';

/** 제출된 평가 한 칸(읽기 전용) */
export interface SimpleScoreColumn {
  key: string;
  /** 팀장·실장 등 */
  label: string;
  items: SimpleScoreItem[];
}

interface Props {
  items: SimplePlanItem[];
  weights: SectionWeights;
  entries: SimpleReviewEntry[];
  /** true 면 본인이 실적 내용·본인 점수를 고칠 수 있다 */
  editable?: boolean;
  /** 저장 중 등 — 입력을 잠근다 */
  busy?: boolean;
  onChange?: (entries: SimpleReviewEntry[]) => void;
  /** 제출된 평가 — 아래 단계부터 */
  scores?: SimpleScoreColumn[];
  /** 지금 내가 넣는 평가 — 입력 칸으로 붙는다 */
  myScore?: { label: string; items: SimpleScoreItem[]; onChange: (items: SimpleScoreItem[]) => void };
}

const requiredOf = (w: SectionWeights, s: SimplePlanSection) => (s === 'TASK' ? w.task : w.general);

/** 점수 입력 — 빈칸은 null, 숫자는 0 ~ 만점 사이 정수로 맞춘다 */
function ScoreInput({ value, max, disabled, label, onChange }: {
  value: number | null; max: number; disabled?: boolean; label: string; onChange: (v: number | null) => void;
}) {
  return (
    <div className="flex items-center justify-center gap-1">
      <Input
        type="number"
        inputMode="numeric"
        min={0}
        max={max}
        step={1}
        value={value ?? ''}
        onChange={e => {
          if (e.target.value === '') { onChange(null); return; }
          const n = Math.floor(Number(e.target.value));
          onChange(Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : null);
        }}
        disabled={disabled}
        aria-label={label}
        className="h-9 w-14 px-1 text-center"
      />
      <span className="shrink-0 text-xs text-gray-400">/{max}</span>
    </div>
  );
}

export default function SimpleResultTable({ items, weights, entries, editable = false, busy = false, onChange, scores = [], myScore }: Props) {
  const entryOf = (id: string) => entries.find(e => e.itemId === id);
  const patch = (id: string, change: Partial<SimpleReviewEntry>) =>
    onChange?.(items.map(i => {
      const cur = entryOf(i.id) ?? { itemId: i.id, content: '', selfScore: null };
      return i.id === id ? { ...cur, ...change } : cur;
    }));
  const myOf = (id: string) => myScore?.items.find(s => s.itemId === id)?.score ?? null;
  const patchMine = (id: string, score: number | null) =>
    myScore?.onChange(items.map(i => ({ itemId: i.id, score: i.id === id ? score : myOf(i.id) })));

  const resultCols = 1 + scores.length + (myScore ? 1 : 0);
  const totalWeight = items.reduce((s, i) => s + i.weight, 0);
  // 입력 칸은 숫자와 '/만점'이 함께 들어가 조금 넓다
  const selfW = editable ? 'w-[104px]' : resultCols === 1 ? 'w-[84px]' : 'w-[68px]';
  // 가장 넓은 경우(본인 + 팀장 + 내 입력 칸)도 1280px 창에서 옆으로 밀리지 않게 잡는다 — 그보다 좁으면 표 안에서 좌우로 넘긴다
  const minWidth = 780 + (editable ? 36 : 0) + scores.length * 68 + (myScore ? 104 : 0);

  if (items.length === 0) {
    return (
      <div className="rounded-xl border bg-white px-6 py-12 text-center text-sm text-gray-400">
        확정된 계획서에 항목이 없습니다.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
      <table className="w-full border-collapse text-sm" style={{ minWidth }}>
        <colgroup>
          <col className="w-[96px]" />
          <col className="w-[24%]" />
          <col className="w-[60px]" />
          <col />
          <col className={selfW} />
          {scores.map(s => <col key={s.key} className="w-[68px]" />)}
          {myScore && <col className="w-[104px]" />}
        </colgroup>
        <thead>
          <tr className="bg-blue-900 text-white">
            <th rowSpan={2} className="border-r border-blue-800 px-2 py-2 text-center font-semibold">구분</th>
            <th rowSpan={2} className="border-r border-blue-800 px-2 py-2 text-center font-semibold">목표(평가)항목</th>
            <th rowSpan={2} className="border-r border-blue-800 px-1 py-2 text-center font-semibold">만점</th>
            <th rowSpan={2} className="border-r border-blue-800 px-2 py-2 text-center font-semibold">실적 내용</th>
            <th colSpan={resultCols} className="whitespace-nowrap border-b border-blue-800 px-2 py-1.5 text-center font-semibold">평가결과</th>
          </tr>
          <tr className="bg-blue-900 text-white">
            <th className={cn('whitespace-nowrap px-1 py-1.5 text-center text-xs font-semibold', resultCols > 1 && 'border-r border-blue-800')}>본인</th>
            {scores.map((s, i) => (
              <th
                key={s.key}
                className={cn('whitespace-nowrap px-1 py-1.5 text-center text-xs font-semibold', (i < scores.length - 1 || myScore) && 'border-r border-blue-800')}
              >
                {s.label}
              </th>
            ))}
            {myScore && <th className="whitespace-nowrap bg-blue-700 px-1 py-1.5 text-center text-xs font-semibold">{myScore.label} 평가</th>}
          </tr>
        </thead>
        <tbody>
          {SIMPLE_PLAN_SECTIONS.map(section => {
            const rows = items.filter(i => i.section === section);
            if (rows.length === 0) return null;
            return (
              <Fragment key={section}>
                {rows.map((item, idx) => {
                  const entry = entryOf(item.id);
                  const name = `${SIMPLE_PLAN_SECTION_LABEL[section]} ${idx + 1}번`;
                  return (
                    <tr key={item.id} className="align-top">
                      {idx === 0 && (
                        <td rowSpan={rows.length} className="border-r border-t border-gray-200 bg-gray-50 px-2 py-3 text-center align-middle">
                          <p className="font-semibold text-gray-900">{SIMPLE_PLAN_SECTION_LABEL[section]}</p>
                          <p className="text-xs text-gray-500">({requiredOf(weights, section)}%)</p>
                        </td>
                      )}
                      <td className="border-r border-t border-gray-200 px-2 py-2">
                        <p className="whitespace-pre-wrap break-words font-medium text-gray-900">{item.title}</p>
                        {(item.detail || item.schedule) && (
                          <div className="mt-1.5 space-y-0.5 text-xs text-gray-500">
                            {item.detail && (
                              <p className="whitespace-pre-wrap break-words"><span className="text-gray-400">달성목표</span> {item.detail}</p>
                            )}
                            {item.schedule && (
                              <p className="whitespace-pre-wrap break-words"><span className="text-gray-400">추진 일정</span> {item.schedule}</p>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="border-r border-t border-gray-200 px-1 py-2 text-center font-medium text-gray-900">{item.weight}</td>
                      <td className="border-r border-t border-gray-200 px-2 py-2">
                        {editable ? (
                          <Textarea
                            value={entry?.content ?? ''}
                            onChange={e => patch(item.id, { content: e.target.value })}
                            maxLength={SIMPLE_REVIEW_LIMITS.content}
                            disabled={busy}
                            placeholder="이 항목에서 한 해 동안 한 일과 결과"
                            aria-label={`${name} 실적 내용`}
                            className="min-h-24"
                          />
                        ) : (
                          <p className="whitespace-pre-wrap break-words text-gray-800">
                            {entry?.content || <span className="text-gray-300">-</span>}
                          </p>
                        )}
                      </td>
                      <td className={cn('border-t border-gray-200 px-1 py-2 text-center', resultCols > 1 && 'border-r')}>
                        {editable ? (
                          <ScoreInput
                            value={entry?.selfScore ?? null}
                            max={item.weight}
                            disabled={busy}
                            label={`${name} 본인 점수 (${item.weight}점 만점)`}
                            onChange={v => patch(item.id, { selfScore: v })}
                          />
                        ) : (
                          <span className="font-medium text-gray-900">{entry?.selfScore ?? <span className="text-gray-300">-</span>}</span>
                        )}
                      </td>
                      {scores.map((s, i) => (
                        <td
                          key={s.key}
                          className={cn('border-t border-gray-200 px-1 py-2 text-center', (i < scores.length - 1 || myScore) && 'border-r')}
                        >
                          <span className="font-medium text-gray-900">
                            {s.items.find(x => x.itemId === item.id)?.score ?? <span className="text-gray-300">-</span>}
                          </span>
                        </td>
                      ))}
                      {myScore && (
                        <td className="border-t border-gray-200 bg-blue-50/50 px-1 py-2 text-center">
                          <ScoreInput
                            value={myOf(item.id)}
                            max={item.weight}
                            disabled={busy}
                            label={`${name} ${myScore.label} 평가 점수 (${item.weight}점 만점)`}
                            onChange={v => patchMine(item.id, v)}
                          />
                        </td>
                      )}
                    </tr>
                  );
                })}
              </Fragment>
            );
          })}
          <tr className="bg-gray-50">
            <td className="border-r border-t border-gray-200 px-2 py-2.5 text-center font-semibold text-gray-900">합계</td>
            <td className="border-r border-t border-gray-200" />
            <td className="border-r border-t border-gray-200 px-1 py-2.5 text-center font-semibold text-gray-900">{totalWeight}</td>
            <td className="border-r border-t border-gray-200 px-3 py-2.5 text-xs text-gray-500">
              점수는 항목마다 만점(가중치) 안에서 적습니다. 합계가 100점 만점 총점입니다.
            </td>
            <td className={cn('border-t border-gray-200 px-1 py-2.5 text-center font-semibold text-gray-900', resultCols > 1 && 'border-r')}>
              {simpleSelfTotal(items.map(i => ({ selfScore: entryOf(i.id)?.selfScore ?? null })))}
            </td>
            {scores.map((s, i) => (
              <td
                key={s.key}
                className={cn('border-t border-gray-200 px-1 py-2.5 text-center font-semibold text-gray-900', (i < scores.length - 1 || myScore) && 'border-r')}
              >
                {simpleScoreTotal(items.map(it => ({ score: s.items.find(x => x.itemId === it.id)?.score ?? null })))}
              </td>
            ))}
            {myScore && (
              <td className="border-t border-gray-200 bg-blue-50/50 px-1 py-2.5 text-center font-semibold text-blue-800">
                {simpleScoreTotal(items.map(it => ({ score: myOf(it.id) })))}
              </td>
            )}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
