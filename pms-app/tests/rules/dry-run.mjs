#!/usr/bin/env node
/**
 * Firestore 보안 규칙 모의 시험 — 규칙을 배포하지 않고 Google 의 규칙 시험 서비스(firebaserules projects.test)에 물어본다.
 *
 *   node tests/rules/dry-run.mjs                      작업 폴더의 firestore.rules 를 '새 규칙 기대값'으로 확인
 *   node tests/rules/dry-run.mjs --old <규칙 파일>     종전 규칙 파일을 '종전 기대값'으로 확인(판정이 바뀌는 건을 읽은 대로 맞는지)
 *   node tests/rules/dry-run.mjs --cases <파일.mjs>    다른 사례 파일 사용(기본: ./cases-access-gaps.mjs)
 *
 * 운영 자료를 읽거나 쓰지 않는다 — 규칙 글과 가짜 요청만 보낸다(사용자 문서 조회는 functionMocks 로 흉내 낸다). 배포도 아니다.
 * 인증은 이 컴퓨터에 로그인된 gcloud 사용자 토큰을 쓴다(토큰은 저장·출력하지 않는다). 만료됐으면 `gcloud auth login` 을 다시 한다.
 * 종전 규칙 파일은 예를 들어 `git show HEAD:pms-app/firestore.rules > /tmp/old.rules` 로 뽑는다.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const oldFile = opt('--old');
const which = oldFile ? 'old' : 'new';
const rulesPath = resolve(oldFile ?? resolve(HERE, '../../firestore.rules'));
const casesPath = resolve(opt('--cases') ?? resolve(HERE, 'cases-access-gaps.mjs'));
const PROJECT = process.env.FIREBASE_PROJECT ?? 'insung-pms';
const GCLOUD = process.env.GCLOUD ?? '/Users/sooya/Downloads/google-cloud-sdk/bin/gcloud';
const DB = '/databases/(default)/documents';

const { USERS, CASES } = await import(pathToFileURL(casesPath).href);
const mock = uid => ({ function: 'get', args: [{ exactValue: `${DB}/users/${uid}` }], result: { value: { data: USERS[uid] } } });

/** 사례 한 건: { label, new, old, actor, method, path, before?, after? } — new/old 는 새 규칙·종전 규칙에서 허용되는지 */
const testCases = CASES.map(c => {
  const request = { path: `${DB}/${c.path}`, method: c.method };
  if (c.actor) request.auth = { uid: c.actor };
  if (c.after !== undefined) request.resource = { data: c.after };
  const tc = { expectation: (which === 'new' ? c.new : c.old) ? 'ALLOW' : 'DENY', request };
  if (c.before !== undefined) tc.resource = { data: c.before };
  if (c.actor) tc.functionMocks = [mock(c.actor)];
  return tc;
});

let token;
try { token = execFileSync(GCLOUD, ['auth', 'print-access-token', `--project=${PROJECT}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
catch { console.error('gcloud 토큰을 받지 못했습니다 — `gcloud auth login` 으로 다시 로그인해 주세요.'); process.exit(2); }

const res = await fetch(`https://firebaserules.googleapis.com/v1/projects/${PROJECT}:test`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'x-goog-user-project': PROJECT },
  body: JSON.stringify({ source: { files: [{ name: 'firestore.rules', content: readFileSync(rulesPath, 'utf8') }] }, testSuite: { testCases } }),
});
if (!res.ok) { console.error('규칙 시험 서비스 오류', res.status, (await res.text()).slice(0, 800)); process.exit(2); }
const out = await res.json();

const issues = out.issues ?? [];
for (const i of issues) console.log(`규칙 컴파일 ${i.severity}: ${i.description} (줄 ${i.sourcePosition?.line ?? '?'})`);
const results = out.testResults ?? [];
let ok = 0;
CASES.forEach((c, i) => {
  const passed = results[i]?.state === 'SUCCESS';
  if (passed) ok++;
  console.log(`${passed ? '✅' : '❌'} [${testCases[i].expectation.padEnd(5)}]${c.new !== c.old ? ' ★' : '  '} ${c.label}`);
  if (!passed) console.log('     ', JSON.stringify({ state: results[i]?.state, errorMessages: results[i]?.errorMessages, debugMessages: results[i]?.debugMessages }).slice(0, 500));
});
const changed = CASES.filter(c => c.new !== c.old).length;
const errors = issues.filter(i => i.severity === 'ERROR').length;
console.log(`\n=== [${which === 'new' ? '새 규칙' : '종전 규칙'}] ${rulesPath}\n    통과 ${ok} / 실패 ${CASES.length - ok} (총 ${CASES.length}건, 응답 ${results.length}건 · ★ 판정이 바뀌는 건 ${changed}건) · 컴파일 오류 ${errors}건 ===`);
process.exit(ok === CASES.length && results.length === CASES.length && errors === 0 ? 0 : 1);
