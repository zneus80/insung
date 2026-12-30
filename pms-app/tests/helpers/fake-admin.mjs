/**
 * 시험용 firebase-admin 대역 — 메모리 안의 작은 Firestore.
 *
 * 서버 경로(src/app/api/…)를 에뮬레이터 없이 시험하려고 둔다. 서버 경로가 쓰는 범위만 흉내 낸다:
 *   collection().doc().get() / collection().get() / where(== · array-contains).get() / select() / count()
 *   collection().doc()(자동 id) · collection().add() / doc.set(·, { merge: true }) · doc.delete()
 *   db.getAll() / db.runTransaction(tx.get(문서·조건 조회) · tx.set(·, { merge }) · tx.update · tx.delete) / db.batch(set · update · delete · commit)
 *   FieldValue.serverTimestamp() · delete() · arrayRemove() / Timestamp — Date 값은 실제처럼 Timestamp 로 저장된다
 *
 * 실제 SDK 가 거절하는 것은 여기서도 거절한다 — 시험이 통과했는데 운영에서 실패하는 일을 줄이려는 것:
 *   · undefined 값 쓰기
 *   · 배열 안의 FieldValue(서버 시각 등)
 *   · 트랜잭션에서 쓰기 뒤의 읽기
 *   · 없는 문서 update, 인자 없는 getAll
 *   · 쓸 수 없는 문서 경로 — doc() 에 글자가 아닌 값·빈 값·'//'·문서를 가리키지 않는 경로('a/b' 처럼 조각 수가 맞지 않는 것)를 주면 바로 던지고,
 *     '.' · '..' · '__이름__' 꼴의 문서 id 는 읽기·쓰기 요청 때 거절한다(서버가 INVALID_ARGUMENT 로 거절하는 것)
 *
 * 인증 대역: 토큰 글자를 그대로 uid 로 본다('bad' 로 시작하면 거절). 'uid|이메일' 모양이면 이메일도 함께 돌려준다.
 *   getUser · getUserByEmail · deleteUser 는 seedAuthUser 로 넣어 둔 로그인 계정만 찾는다(없으면 실제처럼 auth/user-not-found).
 *   createUser · updateUser 는 로그인 계정을 만들고 고친다(비밀번호 값은 보관하지 않는다). authUserOf(uid) 로 확인한다.
 *   setAuthHook(fn) 으로 그 순간에 끼어들 일을 넣을 수 있다 — 확인과 쓰기 사이에 다른 요청이 자료를 바꾼 상황을 만든다.
 *   setTxRerun(true) 이면 트랜잭션 콜백을 반영 뒤에 한 번 더 실행한다 — 실제 SDK 는 반영은 됐는데 응답을 받지 못하면(시간 초과 등)
 *   콜백을 처음부터 다시 실행한다. 다시 실행돼도 결과가 같은지(두 번 쓰거나 되돌리지 않는지) 본다.
 */

const clock = { t: Date.UTC(2027, 0, 4, 0, 0, 0) };
const tick = () => { clock.t += 1000; return clock.t; };

export class Timestamp {
  constructor(ms) { this.ms = ms; }
  toDate() { return new Date(this.ms); }
  toMillis() { return this.ms; }
  static now() { return new Timestamp(tick()); }
  static fromDate(d) { return new Timestamp(d.getTime()); }
}

const SERVER_TS = Object.freeze({ __fieldValue: 'serverTimestamp' });
const DELETE = Object.freeze({ __fieldValue: 'delete' });
const isArrayRemove = v => !!v && typeof v === 'object' && v.__fieldValue === 'arrayRemove';
const isFieldValue = v => v === SERVER_TS || v === DELETE || isArrayRemove(v);
export const FieldValue = {
  serverTimestamp: () => SERVER_TS,
  delete: () => DELETE,
  arrayRemove: (...values) => Object.freeze({ __fieldValue: 'arrayRemove', values }),
};

/** 컬렉션 이름 → (문서 id → 값) */
export const store = new Map();
const col = name => {
  if (!store.has(name)) store.set(name, new Map());
  return store.get(name);
};

function clone(v) {
  if (v instanceof Timestamp || isFieldValue(v)) return v;
  if (v instanceof Date) return new Timestamp(v.getTime());   // 실제 Firestore 도 Date 를 Timestamp 로 저장한다
  if (Array.isArray(v)) return v.map(clone);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = clone(v[k]);
    return o;
  }
  return v;
}

function check(v, path, inArray) {
  if (v === undefined) throw new Error(`Firestore: undefined 값은 쓸 수 없습니다 (${path})`);
  if (isFieldValue(v)) {
    if (inArray) throw new Error(`Firestore: 배열 안에는 FieldValue 를 넣을 수 없습니다 (${path})`);
    return;
  }
  if (v === null || v instanceof Timestamp || v instanceof Date) return;
  if (Array.isArray(v)) {
    v.forEach((x, i) => {
      if (Array.isArray(x)) throw new Error(`Firestore: 배열 안의 배열은 쓸 수 없습니다 (${path}[${i}])`);
      check(x, `${path}[${i}]`, true);
    });
    return;
  }
  if (typeof v === 'object') for (const k of Object.keys(v)) check(v[k], `${path}.${k}`, inArray);
}

/** 서버 시각 표시를 실제 시각으로 바꾼다(맵 안까지) */
function settle(v) {
  if (v === SERVER_TS) return new Timestamp(tick());
  if (v instanceof Timestamp || v === DELETE || isArrayRemove(v)) return v;
  if (Array.isArray(v)) return v.map(settle);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = settle(v[k]);
    return o;
  }
  return v;
}

function applyWrite(kind, ref, data) {
  checkDocId(ref._c, ref.id);
  const c = col(ref._c);
  if (kind === 'delete') { c.delete(ref.id); return; }
  const next = settle(clone(data));
  if (kind === 'set') {
    for (const k of Object.keys(next)) {
      if (next[k] === DELETE) delete next[k];
      else if (isArrayRemove(next[k])) next[k] = [];
    }
    c.set(ref.id, next);
    return;
  }
  /** 칸 하나를 바꾼다 — 지우기 · 배열에서 빼기 · 그대로 넣기 */
  const put = (target, k, v) => {
    if (v === DELETE) delete target[k];
    else if (isArrayRemove(v)) target[k] = (Array.isArray(target[k]) ? target[k] : []).filter(x => !v.values.includes(x));
    else target[k] = v;
  };
  if (kind === 'merge') {   // set(·, { merge: true }) — 없으면 만들고, 있으면 준 칸만 바꾼다
    const merged = { ...(c.get(ref.id) ?? {}) };
    for (const k of Object.keys(next)) put(merged, k, next[k]);
    c.set(ref.id, merged);
    return;
  }
  const cur = c.get(ref.id);
  if (cur === undefined) throw new Error(`Firestore: NOT_FOUND — 없는 문서는 update 할 수 없습니다 (${ref.path})`);
  const merged = { ...cur };
  for (const k of Object.keys(next)) put(merged, k, next[k]);
  c.set(ref.id, merged);
}

const snapOf = (c, id) => {
  const d = col(c).get(id);
  return { id, exists: d !== undefined, ref: docRef(c, id), data: () => (d === undefined ? undefined : clone(d)) };
};

let autoId = 0;
const newId = () => `auto${String(++autoId).padStart(4, '0')}`;

/** doc() 을 부르는 순간 SDK 가 던지는 것: 글자가 아닌 값·빈 값·'//'·문서를 가리키지 않는 경로 */
function checkDocPath(c, id) {
  if (typeof id !== 'string' || id === '') throw new Error(`Firestore: 문서 경로는 비어 있지 않은 글자여야 합니다 (${c}/${String(id)})`);
  if (id.includes('//')) throw new Error(`Firestore: 문서 경로에 // 를 넣을 수 없습니다 (${c}/${id})`);
  if (id.split('/').length % 2 === 0) throw new Error(`Firestore: 문서를 가리키는 경로가 아닙니다 — 조각 수가 맞지 않습니다 (${c}/${id})`);
  return id;
}
/** 읽기·쓰기 요청 때 서버가 거절하는 문서 id: '.' · '..' · '__이름__' 꼴 */
function checkDocId(c, id) {
  if (String(id).split('/').some(seg => seg === '.' || seg === '..' || /^__.*__$/.test(seg))) {
    throw new Error(`Firestore: INVALID_ARGUMENT — 쓸 수 없는 문서 id 입니다 (${c}/${id})`);
  }
}

function docRef(c, id) {
  return {
    id, path: `${c}/${id}`, _c: c,
    get: async () => { checkDocId(c, id); return snapOf(c, id); },
    set: async (data, opts) => {
      check(data, `${c}/${id}`, false);
      applyWrite(opts?.merge ? 'merge' : 'set', { _c: c, id, path: `${c}/${id}` }, data);
    },
    update: async data => { check(data, `${c}/${id}`, false); applyWrite('update', { _c: c, id, path: `${c}/${id}` }, data); },
    delete: async () => { applyWrite('delete', { _c: c, id, path: `${c}/${id}` }); },
  };
}

function query(c, filters) {
  const run = () => [...col(c).entries()]
    .filter(([, d]) => filters.every(([field, op, value]) => {
      if (op === 'array-contains') return Array.isArray(d[field]) && d[field].includes(value);
      if (op !== '==') throw new Error(`시험용 Firestore 는 == · array-contains 조건만 지원합니다 (${op})`);
      return d[field] === value;
    }))
    .map(([id]) => snapOf(c, id));
  return {
    where: (field, op, value) => query(c, [...filters, [field, op, value]]),
    select: () => query(c, filters),
    get: async () => { const docs = run(); return { docs, size: docs.length, empty: docs.length === 0 }; },
    count: () => ({ get: async () => ({ data: () => ({ count: run().length }) }) }),
  };
}

export const db = {
  collection: c => ({
    ...query(c, []),
    // 인자 없이 부르면 자동 id. 인자를 줬는데 쓸 수 없는 값이면(undefined 포함) 실제 SDK 처럼 바로 던진다
    doc: (...args) => docRef(c, args.length === 0 ? newId() : checkDocPath(c, args[0])),
    add: async data => { const ref = docRef(c, newId()); await ref.set(data); return ref; },
  }),
  // 묶음 쓰기 — commit 때 한꺼번에 적용한다. 하나라도 적용할 수 없으면(없는 문서 update) 아무것도 쓰지 않는다
  batch: () => {
    const writes = [];
    return {
      set: (ref, data, opts) => { check(data, ref.path, false); writes.push([opts?.merge ? 'merge' : 'set', ref, data]); },
      update: (ref, data) => { check(data, ref.path, false); writes.push(['update', ref, data]); },
      delete: ref => { writes.push(['delete', ref]); },
      commit: async () => {
        for (const [kind, ref] of writes) {
          if (kind === 'update' && col(ref._c).get(ref.id) === undefined) {
            throw new Error(`Firestore: NOT_FOUND — 없는 문서는 update 할 수 없습니다 (${ref.path})`);
          }
        }
        for (const [kind, ref, data] of writes) applyWrite(kind, ref, data);
      },
    };
  },
  getAll: async (...refs) => {
    if (refs.length === 0) throw new Error('Firestore: getAll 에는 문서가 하나 이상 필요합니다');
    refs.forEach(r => checkDocId(r._c, r.id));
    return refs.map(r => snapOf(r._c, r.id));
  },
  runTransaction: async fn => {
    const first = await runTxOnce(fn);
    return txRerun ? runTxOnce(fn) : first;
  },
};
/** 트랜잭션 한 번 — 콜백을 실행하고 쓰기를 한꺼번에 적용한다 */
async function runTxOnce(fn) {
  const writes = [];
  const tx = {
    get: async ref => {
      if (writes.length > 0) throw new Error('Firestore: 트랜잭션에서는 모든 읽기를 쓰기보다 먼저 해야 합니다');
      if (ref._c === undefined && typeof ref.get === 'function') return ref.get();   // 조건 조회(query)
      checkDocId(ref._c, ref.id);
      return snapOf(ref._c, ref.id);
    },
    set: (ref, data, opts) => { check(data, ref.path, false); writes.push([opts?.merge ? 'merge' : 'set', ref, data]); },
    update: (ref, data) => { check(data, ref.path, false); writes.push(['update', ref, data]); },
    delete: ref => { writes.push(['delete', ref]); },
  };
  const out = await fn(tx);
  // 실제처럼 전부 적용되거나 하나도 적용되지 않는다 — 없는 문서 update 가 섞여 있으면 아무것도 쓰지 않는다
  for (const [kind, ref] of writes) {
    if (kind === 'update' && col(ref._c).get(ref.id) === undefined) {
      throw new Error(`Firestore: NOT_FOUND — 없는 문서는 update 할 수 없습니다 (${ref.path})`);
    }
  }
  for (const [kind, ref, data] of writes) applyWrite(kind, ref, data);
  return out;
}

// ── 시험에서 쓰는 도우미 ──
export function resetStore() { store.clear(); authUsers.clear(); autoId = 0; authHook = null; txRerun = false; }
/** 트랜잭션 콜백을 반영 뒤에 한 번 더 실행할지(응답을 받지 못해 다시 실행되는 상황). resetStore 가 끈다 */
let txRerun = false;
export function setTxRerun(on) { txRerun = !!on; }
/** 컬렉션의 문서 전부 — [{ id, ...값 }] */
export function readAll(collection) { return [...col(collection).entries()].map(([id, d]) => ({ id, ...clone(d) })); }
/** 로그인 계정이 있는 uid 로 표시(authModule.getUser 가 찾는다) */
export function seedAuthUser(uid, data = {}) { authUsers.set(uid, { uid, ...data }); }
export function seed(collection, id, data) { col(collection).set(id, clone(data)); }
export function read(collection, id) { const d = col(collection).get(id); return d === undefined ? undefined : clone(d); }
/** 문서 지우기(시험 준비용) */
export function unseed(collection, id) { col(collection).delete(id); }
/** 로그인 계정을 만들거나 고친 바로 뒤에 끼어들 일 — fn({ kind: 'create' | 'update', uid }). resetStore 가 지운다 */
let authHook = null;
export function setAuthHook(fn) { authHook = fn; }

// ── vi.mock 에 넘기는 모듈 대역 ──
export const appModule = { getApps: () => [{}], getApp: () => ({}), initializeApp: () => ({}), cert: x => x };
export const firestoreModule = { getFirestore: () => db, FieldValue, Timestamp };
const authUsers = new Map();
export const authModule = {
  getAuth: () => ({
    verifyIdToken: async token => {
      if (!token || token.startsWith('bad')) throw new Error('invalid token');
      // 'uid|이메일' 모양이면 이메일도 함께(초대 수락처럼 이메일을 확인하는 경로용)
      const [uid, email] = String(token).split('|');
      return email === undefined ? { uid } : { uid, email };
    },
    getUser: async uid => {
      const u = authUsers.get(uid);
      if (!u) throw Object.assign(new Error('no user record'), { code: 'auth/user-not-found' });
      return u;
    },
    getUserByEmail: async email => {
      const u = [...authUsers.values()].find(x => x.email === email);
      if (!u) throw Object.assign(new Error('no user record'), { code: 'auth/user-not-found' });
      return u;
    },
    deleteUser: async uid => {
      if (!authUsers.has(uid)) throw Object.assign(new Error('no user record'), { code: 'auth/user-not-found' });
      authUsers.delete(uid);
    },
    // 로그인 계정 만들기·고치기 — 비밀번호 값은 보관하지 않고 '설정했다'는 사실만 남긴다
    createUser: async ({ email }) => {
      if ([...authUsers.values()].some(x => x.email === email)) throw Object.assign(new Error('email exists'), { code: 'auth/email-already-exists' });
      const uid = `auth_${++autoId}`;
      authUsers.set(uid, { uid, email, metadata: {}, passwordSet: true });
      await authHook?.({ kind: 'create', uid });
      return { uid };
    },
    updateUser: async (uid, data = {}) => {
      const u = authUsers.get(uid);
      if (!u) throw Object.assign(new Error('no user record'), { code: 'auth/user-not-found' });
      const next = { ...u, ...(data.password !== undefined ? { passwordSet: true } : {}), ...(data.disabled !== undefined ? { disabled: data.disabled } : {}) };
      authUsers.set(uid, next);
      await authHook?.({ kind: 'update', uid });
      return next;
    },
    revokeRefreshTokens: async () => {},
  }),
};
/** 로그인 계정이 남아 있는가(시험 확인용) */
export function hasAuthUser(uid) { return authUsers.has(uid); }
/** 로그인 계정 기록(시험 확인용) — 없으면 undefined */
export function authUserOf(uid) { const u = authUsers.get(uid); return u ? { ...u } : undefined; }
