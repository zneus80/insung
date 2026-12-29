'use client';

/**
 * 간편평가조직 — 'HR 이력' 묶음. HR 마스터·HR 관리자·최고관리자가 본다. (2026-12-29 개발자 결정)
 * 간편평가 대상자 전원의 업무목표계획서·연말 실적·평가 진행을 조회만 한다(종전 '업무목표계획서' 메뉴의 전체 조회 탭을 옮긴 것).
 * 누가 열 수 있는지는 lib/simple-eval.ts canViewAllSimpleEval 한곳에서 따진다 — 메뉴(Sidebar)·이 화면(자격이 없으면
 * 대시보드로 돌려보낸다)·서버(api/simple-eval/plan, 전체 자료를 내려줄지)가 모두 그 판정을 쓴다.
 * 화면 내용은 components/simple-eval/SimplePlanScreen 에 있다.
 */

import SimplePlanScreen from '@/components/simple-eval/SimplePlanScreen';

export default function SimpleEvalOrgPage() {
  return <SimplePlanScreen mode="overview" />;
}
