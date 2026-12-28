'use client';

/**
 * 간편평가 업무목표계획서 표 — 작성(편집)과 조회에 같이 쓴다. (2026-12-28)
 * 양식(업무목표계획서 MBO)의 열 순서를 따른다: 구분 | 목표(평가)항목 | 가중치(%) | 달성목표 세부내용 | 추진 일정
 * 평가결과 칸(본인 의견·팀장 평가·실장 평가)은 연말 평가 단계에서 붙는다.
 */

import { Fragment } from 'react';
import { Plus, Trash2, CheckCircle2, AlertCircle } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  SIMPLE_PLAN_SECTIONS, SIMPLE_PLAN_SECTION_LABEL, SIMPLE_PLAN_LIMITS, simplePlanSectionSum,
  type SectionWeights,
} from '@/lib/simple-eval';
import type { SimplePlanItem, SimplePlanSection } from '@/types';

interface Props {
  items: SimplePlanItem[];
  weights: SectionWeights;
  /** true 면 칸을 고칠 수 있다 */
  editable?: boolean;
  /** 저장 중 등 — 입력을 잠근다 */
  busy?: boolean;
  onChange?: (items: SimplePlanItem[]) => void;
}

const requiredOf = (w: SectionWeights, s: SimplePlanSection) => (s === 'TASK' ? w.task : w.general);

export function newSimplePlanItem(section: SimplePlanSection): SimplePlanItem {
  return { id: crypto.randomUUID(), section, title: '', weight: 0, detail: '', schedule: '' };
}

export default function SimplePlanTable({ items, weights, editable = false, busy = false, onChange }: Props) {
  const patch = (id: string, change: Partial<SimplePlanItem>) =>
    onChange?.(items.map(i => (i.id === id ? { ...i, ...change } : i)));

  const add = (section: SimplePlanSection) => {
    // 같은 구분의 마지막 항목 뒤에 넣는다. 그 구분의 첫 항목이면 과제평가는 맨 앞, 일반업무는 맨 뒤
    const next = [...items];
    let lastSame = -1;
    next.forEach((it, i) => { if (it.section === section) lastSame = i; });
    const at = lastSame >= 0 ? lastSame + 1 : (section === 'TASK' ? 0 : next.length);
    next.splice(at, 0, newSimplePlanItem(section));
    onChange?.(next);
  };

  const remove = (item: SimplePlanItem) => {
    const hasContent = !!(item.title.trim() || item.detail.trim() || item.schedule.trim());
    if (hasContent && !confirm('이 항목을 삭제하시겠습니까?')) return;
    onChange?.(items.filter(i => i.id !== item.id));
  };

  const total = items.reduce((s, i) => s + (Number.isFinite(i.weight) ? i.weight : 0), 0);
  const cols = editable ? 6 : 5;

  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
      <table className="w-full min-w-[880px] border-collapse text-sm">
        <colgroup>
          <col className="w-[104px]" />
          <col className="w-[24%]" />
          <col className="w-[88px]" />
          <col />
          <col className="w-[18%]" />
          {editable && <col className="w-[44px]" />}
        </colgroup>
        <thead>
          <tr className="bg-blue-900 text-white">
            <th className="border-r border-blue-800 px-2 py-2.5 text-center font-semibold">구분</th>
            <th className="border-r border-blue-800 px-2 py-2.5 text-center font-semibold">목표(평가)항목</th>
            <th className="border-r border-blue-800 px-2 py-2.5 text-center font-semibold">가중치(%)</th>
            <th className="border-r border-blue-800 px-2 py-2.5 text-center font-semibold">달성목표 세부내용</th>
            <th className={cn('px-2 py-2.5 text-center font-semibold', editable && 'border-r border-blue-800')}>추진 일정</th>
            {editable && <th className="px-1 py-2.5"><span className="sr-only">삭제</span></th>}
          </tr>
        </thead>
        <tbody>
          {SIMPLE_PLAN_SECTIONS.map(section => {
            const rows = items.filter(i => i.section === section);
            const required = requiredOf(weights, section);
            // 가중치가 0%인 구분은 쓰지 않는다 — 남아 있는 항목이 있을 때만 보여 준다(지워야 제출된다)
            if (required === 0 && rows.length === 0) return null;
            const sum = simplePlanSectionSum(items, section);
            const matched = sum === required && rows.length > 0;
            const atLimit = rows.length >= SIMPLE_PLAN_LIMITS.itemsPerSection;
            const span = rows.length + (editable ? 1 : 0) || 1;

            const sectionCell = (
              <td rowSpan={span} className="border-r border-t border-gray-200 bg-gray-50 px-2 py-3 text-center align-middle">
                <p className="font-semibold text-gray-900">{SIMPLE_PLAN_SECTION_LABEL[section]}</p>
                <p className="text-xs text-gray-500">({required}%)</p>
                {editable && (
                  <p className={cn(
                    'mt-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                    matched ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-600',
                  )}>
                    {matched ? <CheckCircle2 className="h-3 w-3" /> : <AlertCircle className="h-3 w-3" />}
                    소계 {sum}%
                  </p>
                )}
              </td>
            );

            return (
              <Fragment key={section}>
                {rows.map((item, idx) => (
                  <tr key={item.id} className="align-top">
                    {idx === 0 && sectionCell}
                    <td className="border-r border-t border-gray-200 px-2 py-2">
                      {editable ? (
                        <Textarea
                          value={item.title}
                          onChange={e => patch(item.id, { title: e.target.value })}
                          maxLength={SIMPLE_PLAN_LIMITS.title}
                          disabled={busy}
                          placeholder="목표(평가)항목"
                          aria-label={`${SIMPLE_PLAN_SECTION_LABEL[section]} ${idx + 1}번 목표(평가)항목`}
                          className="min-h-10 resize-none"
                        />
                      ) : (
                        <p className="whitespace-pre-wrap break-words font-medium text-gray-900">{item.title}</p>
                      )}
                    </td>
                    <td className="border-r border-t border-gray-200 px-2 py-2 text-center">
                      {editable ? (
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={100}
                          step={1}
                          value={item.weight === 0 ? '' : item.weight}
                          onChange={e => {
                            const n = Math.floor(Number(e.target.value));
                            patch(item.id, { weight: Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0 });
                          }}
                          disabled={busy}
                          placeholder="0"
                          aria-label={`${SIMPLE_PLAN_SECTION_LABEL[section]} ${idx + 1}번 가중치`}
                          className="text-center"
                        />
                      ) : (
                        <span className="font-medium text-gray-900">{item.weight}%</span>
                      )}
                    </td>
                    <td className="border-r border-t border-gray-200 px-2 py-2">
                      {editable ? (
                        <Textarea
                          value={item.detail}
                          onChange={e => patch(item.id, { detail: e.target.value })}
                          maxLength={SIMPLE_PLAN_LIMITS.detail}
                          disabled={busy}
                          placeholder="달성목표 세부내용"
                          aria-label={`${SIMPLE_PLAN_SECTION_LABEL[section]} ${idx + 1}번 달성목표 세부내용`}
                          className="min-h-16"
                        />
                      ) : (
                        <p className="whitespace-pre-wrap break-words text-gray-800">{item.detail}</p>
                      )}
                    </td>
                    <td className={cn('border-t border-gray-200 px-2 py-2', editable && 'border-r')}>
                      {editable ? (
                        <Textarea
                          value={item.schedule}
                          onChange={e => patch(item.id, { schedule: e.target.value })}
                          maxLength={SIMPLE_PLAN_LIMITS.schedule}
                          disabled={busy}
                          placeholder="예: 연중, 3~6월"
                          aria-label={`${SIMPLE_PLAN_SECTION_LABEL[section]} ${idx + 1}번 추진 일정`}
                          className="min-h-10"
                        />
                      ) : (
                        <p className="whitespace-pre-wrap break-words text-gray-800">{item.schedule || <span className="text-gray-300">-</span>}</p>
                      )}
                    </td>
                    {editable && (
                      <td className="border-t border-gray-200 px-1 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => remove(item)}
                          disabled={busy}
                          className="rounded-md p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-40"
                          aria-label={`${SIMPLE_PLAN_SECTION_LABEL[section]} ${idx + 1}번 항목 삭제`}
                          title="항목 삭제"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                {editable && (
                  <tr>
                    {rows.length === 0 && sectionCell}
                    <td colSpan={cols - 1} className="border-t border-gray-200 px-2 py-2">
                      {required === 0 ? (
                        <p className="text-xs text-red-600">이 구분은 가중치가 0%입니다. 항목을 삭제해 주세요.</p>
                      ) : (
                        <button
                          type="button"
                          onClick={() => add(section)}
                          disabled={busy || atLimit}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:text-gray-400 disabled:hover:bg-transparent"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {SIMPLE_PLAN_SECTION_LABEL[section]} 항목 추가
                          {atLimit && ` (최대 ${SIMPLE_PLAN_LIMITS.itemsPerSection}개)`}
                        </button>
                      )}
                    </td>
                  </tr>
                )}
                {!editable && rows.length === 0 && (
                  <tr>
                    {sectionCell}
                    <td colSpan={cols - 1} className="border-t border-gray-200 px-3 py-4 text-center text-xs text-gray-400">
                      작성된 항목이 없습니다.
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
          <tr className="bg-gray-50">
            <td className="border-r border-t border-gray-200 px-2 py-2.5 text-center font-semibold text-gray-900">합계</td>
            <td className="border-r border-t border-gray-200" />
            <td className={cn(
              'border-r border-t border-gray-200 px-2 py-2.5 text-center font-semibold',
              total === 100 ? 'text-gray-900' : 'text-red-600',
            )}>
              {total}%
            </td>
            <td colSpan={cols - 3} className="border-t border-gray-200 px-3 py-2.5 text-xs text-gray-500">
              {editable && total !== 100 && '구분별 가중치 합을 맞추면 합계가 100%가 됩니다.'}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
