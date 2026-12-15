// Firebase (Firestore + email sign-in). Loaded only on devices where the cloud is switched on.
import { initializeApp, type FirebaseOptions } from 'firebase/app';
import {
  browserLocalPersistence, createUserWithEmailAndPassword, indexedDBLocalPersistence, initializeAuth,
  onAuthStateChanged, sendPasswordResetEmail, signInWithEmailAndPassword, signOut, type Auth,
} from 'firebase/auth';
import {
  arrayUnion, collection, deleteDoc, doc, getDoc, getDocs, initializeFirestore, memoryLocalCache, onSnapshot,
  persistentLocalCache, query, where, writeBatch, type Firestore, type QueryConstraint,
} from 'firebase/firestore';
import type { Change, CloudBackend, CloudUser, Range, WriteOp } from './backend';

export function createFirebase(cfg: FirebaseOptions, keepOffline: boolean): CloudBackend {
  const app = initializeApp(cfg);
  const auth: Auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
  // the till keeps its own queue on disk; the owner's phone keeps a copy so the last data shows without signal
  const db: Firestore = initializeFirestore(app, { localCache: keepOffline ? persistentLocalCache() : memoryLocalCache(), ignoreUndefinedProperties: true });
  const me = (): CloudUser | null => (auth.currentUser ? { uid: auth.currentUser.uid, email: auth.currentUser.email || '' } : null);
  const root = () => { const u = auth.currentUser; if (!u) throw Object.assign(new Error('سجّل الدخول أولاً'), { code: 'unauthenticated' }); return `stores/${u.uid}`; };
  const ref = (path: string) => doc(db, `${root()}/${path}`);
  const ranged = (coll: string, r?: Range) => {
    const c: QueryConstraint[] = [];
    if (r?.gte !== undefined) c.push(where(r.field, '>=', r.gte));
    if (r?.lt !== undefined) c.push(where(r.field, '<', r.lt));
    return query(collection(db, `${root()}/${coll}`), ...c);
  };
  const ready = new Promise<CloudUser | null>((res) => { const off = onAuthStateChanged(auth, () => { off(); res(me()); }); });
  return {
    currentUser: me,
    ready: () => ready,
    async signIn(email, password) { await signInWithEmailAndPassword(auth, email.trim(), password); return me()!; },
    async signUp(email, password) { await createUserWithEmailAndPassword(auth, email.trim(), password); return me()!; },
    resetPassword: (email) => sendPasswordResetEmail(auth, email.trim()),
    signOut: () => signOut(auth),
    async commit(ops: WriteOp[]) {
      if (!ops.length) return;
      if (ops.length === 1 && ops[0].t === 'del') return deleteDoc(ref(ops[0].path));
      const b = writeBatch(db);
      for (const o of ops) {
        if (o.t === 'set') b.set(ref(o.path), o.data);
        else if (o.t === 'del') b.delete(ref(o.path));
        else b.set(ref(o.path), { ...o.fields, items: arrayUnion(...o.items) }, { merge: true });
      }
      await b.commit();
    },
    async list(coll, r) { const snap = await getDocs(ranged(coll, r)); return snap.docs.map((d) => ({ id: d.id, data: d.data() })); },
    async get(path) { const d = await getDoc(ref(path)); return d.exists() ? d.data() : undefined; },
    watch(coll, r, cb, onError) {
      return onSnapshot(ranged(coll, r), (snap) => {
        const ch: Change[] = snap.docChanges().map((c) => ({ id: c.doc.id, data: c.type === 'removed' ? null : c.doc.data() }));
        if (ch.length || snap.empty) cb(ch);
      }, onError);
    },
  };
}
