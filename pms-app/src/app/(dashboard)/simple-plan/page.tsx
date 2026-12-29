'use client';

/**
 * 업무목표계획서 — 간편평가 대상자·책임자의 메뉴(내 계획서 · 내 실적 · 승인·평가).
 * 화면 내용은 components/simple-eval/SimplePlanScreen 에 있다.
 * 전체 조회(HR 마스터·HR 관리자·최고관리자)는 '간편평가조직'(admin/simple-eval)으로 옮겼다. (2026-12-29)
 */

import SimplePlanScreen from '@/components/simple-eval/SimplePlanScreen';

export default function SimplePlanPage() {
  return <SimplePlanScreen mode="work" />;
}
