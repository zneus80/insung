'use client';

/**
 * 간편평가 업무목표계획서 — 인쇄용 양식. (2026-12-28)
 * 종이 양식「업무목표계획서 (MBO)」와 같은 모양으로 찍는다: 표(구분·항목·가중치·세부내용·추진 일정·평가결과),
 * 합계, 아래 서명란(담당임원 / 부서·직책·이름). 위 오른쪽에는 시스템에서 이루어진 승인 기록을 함께 싣는다.
 *
 * 글자 크기는 화면용 글자 배율(--font-scale)에 영향받지 않도록 pt 로 직접 준다.
 * 인쇄 영역은 body 바로 아래에 두고(화면에서는 숨김), 인쇄하는 동안만 나머지 화면을 감춘다 — globals.css 참고.
 */

import { useEffect, useRef, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { SIMPLE_PLAN_SECTIONS, SIMPLE_PLAN_SECTION_LABEL, SIMPLE_PLAN_STATUS_LABEL } from '@/lib/simple-eval';
import type { SimplePlanView } from '@/lib/simple-eval-client';

const BLUE = '#0a1fa8';
const LINE = '1px solid #000';

const th: CSSProperties = {
  border: LINE, background: BLUE, color: '#fff', fontWeight: 700, textAlign: 'center',
  padding: '2.2mm 1mm', fontSize: '9.5pt', lineHeight: 1.35,
  WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact',
};
const td: CSSProperties = {
  border: LINE, padding: '1.8mm 1.6mm', fontSize: '9pt', lineHeight: 1.45, verticalAlign: 'top',
  whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
};
const center: CSSProperties = { textAlign: 'center', verticalAlign: 'middle' };

function ymd(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
}

export function SimplePlanPrintSheet({ view, year }: { view: SimplePlanView; year: number }) {
  const sheet = view.sheet;
  const items = sheet?.items ?? [];
  const status = sheet?.status ?? null;
  const submitted = status === 'PENDING' || status === 'APPROVED';
  // 평가결과 칸 — 본인 의견 + 승인 단계의 책임자(팀장·실장) 평가. 연초 계획서에서는 빈칸으로 둔다
  const resultCols = ['본인\n의견', ...view.steps.map(s => `${s.label}\n평가`)];
  const resultW = 7;
  const detailW = 100 - 8 - 22 - 6 - 11 - resultW * resultCols.length;
  const approvalOf = (orgId: string) => sheet?.approvals.find(a => a.orgId === orgId) ?? null;
  const who = [view.owner.orgName, view.owner.position, view.owner.name].filter(Boolean).join(' / ');
  const total = items.reduce((s, i) => s + i.weight, 0);
  // 항목 줄 높이 — 종이 양식처럼 표가 A4 가로 한 장을 채우도록 줄 수에 맞춰 늘린다(내용이 길면 그 줄만 더 늘어난다).
  // 한 장에서 제목·표 머리·합계·서명란을 뺀 높이가 약 115mm 라서, 여유를 두고 108mm 를 줄 수로 나눈다.
  const bodyRows = SIMPLE_PLAN_SECTIONS.reduce((n, section) => {
    const count = items.filter(i => i.section === section).length;
    const required = section === 'TASK' ? view.sectionWeights.task : view.sectionWeights.general;
    return n + (count > 0 ? count : required === 0 ? 0 : 1);
  }, 0);
  const rowHeight = `${Math.max(14, Math.min(54, Math.floor(108 / Math.max(1, bodyRows))))}mm`;

  return (
    <div style={{ color: '#000', background: '#fff', fontFamily: 'inherit' }}>
      {/* 제목 + 승인 기록 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '6mm', marginBottom: '4mm' }}>
        <div>
          <p style={{ fontSize: '20pt', fontWeight: 700, letterSpacing: '0.04em', margin: 0, lineHeight: 1.2 }}>
            업무목표계획서 <span style={{ fontSize: '13pt', fontWeight: 500 }}>(MBO)</span>
          </p>
          <p style={{ fontSize: '9.5pt', margin: '2mm 0 0' }}>
            {year}년 · {who}
            {status && (
              <span style={{ marginLeft: '3mm', color: '#444' }}>
                [{SIMPLE_PLAN_STATUS_LABEL[status]}{status === 'APPROVED' && sheet?.approvedAt ? ` ${ymd(sheet.approvedAt)}` : ''}]
              </span>
            )}
          </p>
        </div>
        <table style={{ borderCollapse: 'collapse', flexShrink: 0 }}>
          <tbody>
            <tr>
              <td rowSpan={2} style={{ ...td, ...center, width: '8mm', fontSize: '8.5pt', padding: '1mm', lineHeight: 1.6 }}>승<br />인</td>
              <td style={{ ...td, ...center, width: '24mm', fontSize: '8.5pt', padding: '1mm' }}>작성</td>
              {view.steps.map(s => (
                <td key={s.orgId} style={{ ...td, ...center, width: '24mm', fontSize: '8.5pt', padding: '1mm' }}>{s.label}</td>
              ))}
            </tr>
            <tr>
              <td style={{ ...td, ...center, height: '13mm', fontSize: '8.5pt', padding: '1mm' }}>
                {view.owner.name}
                {submitted && sheet?.submittedAt && <><br /><span style={{ fontSize: '7.5pt' }}>{ymd(sheet.submittedAt)}</span></>}
              </td>
              {view.steps.map(s => {
                const a = approvalOf(s.orgId);
                return (
                  <td key={s.orgId} style={{ ...td, ...center, height: '13mm', fontSize: '8.5pt', padding: '1mm' }}>
                    {a ? <>{a.byName}<br /><span style={{ fontSize: '7.5pt' }}>{ymd(a.at)}</span></> : ''}
                  </td>
                );
              })}
            </tr>
          </tbody>
        </table>
      </div>

      {/* 계획서 표 */}
      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', border: '1.5px solid #000' }}>
        <colgroup>
          <col style={{ width: '8%' }} />
          <col style={{ width: '22%' }} />
          <col style={{ width: '6%' }} />
          <col style={{ width: `${detailW}%` }} />
          <col style={{ width: '11%' }} />
          {resultCols.map((_, i) => <col key={i} style={{ width: `${resultW}%` }} />)}
        </colgroup>
        <thead style={{ display: 'table-header-group' }}>
          <tr>
            <th rowSpan={2} style={th}>구 분</th>
            <th rowSpan={2} style={th}>목표(평가)항목</th>
            <th rowSpan={2} style={th}>가중치<br />(%)</th>
            <th rowSpan={2} style={th}>달성목표<br />세부내용</th>
            <th rowSpan={2} style={th}>추진<br />일정</th>
            <th colSpan={resultCols.length} style={th}>평가결과</th>
          </tr>
          <tr>
            {resultCols.map(c => <th key={c} style={{ ...th, whiteSpace: 'pre-line' }}>{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {SIMPLE_PLAN_SECTIONS.map(section => {
            const rows = items.filter(i => i.section === section);
            const required = section === 'TASK' ? view.sectionWeights.task : view.sectionWeights.general;
            if (required === 0 && rows.length === 0) return null;
            const label = (
              <td rowSpan={Math.max(1, rows.length)} style={{ ...td, ...center, fontSize: '9.5pt' }}>
                {SIMPLE_PLAN_SECTION_LABEL[section]}<br />({required}%)
              </td>
            );
            if (rows.length === 0) {
              return (
                <tr key={section} style={{ breakInside: 'avoid', height: rowHeight }}>
                  {label}
                  <td style={td} /><td style={td} /><td style={td} /><td style={td} />
                  {resultCols.map((_, i) => <td key={i} style={td} />)}
                </tr>
              );
            }
            return rows.map((item, idx) => (
              <tr key={item.id} style={{ breakInside: idx === 0 ? undefined : 'avoid', height: rowHeight }}>
                {idx === 0 && label}
                <td style={{ ...td, fontWeight: 500 }}>{item.title}</td>
                <td style={{ ...td, textAlign: 'center' }}>{item.weight}%</td>
                <td style={td}>{item.detail}</td>
                <td style={td}>{item.schedule}</td>
                {resultCols.map((_, i) => <td key={i} style={td} />)}
              </tr>
            ));
          })}
          <tr style={{ breakInside: 'avoid' }}>
            <td style={{ ...td, ...center, fontSize: '9.5pt' }}>합 계</td>
            <td style={td} />
            <td style={{ ...td, ...center }}>{items.length > 0 ? `${total}%` : '100%'}</td>
            <td style={td} /><td style={td} />
            {resultCols.map((_, i) => <td key={i} style={td} />)}
          </tr>
        </tbody>
      </table>

      {/* 서명란 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '5mm', breakInside: 'avoid' }}>
        <div style={{ border: '1.5px solid #000', width: '46%', padding: '3mm 5mm', display: 'flex', justifyContent: 'space-between', fontSize: '15pt' }}>
          <span>담당임원</span><span>(인)</span>
        </div>
        <p style={{ fontSize: '13pt', margin: 0, paddingRight: '2mm' }}>{who} (인)</p>
      </div>
    </div>
  );
}

/**
 * 인쇄 실행 — 인쇄용 양식을 body 바로 아래에 그려 넣고 인쇄 창을 연다. 인쇄 창이 닫히면 onDone 을 부른다.
 * 누른 뒤에만 그려지므로(화면 조작으로 시작) 서버 렌더 때는 만들어지지 않는다.
 */
export function SimplePlanPrintPortal({ view, year, onDone }: { view: SimplePlanView; year: number; onDone: () => void }) {
  const doneRef = useRef(onDone);
  useEffect(() => { doneRef.current = onDone; });

  useEffect(() => {
    const cls = 'simple-plan-printing';
    document.documentElement.classList.add(cls);
    document.body.classList.add(cls);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      document.documentElement.classList.remove(cls);
      document.body.classList.remove(cls);
      doneRef.current();
    };
    window.addEventListener('afterprint', finish);
    // 인쇄용 양식이 그려진 다음에 인쇄 창을 연다
    const timer = window.setTimeout(() => window.print(), 80);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', finish);
      document.documentElement.classList.remove(cls);
      document.body.classList.remove(cls);
    };
  }, []);

  return createPortal(
    <div className="simple-plan-print-root">
      <SimplePlanPrintSheet view={view} year={year} />
    </div>,
    document.body,
  );
}
