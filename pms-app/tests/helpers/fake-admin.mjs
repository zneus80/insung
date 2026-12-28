/**
 * 시험용 firebase-admin 대역 — 메모리 안의 작은 Firestore.
 *
 * 서버 경로(src/app/api/…)를 에뮬레이터 없이 시험하려고 둔다. 서버 경로가 쓰는 범위만 흉내 낸다:
 *   collection().doc().get() / collection().get() / where(==).get() / select() / count()
 *   db.getAll() / db.runTransaction(tx.get · tx.set · tx.update) / FieldValue.serverTimestamp() / Timestamp
 *
 * 실제 SDK 가 거절하는 것은 여기서도 거절한다 — 시험이 통과했는데 운영에서 실패하는 일을 줄이려는 것:
 *   · undefined 값 쓰기
 *   · 배열 안의 FieldValue(서버 시각 등)
 *   · 트랜잭션에서 쓰기 뒤의 읽기
 *   · 없는 문서 update, 인자 없는 getAll
 *
 * 인증 대역: 토큰 글자를 그대로 uid 로 본다('bad' 로 시작하면 거절).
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
const isFieldValue = v => v === SERVER_TS || v === DELETE;
export const FieldValue = { serverTimestamp: () => SERVER_TS, delete: () => DELETE };

/** 컬렉션 이름 → (문서 id → 값) */
export const store = new Map();
const col = name => {
  if (!store.has(name)) store.set(name, new Map());
  return store.get(name);
};

function clone(v) {
  if (v instanceof Timestamp || isFieldValue(v)) return v;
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
  if (v === null || v instanceof Timestamp) return;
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
  if (v instanceof Timestamp || v === DELETE) return v;
  if (Array.isArray(v)) return v.map(settle);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = settle(v[k]);
    return o;
  }
  return v;
}

function applyWrite(kind, ref, data) {
  const c = col(ref._c);
  const next = settle(clone(data));
  if (kind === 'set') {
    for (const k of Object.keys(next)) if (next[k] === DELETE) delete next[k];
    c.set(ref.id, next);
    return;
  }
  const cur = c.get(ref.id);
  if (cur === undefined) throw new Error(`Firestore: NOT_FOUND — 없는 문서는 update 할 수 없습니다 (${ref.path})`);
  const merged = { ...cur };
  for (const k of Object.keys(next)) {
    if (next[k] === DELETE) delete merged[k];
    else merged[k] = next[k];
  }
  c.set(ref.id, merged);
}

const snapOf = (c, id) => {
  const d = col(c).get(id);
  return { id, exists: d !== undefined, ref: docRef(c, id), data: () => (d === undefined ? undefined : clone(d)) };
};

function docRef(c, id) {
  return {
    id, path: `${c}/${id}`, _c: c,
    get: async () => snapOf(c, id),
    set: async data => { check(data, `${c}/${id}`, false); applyWrite('set', { _c: c, id, path: `${c}/${id}` }, data); },
    update: async data => { check(data, `${c}/${id}`, false); applyWrite('update', { _c: c, id, path: `${c}/${id}` }, data); },
  };
}

function query(c, filters) {
  const run = () => [...col(c).entries()]
    .filter(([, d]) => filters.every(([field, op, value]) => {
      if (op !== '==') throw new Error(`시험용 Firestore 는 == 조건만 지원합니다 (${op})`);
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
  collection: c => ({ ...query(c, []), doc: id => docRef(c, id) }),
  getAll: async (...refs) => {
    if (refs.length === 0) throw new Error('Firestore: getAll 에는 문서가 하나 이상 필요합니다');
    return refs.map(r => snapOf(r._c, r.id));
  },
  runTransaction: async fn => {
    const writes = [];
    const tx = {
      get: async ref => {
        if (writes.length > 0) throw new Error('Firestore: 트랜잭션에서는 모든 읽기를 쓰기보다 먼저 해야 합니다');
        return snapOf(ref._c, ref.id);
      },
      set: (ref, data) => { check(data, ref.path, false); writes.push(['set', ref, data]); },
      update: (ref, data) => { check(data, ref.path, false); writes.push(['update', ref, data]); },
    };
    const out = await fn(tx);
    for (const [kind, ref, data] of writes) applyWrite(kind, ref, data);
    return out;
  },
};

// ── 시험에서 쓰는 도우미 ──
export function resetStore() { store.clear(); }
export function seed(collection, id, data) { col(collection).set(id, clone(data)); }
export function read(collection, id) { const d = col(collection).get(id); return d === undefined ? undefined : clone(d); }

// ── vi.mock 에 넘기는 모듈 대역 ──
export const appModule = { getApps: () => [{}], getApp: () => ({}), initializeApp: () => ({}), cert: x => x };
export const firestoreModule = { getFirestore: () => db, FieldValue, Timestamp };
export const authModule = {
  getAuth: () => ({
    verifyIdToken: async token => {
      if (!token || token.startsWith('bad')) throw new Error('invalid token');
      return { uid: token };
    },
  }),
};
