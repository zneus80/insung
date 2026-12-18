export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { adminAuth } from '@/lib/firebase-admin';
import { requireHr } from '@/lib/api-auth';

import { generateTempPassword } from '@/lib/temp-password';

export async function POST(req: NextRequest) {
  try {
    const gate = await requireHr(req, { master: true });
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

    const { uid } = await req.json();
    if (!uid) return NextResponse.json({ error: 'uid 필요' }, { status: 400 });

    // 초기화할 때마다 새 임시 비밀번호 — 응답으로 한 번만 전달(서버·로그에 남기지 않음)
    const password = generateTempPassword();
    await adminAuth.getAuth().updateUser(uid, { password });
    // 기존 로그인 세션 무효화 — 초기화 사유가 계정 도용 의심일 수 있음
    await adminAuth.getAuth().revokeRefreshTokens(uid);
    return NextResponse.json({ ok: true, password });
  } catch (e: any) {
    console.error('[reset-password] 실패:', e);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
