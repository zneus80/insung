import 'server-only';

/**
 * 공통 초기 비밀번호 — 서버(Route Handler)에서만 사용한다.
 * ⚠️ 클라이언트 컴포넌트에서 import 하거나 값을 화면 코드에 직접 적지 말 것
 *    (브라우저 번들에 포함되어 로그인 없이 누구나 읽을 수 있게 된다).
 *  · 전사 배포를 위해 값을 통일해 둔 것은 의도된 설정 — 대신 초기 비밀번호 상태의 계정은
 *    users.mustChangePassword=true 로 표시해 첫 로그인 때 반드시 변경하게 한다.
 */
/** 직접 등록(신규 Auth 계정 생성) 시 부여 */
export const NEW_ACCOUNT_PASSWORD = 'Insung@1234!';
/** HR 마스터의 비밀번호 초기화·기존 Auth 계정 연결 시 부여 */
export const RESET_PASSWORD = '1q2w3e4r!';
