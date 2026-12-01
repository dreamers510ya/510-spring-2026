/* 照片資料庫：Firebase Firestore（來賓不需登入；投影畫面與控制台用控台帳號登入） */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, addDoc, setDoc, getDoc, getDocs, deleteDoc, serverTimestamp, query, where, orderBy, onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const cfg = window.PB_CONFIG;
const fb = cfg.firebase || {};
const configured = !!fb.projectId && !/^YOUR/.test(fb.projectId) && !/^YOUR/.test(fb.apiKey || "");
let db = null, col = null, auth = null;
if (configured) {
  try {
    const app = initializeApp(fb);
    // 投影畫面與控制台：開啟本機暫存。照片存在這台電腦，重新整理（30 分鐘內）只讀新增或變動的資料，省免費額度也恢復得快
    // 來賓手機只讀一份很小的題目文件，不需要暫存
    const isStaffPage = /(?:wall|console)\.html$/i.test(location.pathname);
    if (isStaffPage) {
      try { db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
      catch (e) { console.warn("本機暫存無法開啟，改用一般模式", e); db = getFirestore(app); }
    } else {
      db = getFirestore(app);
    }
    col = collection(db, "events", cfg.eventId, "photos");
    auth = getAuth(app);
  } catch (e) { console.error(e); }
}
const ok = !!col;
const controlRef = () => doc(db, "events", cfg.eventId, "control", "state");
const presenceRef = () => doc(db, "events", cfg.eventId, "control", "presence");
const publicRef = () => doc(db, "events", cfg.eventId, "control", "public");
const PUB_KEYS = ["questions", "activeQ", "cloudOpen", "blocked"];

window.PBStore = {
  ready: Promise.resolve(ok),
  notReadyMsg: "管理員尚未完成 Firebase 設定（config.js）",
  async upload(p) {
    if (!ok) throw new Error(this.notReadyMsg);
    const ref = await addDoc(col, { img: p.img, name: p.name || "", ts: serverTimestamp() });
    // 留存用原圖另存在 originals（大螢幕不讀這裡）。存不成功不影響來賓上傳（例如規則還沒開放）
    if (p.hi || p.framed) {
      try {
        await setDoc(doc(db, "events", cfg.eventId, "originals", ref.id), { hi: p.hi || "", framed: p.framed || "", name: p.name || "", ts: serverTimestamp() });
      } catch (e) { console.warn("高畫質原圖沒有存成功（請確認 Firestore 規則已開放 originals）", e); }
    }
  },
  // 控制台下載用：一次讀出全部照片（含留存用原圖）
  async exportPhotos(onProgress) {
    if (!ok) throw new Error(this.notReadyMsg);
    const snap = await getDocs(query(col, orderBy("ts", "asc")));
    const list = snap.docs.map(d => { const x = d.data(); return { id: d.id, img: x.img || "", name: x.name || "", ts: x.ts && x.ts.toMillis ? x.ts.toMillis() : 0, hi: "", framed: "" }; });
    let done = 0;
    try {
      const os = await getDocs(collection(db, "events", cfg.eventId, "originals"));
      const map = new Map(os.docs.map(d => [d.id, d.data()]));
      for (const p of list) { const o = map.get(p.id); if (o) { p.hi = o.hi || ""; p.framed = o.framed || ""; } if (onProgress) onProgress(++done, list.length); }
    } catch (e) { console.warn("讀不到高畫質原圖，只下載大螢幕小圖", e); }
    return list;
  },
  subscribe(onAdd, onRemove, onError) {
    if (!ok) { onError("尚未設定 Firebase：請依部署手冊填寫 config.js。"); return () => {}; }
    let first = true;
    return onSnapshot(query(col, orderBy("ts", "asc")), snap => {
      onError(null);
      snap.docChanges().forEach(ch => {
        if (ch.type === "added") {
          const d = ch.doc.data();
          onAdd({ id: ch.doc.id, img: d.img, name: d.name, ts: d.ts && d.ts.toMillis ? d.ts.toMillis() : Date.now() }, first);
        } else if (ch.type === "removed") onRemove(ch.doc.id);
      });
      first = false;
    }, err => onError("照片資料連線失敗：" + (err.code || err.message) + "（請確認 Firestore 規則已發布）"));
  },
  async submitAnswer(a) {
    if (!ok) throw new Error(this.notReadyMsg);
    await addDoc(collection(db, "events", cfg.eventId, "answers"), { q: String(a.q), w: String(a.w), ts: serverTimestamp() });
  },
  subscribeAnswers(onAdd, onRemove, onError) {
    if (!ok) return () => {};
    let first = true;
    return onSnapshot(query(collection(db, "events", cfg.eventId, "answers"), orderBy("ts", "asc")), snap => {
      snap.docChanges().forEach(ch => {
        const d = ch.doc.data();
        if (ch.type === "added") onAdd({ id: ch.doc.id, q: d.q, w: d.w, ts: d.ts && d.ts.toMillis ? d.ts.toMillis() : Date.now() }, first);
        else if (ch.type === "removed" && onRemove) onRemove(ch.doc.id);
      });
      first = false;
    }, err => onError && onError("文字雲連線失敗：" + (err.code || err.message)));
  },
  // 簡報：slides 只放頁碼與小縮圖（控制台快速載入）；slideImgs 放大圖（Firestore 單筆上限 1MB）
  slideMax: 950000,
  async addSlide(s) {
    if (!ok) throw new Error(this.notReadyMsg);
    const ref = doc(collection(db, "events", cfg.eventId, "slides"));
    await setDoc(doc(db, "events", cfg.eventId, "slideImgs", ref.id), { deck: String(s.deck), img: s.img });
    await setDoc(ref, { deck: String(s.deck), idx: Number(s.idx), thumb: s.thumb, ts: serverTimestamp() });
  },
  async deleteDeck(deck) {
    if (!ok) throw new Error(this.notReadyMsg);
    const snap = await getDocs(query(collection(db, "events", cfg.eventId, "slides"), where("deck", "==", String(deck))));
    for (const d of snap.docs) {
      await deleteDoc(doc(db, "events", cfg.eventId, "slideImgs", d.id)).catch(() => {});
      await deleteDoc(d.ref);
    }
  },
  subscribeSlides(onAdd, onRemove, onError) {
    if (!ok) return () => {};
    return onSnapshot(collection(db, "events", cfg.eventId, "slides"), snap => {
      snap.docChanges().forEach(ch => {
        const d = ch.doc.data();
        if (ch.type === "added") onAdd({ id: ch.doc.id, deck: d.deck, idx: d.idx, thumb: d.thumb || "" });
        else if (ch.type === "removed" && onRemove) onRemove(ch.doc.id);
      });
    }, err => onError && onError("簡報連線失敗：" + (err.code || err.message)));
  },
  async slideSrc(id) {
    if (!ok) return "";
    const s = await getDoc(doc(db, "events", cfg.eventId, "slideImgs", id));
    return s.exists() ? s.data().img : "";
  },
  async deletePhoto(id) {
    if (!ok) throw new Error(this.notReadyMsg);
    await deleteDoc(doc(col, id));
    await deleteDoc(doc(db, "events", cfg.eventId, "originals", id)).catch(() => {});
  },
  watchControl(cb) {
    if (!ok) { cb({}); return () => {}; }
    return onSnapshot(controlRef(), s => cb(s.exists() ? s.data() : {}), () => cb({}));
  },
  async setControl(patch) {
    if (!ok) throw new Error(this.notReadyMsg);
    await setDoc(controlRef(), patch, { merge: true });
    // 來賓手機只需要文字雲題目：另存一份小文件，換簡報頁、切畫面時不會讓上千支手機重新讀取（省免費額度）
    const pub = {};
    for (const k of PUB_KEYS) if (k in patch) pub[k] = patch[k];
    if (Object.keys(pub).length) await setDoc(publicRef(), pub, { merge: true });
  },
  watchPublic(cb) {
    if (!ok) { cb({}); return () => {}; }
    return onSnapshot(publicRef(), s => cb(s.exists() ? s.data() : {}), () => cb({}));
  },
  heartbeat(info) {
    if (!ok) return;
    setDoc(presenceRef(), { lastSeen: serverTimestamp(), scene: String(info.scene || ""), count: Number(info.count) || 0 }).catch(() => {});
  },
  watchPresence(cb) {
    if (!ok) { cb(null); return () => {}; }
    return onSnapshot(presenceRef(), s => {
      const d = s.exists() ? s.data() : null;
      cb(d ? { lastSeen: d.lastSeen && d.lastSeen.toMillis ? d.lastSeen.toMillis() : 0, scene: d.scene, count: d.count } : null);
    }, () => cb(null));
  },
  // 控制台登入：共用控台帳號＋密碼。真正的權限由 firestore.rules 把關，
  // 登入後先試寫一次控制設定，寫不進去就代表這個帳號不在規則名單內
  auth: {
    onChange(cb) {
      if (!auth) { cb({ ok: false, noSignIn: true, reason: "尚未設定 Firebase" }); return; }
      onAuthStateChanged(auth, async u => {
        if (!u) return cb({ ok: false, signedOut: true });
        try {
          await setDoc(controlRef(), { lastLogin: serverTimestamp() }, { merge: true });
          cb({ ok: true, name: String(u.email || "").split("@")[0] });
        } catch (e) {
          cb({ ok: false, name: u.email, reason: "這個帳號沒有控制台權限（請確認 firestore.rules 名單）" });
        }
      });
    },
    async signIn(email, password) {
      try {
        let id = String(email || "").trim().toLowerCase();
        if (id && !id.includes("@")) id += "@" + (cfg.consoleDomain || "510.org.tw");
        await signInWithEmailAndPassword(auth, id, String(password || ""));
      } catch (e) {
        const c = e && e.code || "";
        if (/invalid-credential|wrong-password|user-not-found|invalid-email/.test(c)) throw new Error("帳號或密碼不正確");
        if (/too-many-requests/.test(c)) throw new Error("嘗試太多次，請稍等幾分鐘再試");
        if (/network/.test(c)) throw new Error("網路連線失敗，請檢查網路");
        if (/operation-not-allowed/.test(c)) throw new Error("Firebase 尚未開啟「電子郵件／密碼」登入");
        throw new Error(c || "登入失敗");
      }
    },
    async signOut() { await signOut(auth); }
  }
};
window.dispatchEvent(new Event("pbstore"));
