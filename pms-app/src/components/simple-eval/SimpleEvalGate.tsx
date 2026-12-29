'use client';

/**
 * 간편평가 대상자가 표준 화면(핵심목표관리·주간업무보고·평가결과 확인·자기평가)을 주소로 직접 열었을 때의 안내. (2026-12-28)
 * 자기평가는 2026-12-29 추가 — 연말 본인 작성은 업무목표계획서의 '내 실적'(세부 실적 내역)에서 한다.
 * 대상자에게는 그 화면을 그리지 않고 업무목표계획서로 안내한다 — 주간업무보고는 열기만 해도 그 주 문서가 만들어지므로
 * 대상 여부 판정(조직 목록 읽기)이 끝날 때까지는 아무것도 그리지 않는다.
 * 대상자가 아니면 감싼 화면을 그대로 보여 준다.
 */

import Link from 'next/link';
import { ClipboardCheck } from 'lucide-react';
import Header from '@/components/layout/Header';
import { useAuth } from '@/contexts/AuthContext';

export default function SimpleEvalGate({ title, children }: { title: string; children: React.ReactNode }) {
  const { simpleEval } = useAuth();

  if (!simpleEval.ready) {
    return (
      <div className="flex h-full flex-col">
        <Header title={title} />
        <div className="flex flex-1 items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
        </div>
      </div>
    );
  }

  if (simpleEval.isTarget) {
    return (
      <div className="flex h-full flex-col">
        <Header title={title} />
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-xl border bg-white p-8 text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-blue-50">
              <ClipboardCheck className="h-6 w-6 text-blue-600" />
            </div>
            <p className="text-base font-semibold text-gray-900">간편평가 대상 조직입니다</p>
            <p className="mt-2 text-sm text-gray-500">
              간편평가 조직은 {title} 화면을 쓰지 않습니다. 한 해 목표와 평가는 업무목표계획서에서 진행합니다.
            </p>
            <Link
              href="/simple-plan"
              className="mt-5 inline-flex h-9 items-center justify-center rounded-lg bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-700"
            >
              업무목표계획서로 이동
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
