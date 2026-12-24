export const dynamic = 'force-dynamic';

/**
 * 알림 이메일 발송 (Gmail SMTP — 앱 비밀번호).
 *
 * 인증: Authorization: Bearer <Firebase ID Token> — 로그인 사용자만 호출 가능.
 * body: { userId, title, message, link? }
 *   userId: 수신자(사내 사용자) — 이메일 주소는 서버에서 users 컬렉션을 조회해 결정한다.
 *           (임의 외부 주소로 발송하는 오픈릴레이 방지)
 *
 * 발송 실패는 호출자에게 치명적이지 않음 — 인앱 알림이 1차 채널이고 이메일은 보조.
 */

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import nodemailer, { type Transporter } from 'nodemailer';
import { isCeoWriter } from '@/lib/ceo-viewer';

function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

let _transporter: Transporter | null = null;
function transporter() {
  if (!_transporter) {
    const user = process.env.GMAIL_USER;
    const pass = process.env.GMAIL_APP_PASSWORD;
    if (!user || !pass) throw new Error('GMAIL_USER / GMAIL_APP_PASSWORD 환경변수가 없습니다.');
    _transporter = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
  }
  return _transporter;
}

const APP_URL = 'https://insung-pms-730719313936.asia-northeast3.run.app';

// 남용 방지 — 로그인 사용자라도 이 경로로 사내 메일을 대량 발송하지 못하도록 호출자별 횟수 제한.
// (인스턴스 메모리 기준이라 인스턴스가 여러 개면 한도가 그만큼 늘지만, 스팸성 대량 발송은 막는다.)
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX = 300;   // 전 직원 공지(약 100명)·일괄 결재 알림을 막지 않는 수준
const rateLog = new Map<string, number[]>();
function rateLimited(uid: string): boolean {
  const now = Date.now();
  const recent = (rateLog.get(uid) ?? []).filter(t => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX) { rateLog.set(uid, recent); return true; }
  recent.push(now);
  rateLog.set(uid, recent);
  if (rateLog.size > 5000) rateLog.clear();   // 메모리 상한
  return false;
}
const MAX_TITLE = 200;
const MAX_MESSAGE = 1000;

export async function POST(req: NextRequest) {
  try {
    // 1) 호출자 인증 (로그인 사용자만)
    const authHeader = req.headers.get('authorization') ?? '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!idToken) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    const app = getAdminApp();
    // 잘못되거나 만료된 토큰은 서버 오류(500)가 아니라 인증 실패(401)로 응답
    let caller;
    try { caller = await getAuth(app).verifyIdToken(idToken); }
    catch { return NextResponse.json({ error: 'unauthorized' }, { status: 401 }); }

    // 2) 입력 검증 — kind: 'notification'(기본) | 'invite'(초대 메일)
    const { kind, userId, title, message, link, inviteToken } = await req.json();
    const isInvite = kind === 'invite';
    if (!userId || typeof userId !== 'string') {
      return NextResponse.json({ error: 'bad request' }, { status: 400 });
    }
    if (isInvite) {
      if (!inviteToken || typeof inviteToken !== 'string') {
        return NextResponse.json({ error: 'bad request' }, { status: 400 });
      }
    } else if (!title || !message || typeof title !== 'string' || typeof message !== 'string'
      || (link !== undefined && link !== null && (typeof link !== 'string' || link.length > 300))) {
      return NextResponse.json({ error: 'bad request' }, { status: 400 });
    }
    // 초대 메일(HR 전용)은 제외하고 호출자별 횟수 제한
    if (!isInvite && rateLimited(caller.uid)) return NextResponse.json({ error: 'too many requests' }, { status: 429 });

    const db = getFirestore(app);

    // 호출자는 직원 정보가 있는 활성 사용자여야 한다(로그인 계정만 만든 외부인·비활성 사용자의 메일 발송 차단)
    const callerSnap = await db.collection('users').doc(caller.uid).get();
    const c = callerSnap.data();
    if (!c || c.isActive === false) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

    // 초대 메일은 HR관리자·HR마스터·CEO 만 발송 가능
    //  (CEO 는 쓰기 자격이 있는 최고관리자만 — 조회 권한 계정은 초대장을 만들 수 없으므로 초대 메일도 보낼 수 없다, 2026-12-24)
    if (isInvite) {
      const allowed = !!c && (c.isHrAdmin === true || c.isHrMaster === true || isCeoWriter(c));
      if (!allowed) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    // 3) 수신자 이메일 — 서버에서 users 컬렉션 조회 (임의 주소 발송 차단)
    const userSnap = await db.collection('users').doc(userId).get();
    const email = userSnap.exists ? (userSnap.data()?.email as string | undefined) : undefined;
    const recipientName = userSnap.exists ? (userSnap.data()?.name as string | undefined) : undefined;
    if (!email || !email.includes('@')) {
      return NextResponse.json({ sent: false, reason: 'no-email' });
    }

    // ── 초대 메일 — 링크는 서버가 토큰으로 직접 구성(임의 URL 피싱 차단) ──
    if (isInvite) {
      const inviteUrl = `${APP_URL}/invite/${encodeURIComponent(inviteToken)}`;
      await transporter().sendMail({
        from: `"INSUNG PMS 알림 (발신전용)" <${process.env.GMAIL_USER}>`,
        to: email,
        replyTo: `"발신전용 — 회신 불가" <${process.env.GMAIL_USER}>`,
        subject: '[INSUNG PMS] 시스템 초대 안내',
        html: [
          '<div style="font-family:Apple SD Gothic Neo,Malgun Gothic,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px">',
          `<h2 style="font-size:16px;color:#111827;margin:0 0 12px">${escapeHtml(recipientName ?? '')}님, INSUNG PMS에 초대되었습니다</h2>`,
          '<p style="font-size:14px;color:#374151;line-height:1.6;margin:0 0 20px">아래 버튼을 눌러 비밀번호를 설정하고 계정을 활성화해 주세요.<br/>초대 링크는 <b>7일간</b> 유효합니다.</p>',
          `<a href="${escapeHtml(String(inviteUrl))}" style="display:inline-block;background:#2563eb;color:#fff;font-size:13px;font-weight:600;padding:10px 18px;border-radius:8px;text-decoration:none">계정 설정하기</a>`,
          '<p style="font-size:11px;color:#9ca3af;margin:20px 0 0">본 메일은 INSUNG PMS 시스템에서 자동 발송된 <b>발신전용</b> 메일입니다. 회신은 처리되지 않습니다.</p>',
          '</div>',
        ].join(''),
      });
      return NextResponse.json({ sent: true });
    }

    // 3-1) 수신자 개인 설정 — 이메일 알림을 켠 사용자에게만 발송(기본 비활성). 초대 메일은 위에서 처리되어 영향 없음.
    if (userSnap.data()?.emailNotificationsEnabled !== true) {
      return NextResponse.json({ sent: false, reason: 'disabled-by-recipient' });
    }

    // 4) 발송
    // 링크는 앱 내부 경로만 허용(영문·숫자·일부 기호) — 따옴표·꺾쇠로 메일 본문에 임의 HTML·외부 주소를 심는 것을 차단.
    const rawLink = typeof link === 'string' ? (link.startsWith('/') ? link : `/${link}`) : '';
    const safeLink = /^\/[A-Za-z0-9_\-./?=&%#]*$/.test(rawLink) && !rawLink.startsWith('//') ? rawLink : '';
    const url = escapeHtml(`${APP_URL}${safeLink}`);
    await transporter().sendMail({
      from: `"INSUNG PMS 알림 (발신전용)" <${process.env.GMAIL_USER}>`,
      to: email,
      replyTo: `"발신전용 — 회신 불가" <${process.env.GMAIL_USER}>`,
      // 제목은 고정 문구로 통일 — 업무명·인명이 메일 제목(미리보기·잠금화면)에 노출되지 않도록. 상세는 본문에서.
      subject: '[INSUNG PMS] 새로운 알림이 업데이트 되었습니다.',
      html: [
        '<div style="font-family:Apple SD Gothic Neo,Malgun Gothic,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px">',
        `<h2 style="font-size:16px;color:#111827;margin:0 0 12px">${escapeHtml(String(title).slice(0, MAX_TITLE))}</h2>`,
        `<p style="font-size:14px;color:#374151;line-height:1.6;white-space:pre-wrap;margin:0 0 20px">${escapeHtml(String(message).slice(0, MAX_MESSAGE))}</p>`,
        `<a href="${url}" style="display:inline-block;background:#2563eb;color:#fff;font-size:13px;font-weight:600;padding:10px 18px;border-radius:8px;text-decoration:none">INSUNG PMS에서 확인하기</a>`,
        '<p style="font-size:11px;color:#9ca3af;margin:20px 0 0">본 메일은 INSUNG PMS 시스템에서 자동 발송된 <b>발신전용</b> 메일입니다. 회신은 처리되지 않습니다.</p>',
        '</div>',
      ].join(''),
    });

    return NextResponse.json({ sent: true });
  } catch (e) {
    console.error('[알림메일] 발송 실패:', e);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
