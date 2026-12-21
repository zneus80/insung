'use client';

import { useEffect, useMemo, useState } from 'react';
import { getAllUsers, getOrganizations } from '@/lib/firestore';
import { buildEvalLines, type EvalLineRow, type EvalLineIssue } from '@/lib/eval-line';
import { compareOrgByDisplayOrder } from '@/lib/approval-filters';
import { compareUserByRoleHire } from '@/lib/user-sort';
import Header from '@/components/layout/Header';
import AuthGuard from '@/components/layout/AuthGuard';
import { SearchInput } from '@/components/ui/search-input';
import { AlertTriangle, Info } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Organization, User } from '@/types';

export default function EvalLinePage() {
  return (
    <AuthGuard allowedRoles={[]} requireHrAdmin>
      <EvalLineContent />
    </AuthGuard>
  );
}

function EvalLineContent() {
  const [users, setUsers] = useState<User[]>([]);
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [onlyWarn, setOnlyWarn] = useState(false);

  useEffect(() => {
    Promise.all([getAllUsers(), getOrganizations()])
      .then(([u, o]) => { setUsers(u); setOrgs(o); })
      .finally(() => setLoading(false));
  }, []);

  const { rows, issues } = useMemo(() => buildEvalLines(users, orgs), [users, orgs]);

  // 평가 단위 → 팀 → 팀장·팀원(입사일순) 정렬
  const sorted = useMemo(() => {
    const orgById = new Map(orgs.map(o => [o.id, o]));
    const userById = new Map(users.map(u => [u.id, u]));
    const cmpOrg = (a?: string | null, b?: string | null) => {
      const oa = a ? orgById.get(a) : undefined; const ob = b ? orgById.get(b) : undefined;
      if (oa && ob) return compareOrgByDisplayOrder(oa, ob) || oa.name.localeCompare(ob.name, 'ko');
      return (oa ? 0 : 1) - (ob ? 0 : 1);
    };
    return [...rows].sort((a, b) =>
      cmpOrg(a.unitId, b.unitId) || cmpOrg(a.orgId, b.orgId)
      || compareUserByRoleHire(userById.get(a.userId)!, userById.get(b.userId)!));
  }, [rows, orgs, users]);

  const filtered = sorted.filter(r => {
    if (onlyWarn && r.warnings.length === 0) return false;
    const k = q.trim();
    if (!k) return true;
    return [r.name, r.orgName, r.unitName, r.confirmerName, r.finalName, ...r.opinions.map(o => o.name)].some(s => s.includes(k));
  });
  const warnCount = rows.filter(r => r.warnings.length > 0).length;

  return (
    <div>
      <Header title="평가 라인 조회" showBack />
      <div className="mx-auto max-w-7xl space-y-4 p-4 md:p-6">
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
          조직 관리와 사용자 관리에 등록된 내용으로 <b>자동 계산된 평가 라인</b>입니다. 이 화면에서는 바꿀 수 없고,
          고치려면 조직의 책임자·사용자의 소속을 수정하세요. 평가등급은 표시하지 않습니다.
        </div>

        {loading ? (
          <p className="py-10 text-center text-sm text-gray-400">불러오는 중...</p>
        ) : (
          <>
            <IssueBox issues={issues} />

            <div className="flex flex-wrap items-center gap-3">
              <div className="w-64"><SearchInput value={q} onChange={setQ} placeholder="이름·조직·평가자 검색" /></div>
              <label className="flex cursor-pointer select-none items-center gap-1.5 text-sm text-gray-600">
                <input type="checkbox" checked={onlyWarn} onChange={e => setOnlyWarn(e.target.checked)} className="h-4 w-4 rounded border-gray-300" />
                확인 필요만 보기 ({warnCount}명)
              </label>
              <span className="ml-auto text-xs text-gray-400">평가 대상 {rows.length}명 중 {filtered.length}명 표시</span>
            </div>

            <div className="overflow-x-auto rounded-lg border bg-white">
              <table className="w-full min-w-[980px] text-sm">
                <thead className="bg-gray-50 text-left text-xs text-gray-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">평가 단위</th>
                    <th className="px-3 py-2 font-medium">소속</th>
                    <th className="px-3 py-2 font-medium">이름</th>
                    <th className="px-3 py-2 font-medium">의견 작성자</th>
                    <th className="px-3 py-2 font-medium">등급 확정자</th>
                    <th className="px-3 py-2 font-medium">최종 확정자</th>
                    <th className="px-3 py-2 font-medium">확인 필요</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filtered.map(r => <Row key={r.userId} r={r} />)}
                  {filtered.length === 0 && (
                    <tr><td colSpan={7} className="px-3 py-8 text-center text-gray-400">표시할 인원이 없습니다.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-gray-400">
              · 등급 확정자 = 평가 단위(부문·공장 등)의 책임자, 최종 확정자 = 그 위의 상위 임원(없으면 등급 확정자가 단독 확정)<br />
              · 겸직자는 <b>소속 조직</b>의 평가 단위에서 평가받습니다. 겸직 팀의 팀원 평가는 겸직 팀장이 합니다.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

const roleLabel = (r: EvalLineRow) => (r.role === 'TEAM_LEAD' ? '팀장' : '팀원');

function Row({ r }: { r: EvalLineRow }) {
  return (
    <tr className={cn(r.warnings.length > 0 && 'bg-amber-50/50')}>
      <td className="px-3 py-2 text-gray-700">{r.unitName}</td>
      <td className="px-3 py-2 text-gray-700">
        {r.orgName}
        {r.concurrent.map(c => (
          <span key={c.orgName} className={cn('ml-1.5 rounded px-1.5 py-0.5 text-[11px]', c.unitDiffers ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-600')}>
            겸직 {c.orgName}{c.unitDiffers && c.unitName ? ` · ${c.unitName}` : ''}
          </span>
        ))}
      </td>
      <td className="px-3 py-2">
        <span className="font-medium text-gray-900">{r.name}</span>
        <span className="ml-1.5 text-xs text-gray-400">{roleLabel(r)}{r.position && r.position !== roleLabel(r) ? ` · ${r.position}` : ''}</span>
      </td>
      <td className="px-3 py-2 text-gray-700">
        {r.opinions.length === 0 ? <span className="text-gray-300">-</span> : r.opinions.map(o => (
          <div key={o.userId + o.stage}>{o.name} <span className="text-xs text-gray-400">{o.stage}</span></div>
        ))}
      </td>
      <td className="px-3 py-2 text-gray-700">{r.confirmerName || <span className="text-red-500">없음</span>}</td>
      <td className="px-3 py-2 text-gray-700">{r.finalName || <span className="text-gray-300">-</span>}</td>
      <td className="px-3 py-2 text-xs text-amber-700">
        {r.warnings.map(w => <div key={w}>{w}</div>)}
      </td>
    </tr>
  );
}

function IssueBox({ issues }: { issues: EvalLineIssue[] }) {
  if (issues.length === 0) return null;
  const warn = issues.filter(i => i.level === 'warn');
  const info = issues.filter(i => i.level === 'info');
  return (
    <div className="space-y-2 rounded-lg border bg-white p-4">
      <p className="text-sm font-semibold text-gray-800">조직 점검</p>
      {warn.map(i => (
        <div key={i.text} className="flex items-start gap-2 text-sm text-amber-800"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{i.text}</div>
      ))}
      {info.map(i => (
        <div key={i.text} className="flex items-start gap-2 text-sm text-gray-500"><Info className="mt-0.5 h-4 w-4 shrink-0" />{i.text}</div>
      ))}
    </div>
  );
}
