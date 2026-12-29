'use client';

/**
 * 간편평가조직 — HR 마스터 전용('HR 이력' 묶음). (2026-12-29 개발자 결정)
 * 간편평가 대상자 전원의 업무목표계획서·연말 실적·평가 진행을 조회만 한다.
 * 종전에는 '업무목표계획서' 메뉴의 전체 조회 탭이었고 최고관리자도 볼 수 있었다 — 이제 HR 마스터만 본다.
 * 누가 열 수 있는지는 lib/simple-eval.ts canViewAllSimpleEval 한곳에서 따진다 — 메뉴(Sidebar)·이 화면(자격이 없으면
 * 대시보드로 돌려보낸다)·서버(api/simple-eval/plan, 전체 자료를 내려줄지)가 모두 그 판정을 쓴다.
 * 화면 내용은 components/simple-eval/SimplePlanScreen 에 있다.
 */

import SimplePlanScreen from '@/components/simple-eval/SimplePlanScreen';

export default function SimpleEvalOrgPage() {
  return <SimplePlanScreen mode="overview" />;
}
