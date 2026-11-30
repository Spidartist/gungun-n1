/* Gungun N1 — flashcards + mind maps. Data is decrypted client-side (see tools/build.py). */
(() => {
  'use strict';

  const ITER = 210000;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('ggn1.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('ggn1.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
    del(k) { try { localStorage.removeItem('ggn1.' + k); } catch { /* ignore */ } },
  };
  const decoder = document.createElement('textarea');
  const plain = (html) => { decoder.innerHTML = String(html || '').replace(/<rt>.*?<\/rt>/g, '').replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, ''); return decoder.value; };
  const isKanji = (c) => /[一-鿿㐀-䶿々]/.test(c) && c !== '々';
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const today = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000) / 86400000);
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 1800); }

  // ------------------------------------------------------------------ theme
  const themeBtn = $('#theme-btn');
  function applyTheme(t) { if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; }
  applyTheme(LS.get('theme', null));
  themeBtn.addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = cur === 'dark' ? 'light' : 'dark';
    applyTheme(next); LS.set('theme', next);
  });

  // ------------------------------------------------------------------ gate / decrypt
  let blobPromise = null;
  const fetchBlob = () => (blobPromise ||= fetch('data.bin', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); }));
  async function decrypt(pw) {
    const u8 = new Uint8Array(await fetchBlob());
    if (String.fromCharCode(...u8.slice(0, 4)) !== 'GGN1') throw new Error('bad file');
    const salt = u8.slice(4, 20), iv = u8.slice(20, 32), ct = u8.slice(32);
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    let gz;
    try { gz = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct); } catch { const e = new Error('wrong'); e.wrong = true; throw e; }
    const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text());
  }
  async function unlock(pw, remember) {
    const btn = $('#gate-btn'), err = $('#gate-err');
    btn.disabled = true; btn.textContent = 'Đang mở…'; err.textContent = '';
    try {
      const data = await decrypt(pw);
      if (remember) LS.set('pw', pw);
      boot(data);
      Sync.start(pw, data.seed);
    } catch (e) {
      LS.del('pw');
      err.textContent = e.wrong ? 'Sai mật khẩu.' : 'Không tải được dữ liệu (' + e.message + ').';
      btn.disabled = false; btn.textContent = 'Mở khoá';
      $('#gate').hidden = false;
    }
  }
  $('#gate-form').addEventListener('submit', (e) => { e.preventDefault(); unlock($('#gate-pw').value, $('#gate-remember').checked); });
  const saved = LS.get('pw', null);
  if (saved) { $('#gate').hidden = true; unlock(saved, true); }

  // ------------------------------------------------------------------ data
  let D, V, K, G, kanjiWords, kanjiInfo, kGroups, clustersOf, lessons;
  function index(data) {
    D = data;
    V = new Map(D.vocab.map((v) => [v.id, v]));
    G = new Map(D.grammar.map((g) => [g.id, g]));
    kanjiInfo = new Map();
    for (const k of D.kanji) if (!kanjiInfo.has(k.k)) kanjiInfo.set(k.k, k);
    K = new Map(D.kanji.map((k) => [k.id, k]));
    kanjiWords = new Map();
    for (const v of D.vocab) {
      for (const c of new Set(Array.from(v.w).filter(isKanji))) {
        if (!kanjiWords.has(c)) kanjiWords.set(c, []);
        kanjiWords.get(c).push(v.id);
      }
    }
    const gm = new Map();
    for (const k of D.kanji) { if (!gm.has(k.g)) gm.set(k.g, []); gm.get(k.g).push(k); }
    kGroups = [...gm.entries()].filter(([, ks]) => ks.length >= 2 && ks.length <= 12).map(([id, ks]) => ({ id, ks, c: ks[0].c, l: ks[0].l }));
    clustersOf = new Map();
    D.clusters.forEach((c, ci) => c.members.forEach((m) => {
      if (!clustersOf.has(m.id)) clustersOf.set(m.id, []);
      clustersOf.get(m.id).push({ c, ci, key: m.key });
    }));
    const ls = new Map();
    for (const v of D.vocab) ls.set(v.c * 10 + v.l, { c: v.c, l: v.l });
    for (const g of D.grammar) ls.set(g.c * 10 + g.l, { c: g.c, l: g.l });
    lessons = [...ls.values()].sort((a, b) => a.c - b.c || a.l - b.l);
  }
  const chapters = () => [...new Set(lessons.map((x) => x.c))];
  const gTitle = (g) => plain(g.title).replace(/^[～〜]\s*/, '〜');

  // ------------------------------------------------------------------ progress (localStorage cache + Firestore realtime sync)
  let SRS = LS.get('srs', {});
  let STAR = new Set(LS.get('star', []));
  let DAYLOG = LS.get('daylog', {});
  let onData = null; // re-renders the current screen when progress changes on another device
  const cacheAll = () => { LS.set('srs', SRS); LS.set('star', [...STAR]); LS.set('daylog', DAYLOG); };
  function setCard(cid, st) { SRS[cid] = st; LS.set('srs', SRS); Sync.queue('srs', cid, st); }
  function toggleStar(k) { const on = !STAR.has(k); if (on) STAR.add(k); else STAR.delete(k); LS.set('star', [...STAR]); Sync.queue('star', k, on); return on; }
  function bumpDay() { const t = String(today()); DAYLOG[t] = (DAYLOG[t] || 0) + 1; LS.set('daylog', DAYLOG); Sync.queue('day', t, 1); }
  function replaceAll(p) { SRS = p.srs || {}; STAR = new Set(p.star || []); DAYLOG = p.daylog || {}; cacheAll(); Sync.replace(); }

  // Cloud layout: sync/{key}/p/{shard}. key = PBKDF2(password) so only someone with the password can
  // find the documents (see firestore.rules). Shards split cards by type+chapter ("v5": {c: {cid: "due,ivl,ease,reps,lapses"}})
  // so each write and each realtime update moves a few KB; "meta" holds {star: {key: true}, day: {day: count}}.
  const Sync = (() => {
    const SDK = 'https://www.gstatic.com/firebasejs/12.0.0/';
    const CONFIG = {
      apiKey: 'AIzaSyD95VBqg9eNv3_CjkGxoHSr7d2xs74LMa8',
      authDomain: 'n1-gungun.firebaseapp.com',
      projectId: 'n1-gungun',
      storageBucket: 'n1-gungun.firebasestorage.app',
      messagingSenderId: '186811143936',
      appId: '1:186811143936:web:5993c4902846a9ea5005e5',
    };
    const enc = (s) => s.join(','), dec = (v) => String(v).split(',').map(Number);
    const shardOf = (cid) => { const m = /^([a-z]):[a-z]?(\d+)\./.exec(cid); return m ? m[1] + m[2] : 'x'; };
    const emptyBox = () => ({ srs: {}, star: {}, day: {}, replace: false });
    // local changes not yet handed to Firestore (kept in localStorage so nothing is lost while offline / before connecting)
    let box = Object.assign(emptyBox(), LS.get('outbox', {}));
    const saveBox = () => LS.set('outbox', box);
    const boxEmpty = () => !Object.keys(box.srs).length && !Object.keys(box.star).length && !Object.keys(box.day).length;
    let F = null, db = null, col = null, key = '', seed = null, ready = false, timer = 0, shards = new Set();
    let state = 'off', detail = '';
    const subs = new Set();
    function setState(s, d = '') { if (s === state && d === detail) return; state = s; detail = d; subs.forEach((f) => f()); }

    async function deriveKey(pw) {
      const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode('ggn1-sync-v1'), iterations: ITER, hash: 'SHA-256' }, base, 256);
      return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
    }

    async function start(pw, seedData) {
      seed = seedData || null;
      setState('connecting');
      try {
        key = await deriveKey(pw);
        const [A, FS] = await Promise.all([import(SDK + 'firebase-app.js'), import(SDK + 'firebase-firestore.js')]);
        F = FS;
        const app = A.getApps().length ? A.getApp() : A.initializeApp(CONFIG);
        try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); }
        catch { db = F.getFirestore(app); }
        col = F.collection(db, 'sync', key, 'p');
        F.onSnapshot(col, { includeMetadataChanges: true }, onSnap, (e) => setState('error', e && e.code === 'permission-denied'
          ? 'Firestore từ chối truy cập (chưa cài Security Rules?)' : String((e && e.message) || e)));
      } catch (e) { setState('error', 'không tải được Firebase: ' + ((e && e.message) || e)); }
    }

    function read(snap) {
      const c = { srs: {}, star: new Set(), day: {}, meta: false, shards: new Set() };
      snap.forEach((d) => {
        const x = d.data();
        if (d.id === 'meta') {
          c.meta = true;
          for (const [k, v] of Object.entries(x.star || {})) if (v) c.star.add(k);
          for (const [k, v] of Object.entries(x.day || {})) c.day[k] = +v || 0;
        } else {
          c.shards.add(d.id);
          for (const [k, v] of Object.entries(x.c || {})) c.srs[k] = dec(v);
        }
      });
      return c;
    }

    // effective state = cloud + changes still waiting in the outbox
    function apply(c) {
      shards = c.shards;
      const srs = Object.assign({}, c.srs, box.srs);
      const star = new Set(c.star);
      for (const [k, on] of Object.entries(box.star)) { if (on) star.add(k); else star.delete(k); }
      const day = Object.assign({}, c.day);
      for (const [d, n] of Object.entries(box.day)) day[d] = (day[d] || 0) + n;
      SRS = srs; STAR = star; DAYLOG = day; cacheAll();
    }

    function onSnap(snap) {
      const fromServer = !snap.metadata.fromCache;
      if (!ready) { if (fromServer) reconcile(read(snap)); return; } // wait for the server's view before merging
      const c = read(snap);
      if (!c.meta) return; // transient empty view
      apply(c);
      setState(snap.metadata.hasPendingWrites || timer ? 'saving' : fromServer ? 'synced' : 'offline');
      if (snap.docChanges().length && !snap.metadata.hasPendingWrites && onData) onData();
    }

    // first server snapshot of this session
    function reconcile(c) {
      ready = true;
      shards = c.shards;
      if (box.replace) { // import / reset made before we could connect: this device's state wins wholesale
        box = emptyBox(); saveBox();
        writeAll(); setState('saving');
        return;
      }
      if (!c.meta) { // empty cloud: start from the snapshot bundled in data.bin (the latest exported progress)
        const s = seed || {};
        c = { srs: Object.assign({}, s.srs || {}), star: new Set(s.star || []), day: Object.assign({}, s.daylog || {}), meta: true, shards: c.shards };
        writeAll(c);
      }
      if (LS.get('syncKey', '') !== key) {
        // this device has never synced with this cloud: keep what it learned that the cloud doesn't have
        let n = 0;
        for (const [k, v] of Object.entries(SRS)) if (!(k in c.srs) && !(k in box.srs)) { box.srs[k] = v; n++; }
        for (const k of STAR) if (!c.star.has(k) && !(k in box.star)) box.star[k] = true;
        for (const [d, v] of Object.entries(DAYLOG)) if (!(d in c.day) && !(d in box.day)) box.day[d] = v;
        saveBox();
        LS.set('syncKey', key);
        if (n) toast(`Đã gộp ${n} thẻ học trên máy này lên Firestore`);
      }
      apply(c);
      flush();
      setState(boxEmpty() ? 'synced' : 'saving');
      if (onData) onData();
    }

    // replace the whole cloud copy (used for the first upload and for import/reset)
    function writeAll(c = { srs: SRS, star: STAR, day: DAYLOG }) {
      const per = {};
      for (const [k, v] of Object.entries(c.srs)) (per[shardOf(k)] ||= {})[k] = enc(v);
      const b = F.writeBatch(db);
      for (const s of new Set([...shards, ...Object.keys(per)])) b.set(F.doc(col, s), { c: per[s] || {} });
      b.set(F.doc(col, 'meta'), { star: Object.fromEntries([...c.star].map((k) => [k, true])), day: Object.assign({}, c.day) });
      b.commit().catch((e) => setState('error', String((e && e.message) || e)));
    }

    function flush() {
      clearTimeout(timer); timer = 0;
      if (!ready || boxEmpty()) return;
      const b = box;
      box = emptyBox(); saveBox();
      const per = {};
      for (const [k, v] of Object.entries(b.srs)) (per[shardOf(k)] ||= {})[k] = enc(v);
      const w = F.writeBatch(db);
      for (const [s, m] of Object.entries(per)) w.set(F.doc(col, s), { c: m }, { merge: true });
      const meta = {};
      if (Object.keys(b.star).length) meta.star = Object.fromEntries(Object.entries(b.star).map(([k, on]) => [k, on ? true : F.deleteField()]));
      if (Object.keys(b.day).length) meta.day = Object.fromEntries(Object.entries(b.day).map(([d, n]) => [d, F.increment(n)]));
      if (Object.keys(meta).length) w.set(F.doc(col, 'meta'), meta, { merge: true });
      // with the persistent cache, commit() resolves once the server has the write; offline writes wait in IndexedDB
      w.commit().catch((e) => {
        // put the changes back so they are retried next time
        for (const [k, v] of Object.entries(b.srs)) if (!(k in box.srs)) box.srs[k] = v;
        for (const [k, v] of Object.entries(b.star)) if (!(k in box.star)) box.star[k] = v;
        for (const [d, n] of Object.entries(b.day)) box.day[d] = (box.day[d] || 0) + n;
        saveBox();
        setState('error', String((e && e.message) || e));
      });
    }

    function queue(kind, k, v) {
      if (kind === 'day') box.day[k] = (box.day[k] || 0) + v; else box[kind][k] = v;
      saveBox();
      if (ready && !timer) { timer = setTimeout(flush, 700); setState('saving'); }
    }

    function replace() {
      clearTimeout(timer); timer = 0;
      box = emptyBox();
      if (ready) { writeAll(); setState('saving'); } else box.replace = true;
      saveBox();
    }

    const flushNow = () => { if (timer) flush(); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushNow(); });
    window.addEventListener('pagehide', flushNow);

    const TEXT = {
      off: 'Chưa kết nối',
      connecting: 'Đang kết nối Firestore… (thay đổi vẫn được giữ trên máy)',
      synced: 'Đã đồng bộ realtime với Firestore',
      saving: 'Đang lưu lên Firestore…',
      offline: 'Mất mạng: thay đổi được giữ trên máy, có mạng sẽ tự đồng bộ',
    };
    return {
      start, queue, replace,
      get state() { return state; },
      text: () => state === 'error' ? `Lỗi đồng bộ: ${detail}. Tiến độ vẫn được lưu trên máy này.` : TEXT[state],
      onChange: (f) => { subs.add(f); return () => subs.delete(f); },
    };
  })();

  function schedule(st, q) {
    let [due, ivl, ease, reps, lapses] = st || [0, 0, 2.5, 0, 0];
    const t = today();
    if (q === 1) { reps = 0; lapses++; ease = Math.max(1.3, ease - 0.2); ivl = 0; due = t; }
    else if (q === 2) { ivl = reps === 0 ? 1 : Math.max(1, Math.round(ivl * 1.2)); ease = Math.max(1.3, ease - 0.15); reps++; due = t + ivl; }
    else if (q === 3) { ivl = reps === 0 ? 1 : reps === 1 ? 3 : Math.max(ivl + 1, Math.round(ivl * ease)); reps++; due = t + ivl; }
    else { ivl = reps === 0 ? 4 : Math.max(ivl + 2, Math.round(Math.max(ivl, 1) * ease * 1.3)); ease += 0.15; reps++; due = t + ivl; }
    return [due, ivl, +ease.toFixed(2), reps, lapses];
  }
  const ivlLabel = (st, q) => { if (q === 1) return 'lại ngay'; const d = schedule(st, q)[1]; return d < 30 ? d + ' ngày' : d < 365 ? Math.round(d / 30) + ' tháng' : (d / 365).toFixed(1) + ' năm'; };
  const status = (id) => { const s = SRS[id]; return !s ? 'new' : s[1] >= 7 ? 'known' : 'learn'; };

  // card ids: type:itemId:dir  (types v k g t)
  function cardsFor(type, inLesson, dir) {
    const out = [];
    if (type === 'v') D.vocab.forEach((v) => inLesson(v) && wcFilter(v) && out.push(`v:${v.id}:${dir}`));
    if (type === 'k') D.kanji.forEach((k) => inLesson(k) && out.push(`k:${k.id}:${dir}`));
    if (type === 'g') D.grammar.forEach((g) => inLesson(g) && out.push(`g:${g.id}:${dir}`));
    if (type === 't') D.grammar.forEach((g) => inLesson(g) && g.tr.forEach((t, i) => t.ja && t.vi && out.push(`t:${g.id}#${i}:vj`)));
    return out;
  }
  const itemOfCard = (cid) => cid.split(':')[1];
  let WC = 'all';
  const WC_OPTS = [['all', 'Tất cả'], ['verb', 'Động từ'], ['v1', 'Nhóm 1'], ['v2', 'Nhóm 2'], ['v3', 'Nhóm 3 (する)'], ['tu', 'Tự động từ'], ['tha', 'Tha động từ'], ['adv', 'Phó từ'], ['noun', 'Danh từ'], ['adj', 'Tính từ']];
  function wcMatch(v, wc) {
    switch (wc) {
      case 'verb': return isVerb(v) || /する/.test(v.pos);
      case 'v1': return v.vg === '1'; case 'v2': return v.vg === '2'; case 'v3': return v.vg === '3';
      case 'tu': return v.vt === 'tự' || v.vt === 'tự/tha';
      case 'tha': return v.vt === 'tha' || v.vt === 'tự/tha';
      case 'adv': return isAdv(v);
      case 'noun': return /\(N/.test(v.pos);
      case 'adj': return /A ?[いな]/.test(v.pos);
      default: return true;
    }
  }
  const wcFilter = (v) => wcMatch(v, WC);

  // ------------------------------------------------------------------ TTS
  let jaVoice = null;
  function pickVoice() { const vs = speechSynthesis.getVoices(); jaVoice = vs.find((v) => /ja[-_]JP/i.test(v.lang)) || vs.find((v) => /^ja/i.test(v.lang)) || null; }
  if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  function speak(html) {
    if (!('speechSynthesis' in window)) return toast('Trình duyệt không hỗ trợ đọc.');
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(plain(html));
    u.lang = 'ja-JP'; if (jaVoice) u.voice = jaVoice; u.rate = 0.95;
    speechSynthesis.speak(u);
  }
  const spk = (html) => `<button class="icon-btn spk" data-say="${esc(plain(html))}" title="Nghe" aria-label="Nghe">${ICON.sound}</button>`;
  const ICON = {
    sound: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>',
    plus: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>',
    minus: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14"/></svg>',
    fit: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  };
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-say]');
    if (b) { e.stopPropagation(); speak(b.dataset.say); }
  }, true);

  // ------------------------------------------------------------------ mic: hear your own voice
  // live: mic → headphones directly; echo: record while speaking, replay after a pause (energy VAD
  // with an adaptive noise floor). Everything stays inside the Web Audio graph on this device.
  (() => {
    const btn = $('#mic-btn'), panel = $('#mic-panel');
    const cfg = Object.assign({ mode: 'echo', sens: 6, hang: 0.8, vol: 1, ns: true, dev: '' }, LS.get('mic', {}));
    const save = () => LS.set('mic', cfg);
    const el = (id) => $('#mic-' + id);
    const DB_MIN = -65, DB_MAX = -5, ABS_MIN = -52, PRE = 0.4, TAIL = 0.3, MAX_REC = 30, CH = 1024;
    const WORKLET = `class T extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(${CH});this.n=0}
process(i){const c=i[0]&&i[0][0];if(c){for(let k=0;k<c.length;k++){this.b[this.n++]=c[k];if(this.n===${CH}){this.port.postMessage(this.b,[this.b.buffer]);this.b=new Float32Array(${CH});this.n=0}}}return true}}
registerProcessor('ggn1-tap',T);`;
    let ctx = null, stream = null, src = null, tap = null, out = null, player = null, liveOn = false;
    let state = 'off'; // off | starting | live | listen | rec | play
    let lvl = 0, peak = 0, floor = -60, thr = -50, calib = 0, cool = 0, raf = 0, err = '', lastStatus = '';
    let pre = [], clip = [], above = 0, since = 0, voiced = 0, recLen = 0, last = null, playLen = 0;
    const margin = () => 22 - cfg.sens * 1.8; // dB above the noise floor needed to count as speech
    const ttsBusy = () => 'speechSynthesis' in window && speechSynthesis.speaking;

    function resetVad() { pre = []; clip = []; above = 0; since = 0; voiced = 0; recLen = 0; calib = 0.6; }

    function onChunk(x) {
      if (!ctx) return;
      let s = 0;
      for (let i = 0; i < x.length; i++) s += x[i] * x[i];
      const db = 10 * Math.log10(s / x.length + 1e-12);
      lvl = Math.max(0, Math.min(1, (db - DB_MIN) / (DB_MAX - DB_MIN)));
      if (cfg.mode !== 'echo' || state === 'play' || state === 'off') return;
      const dt = x.length / ctx.sampleRate;
      if (cool > 0) { cool -= dt; return; }
      if (calib > 0) { // learn the room noise before listening
        floor += (db - floor) * (calib > 0.55 ? 1 : 0.25); calib -= dt;
        thr = Math.max(floor + margin(), ABS_MIN); return;
      }
      if (state === 'listen') {
        floor += (db - floor) * (db < floor ? 0.3 : 0.005); // falls fast, rises slowly
        thr = Math.max(floor + margin(), ABS_MIN);
        pre.push(x);
        let n = pre.reduce((a, c) => a + c.length, 0);
        while (pre.length > 1 && n - pre[0].length >= PRE * ctx.sampleRate) n -= pre.shift().length;
        if (db > thr && !ttsBusy()) {
          if (++above >= 3) { state = 'rec'; clip = pre; pre = []; recLen = n / ctx.sampleRate; voiced = above * dt; since = 0; }
        } else above = 0;
      } else if (state === 'rec') {
        clip.push(x); recLen += dt;
        if (db > thr - 4) { since = 0; voiced += dt; } else since += dt;
        if (since >= cfg.hang || recLen >= MAX_REC) finish();
      }
    }

    function finish() {
      const sr = ctx.sampleRate;
      state = 'listen'; above = 0;
      const parts = clip; clip = [];
      if (voiced < 0.2) return; // a click or a cough-length blip
      const total = parts.reduce((a, c) => a + c.length, 0);
      const n = Math.max(1, total - Math.max(0, Math.floor((since - TAIL) * sr)));
      const buf = ctx.createBuffer(1, n, sr), d = buf.getChannelData(0);
      let o = 0;
      for (const c of parts) { if (o >= n) break; d.set(o + c.length <= n ? c : c.subarray(0, n - o), o); o += c.length; }
      const f = Math.min(Math.floor(0.01 * sr), n >> 1);
      for (let i = 0; i < f; i++) { d[i] *= i / f; d[n - 1 - i] *= i / f; }
      last = buf;
      play(buf);
    }

    function play(buf) {
      if (!ctx) return;
      stopPlayer();
      const p = ctx.createBufferSource();
      p.buffer = buf; p.connect(out);
      p.onended = () => {
        if (player !== p) return;
        player = null;
        if (state === 'play') { state = cfg.mode === 'live' ? 'live' : 'listen'; cool = 0.25; resetVad(); calib = 0; }
        ui();
      };
      player = p; playLen = buf.duration; state = 'play';
      p.start(); ui();
    }
    function stopPlayer() { const p = player; player = null; if (p) { p.onended = null; try { p.stop(); } catch { /* not started */ } } }

    function route() {
      if (!src) return;
      const want = cfg.mode === 'live';
      if (want && !liveOn) src.connect(out);
      if (!want && liveOn) src.disconnect(out);
      liveOn = want;
    }

    const why = (e) => ({
      NotAllowedError: 'Chưa cho phép dùng micro. Bấm biểu tượng ổ khoá cạnh địa chỉ trang để cho phép.',
      NotFoundError: 'Không tìm thấy micro nào.',
      NotReadableError: 'Micro đang bị ứng dụng khác chiếm.',
      SecurityError: 'Trình duyệt chặn micro trên trang này.',
    }[e && e.name] || 'Không bật được micro' + (e && e.message ? ': ' + e.message : '.'));

    async function getStream() {
      const audio = { echoCancellation: false, noiseSuppression: cfg.ns, autoGainControl: false, channelCount: 1 };
      if (cfg.dev) audio.deviceId = { exact: cfg.dev };
      try { return await navigator.mediaDevices.getUserMedia({ audio }); } catch (e) {
        if (cfg.dev && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) { cfg.dev = ''; save(); delete audio.deviceId; return navigator.mediaDevices.getUserMedia({ audio }); }
        throw e;
      }
    }

    async function start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { err = 'Trình duyệt không hỗ trợ micro (cần HTTPS).'; return ui(); }
      err = ''; state = 'starting'; ui();
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        ctx = new AC({ latencyHint: 'interactive' });
        ctx.resume();
        stream = await getStream();
        if (!ctx) { stream.getTracks().forEach((t) => t.stop()); stream = null; return; } // stopped meanwhile
        await ctx.resume();
        src = ctx.createMediaStreamSource(stream);
        out = ctx.createGain(); out.gain.value = cfg.vol; out.connect(ctx.destination);
        const sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination); // keeps the tap pulled
        tap = null;
        if (ctx.audioWorklet && window.AudioWorkletNode) {
          try {
            const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
            try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
            tap = new AudioWorkletNode(ctx, 'ggn1-tap', { channelCount: 1, channelCountMode: 'explicit' });
            tap.port.onmessage = (e) => onChunk(e.data);
          } catch { tap = null; }
        }
        if (!tap) {
          tap = ctx.createScriptProcessor(CH, 1, 1);
          tap.onaudioprocess = (e) => onChunk(new Float32Array(e.inputBuffer.getChannelData(0)));
        }
        src.connect(tap); tap.connect(sink);
        liveOn = false; route();
        const tr = stream.getAudioTracks()[0];
        tr.addEventListener('ended', () => { stop(); err = 'Micro vừa bị ngắt.'; ui(); });
        state = cfg.mode === 'live' ? 'live' : 'listen'; resetVad();
        listDevices(tr.getSettings ? tr.getSettings().deviceId : '');
        cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
      } catch (e) { stop(); err = why(e); }
      ui();
    }

    function stop() {
      stopPlayer();
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (tap) { if (tap.port) tap.port.onmessage = null; tap.onaudioprocess = null; }
      if (ctx) ctx.close().catch(() => {});
      ctx = stream = src = tap = out = null; liveOn = false;
      state = 'off'; lvl = peak = 0; resetVad();
      cancelAnimationFrame(raf);
      btn.style.setProperty('--lvl', 0); el('fill').style.width = '0';
      ui();
    }

    async function listDevices(curId) {
      try {
        const ins = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');
        el('dev-row').hidden = ins.length < 2;
        el('dev').innerHTML = ins.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || 'Micro ' + (i + 1))}</option>`).join('');
        el('dev').value = cfg.dev || curId || 'default';
        if (el('dev').selectedIndex < 0) el('dev').selectedIndex = 0;
      } catch { el('dev-row').hidden = true; }
    }

    function statusText() {
      if (err) return err;
      switch (state) {
        case 'starting': return 'Đang mở micro…';
        case 'live': {
          const ms = ctx ? Math.round(((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000) : 0;
          return 'Đang truyền thẳng ra tai nghe' + (ms ? ` · trễ ~${ms} ms` : '');
        }
        case 'listen': return calib > 0 ? 'Đang đo tiếng ồn nền…' : 'Đang chờ nói… (nói xong ngừng một chút)';
        case 'rec': return `● Đang ghi ${recLen.toFixed(1)} s`;
        case 'play': return `▶ Đang phát lại ${playLen.toFixed(1)} s`;
        default: return 'Mic đang tắt';
      }
    }

    function ui() {
      panel.dataset.mode = cfg.mode;
      panel.dataset.state = state;
      btn.classList.toggle('on', state !== 'off');
      btn.dataset.state = state;
      $$('#mic-mode button').forEach((b) => { const on = b.dataset.mode === cfg.mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
      el('desc').textContent = cfg.mode === 'live'
        ? 'Giọng được đưa thẳng ra tai nghe ngay lúc nói, giống kiểm âm. Cần tai nghe có dây để không bị vọng.'
        : 'Nói một câu rồi ngừng. Khi nhận ra khoảng lặng, câu vừa nói được phát lại. Lúc đang phát lại thì không ghi.';
      el('toggle').textContent = state === 'off' ? 'Bật mic' : state === 'starting' ? 'Đang mở…' : 'Tắt mic';
      el('toggle').disabled = state === 'starting';
      paintStatus();
    }
    function paintStatus() {
      const st = statusText();
      if (st === lastStatus) return;
      lastStatus = st;
      el('status').textContent = st;
      el('status').classList.toggle('err', !!err);
      panel.dataset.state = state;
      btn.dataset.state = state;
      el('replay').disabled = !last || !ctx || state === 'rec';
    }

    function tick() {
      raf = requestAnimationFrame(tick);
      peak = Math.max(lvl, peak - 0.015);
      btn.style.setProperty('--lvl', peak.toFixed(3));
      if (btn.dataset.state !== state) btn.dataset.state = state;
      if (panel.hidden) return;
      el('fill').style.width = (peak * 100).toFixed(1) + '%';
      el('thr').style.left = (Math.max(0, Math.min(1, (thr - DB_MIN) / (DB_MAX - DB_MIN))) * 100).toFixed(1) + '%';
      paintStatus();
    }

    function show(on) { panel.hidden = !on; btn.setAttribute('aria-expanded', String(on)); }
    btn.addEventListener('click', () => show(panel.hidden));
    el('hide').addEventListener('click', () => show(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden && $('#drawer').hidden) show(false); });
    el('toggle').addEventListener('click', () => { if (state === 'off') start(); else stop(); });
    el('replay').addEventListener('click', () => { if (last && ctx) play(last); });
    el('mode').addEventListener('click', (e) => {
      const b = e.target.closest('[data-mode]');
      if (!b || b.dataset.mode === cfg.mode) return;
      cfg.mode = b.dataset.mode; save();
      if (ctx) {
        stopPlayer(); route(); resetVad();
        state = cfg.mode === 'live' ? 'live' : 'listen';
        if (cfg.mode === 'live') toast('Nhớ đeo tai nghe để không bị hú');
      }
      ui();
    });
    const bindRange = (id, key, fmt) => {
      const r = el(id), o = el(id + '-o');
      r.value = cfg[key]; o.textContent = fmt(cfg[key]);
      r.addEventListener('input', () => {
        cfg[key] = +r.value; o.textContent = fmt(cfg[key]); save();
        if (key === 'vol' && out) out.gain.setTargetAtTime(cfg.vol, ctx.currentTime, 0.02);
        if (key === 'sens') thr = Math.max(floor + margin(), ABS_MIN);
      });
    };
    bindRange('sens', 'sens', (v) => String(v));
    bindRange('hang', 'hang', (v) => v.toFixed(1) + ' s');
    bindRange('vol', 'vol', (v) => Math.round(v * 100) + '%');
    el('ns').checked = cfg.ns;
    el('more').open = LS.get('micMore', false);
    el('more').addEventListener('toggle', () => LS.set('micMore', el('more').open));
    const restart = () => { if (state !== 'off' && state !== 'starting') { stop(); start(); } };
    el('ns').addEventListener('change', () => { cfg.ns = el('ns').checked; save(); restart(); });
    el('dev').addEventListener('change', () => { cfg.dev = el('dev').value; save(); restart(); });
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', () => { if (ctx) listDevices(cfg.dev); });
    }
    ui();
  })();

  // ------------------------------------------------------------------ shared renderers
  const lessonRef = (x) => `<span class="ref">Chương ${x.c} · Bài ${x.l}</span>`;
  const VG = { 1: 'Nhóm 1', 2: 'Nhóm 2', 3: 'Nhóm 3' };
  const VT = { 'tự': 'Tự động từ', 'tha': 'Tha động từ', 'tự/tha': 'Tự & tha' };
  const isVerb = (v) => /\(V|\/V/.test(v.pos);
  const isAdv = (v) => /PT/.test(v.pos);
  function wordClassChips(v) {
    let h = '';
    if (v.vg) h += `<span class="wc wc-g" title="${isVerb(v) ? 'Nhóm động từ' : 'Danh từ + する (nhóm 3)'}">${isVerb(v) ? VG[v.vg] : 'する · nhóm 3'}</span>`;
    if (v.vt) h += `<span class="wc wc-t${v.vt === 'tha' ? ' tha' : v.vt === 'tự' ? ' tu' : ''}">${VT[v.vt]}</span>`;
    if (v.adv) {
      h += `<span class="wc wc-a" title="Cách dùng phó từ">${esc(v.adv.use)}</span>`;
      if (v.adv.suru) h += `<span class="wc wc-a">＋する</span>`;
    }
    return h;
  }
  function wordClassNotes(v) {
    const out = [];
    if (v.vnote) out.push(v.vnote);
    if (v.adv && v.adv.note) out.push(v.adv.note);
    const rule = v.adv && v.adv.rule && D.advRules && D.advRules[v.adv.rule];
    let h = out.length ? `<div class="wc-note">${out.join('<br>')}</div>` : '';
    if (rule) h += `<details class="wc-rule"><summary>Quy tắc chung ${esc(v.adv.rule)}</summary>${rule}</details>`;
    return h;
  }
  function vocabBody(v, opts = {}) {
    const ks = [...new Set(Array.from(v.w).filter(isKanji))];
    const rel = ks.map((c) => {
      const others = (kanjiWords.get(c) || []).filter((id) => id !== v.id).slice(0, 6);
      return `<div class="related"><span class="lbl">${esc(c)}${kanjiInfo.get(c) ? ' · ' + esc(kanjiInfo.get(c).hv) : ''}</span>` +
        `<button class="rel" data-kmap="${esc(c)}" title="Sơ đồ chữ ${esc(c)}">⌘ sơ đồ</button>` +
        others.map((id) => `<button class="rel" data-vocab="${id}">${esc(V.get(id).w)}</button>`).join('') + '</div>';
    }).join('');
    return `
      <div class="fc-head"><span class="w jp">${esc(v.w)}</span><span class="r jp">${esc(v.r)}</span>${spk(v.r || v.w)}</div>
      <div class="chips" style="gap:6px">${v.pos ? `<span class="pos">${esc(v.pos)}</span>` : ''}${v.hv ? `<span class="hv">${esc(v.hv)}</span>` : ''}${wordClassChips(v)}${opts.ref === false ? '' : lessonRef(v)}</div>
      ${wordClassNotes(v)}
      <ul class="means">${v.m.map((m) => `<li>${esc(m.t)}${m.n ? `<span class="n">${esc(m.n)}</span>` : ''}</li>`).join('')}</ul>
      <ul class="exs">${v.ex.map((e) => `<li><div class="ja">${e.ja} ${spk(e.ja)}</div><div class="vi">${esc(e.vi)}</div></li>`).join('')}</ul>
      ${v.notes.length ? `<div class="note">${v.notes.join('<br>')}</div>` : ''}
      ${ks.length ? `<div style="margin-top:8px">${rel}</div>` : ''}`;
  }
  function kanjiBody(k) {
    const grp = D.kanji.filter((x) => x.g === k.g && x.k !== k.k);
    const words = (kanjiWords.get(k.k) || []).slice(0, 14);
    const showGrp = grp.length && grp.length <= 11;
    return `
      <div class="fc-head"><span class="w" style="font:500 64px/1.1 var(--jp-serif)">${esc(k.k)}</span><span class="hv" style="font-size:15px">${esc(k.hv)}</span>${lessonRef(k)}</div>
      <ul class="means"><li>${esc(k.m || '—')}</li></ul>
      ${showGrp ? `<div class="section-title" style="margin-top:14px">Dễ nhầm với</div><div class="mates">${grp.map((x) =>
        `<button class="mate" data-kanji="${esc(x.k)}"><span class="p" style="font:500 26px var(--jp-serif)">${esc(x.k)}</span><span class="d"><b>${esc(x.hv)}</b> — ${esc(x.m)}</span></button>`).join('')}</div>` : ''}
      ${words.length ? `<div class="section-title" style="margin-top:14px">Từ vựng chứa chữ này <button class="rel" data-kmap="${esc(k.k)}">⌘ sơ đồ</button></div><div class="chips">${words.map((id) =>
        `<button class="rel" data-vocab="${id}">${esc(V.get(id).w)} <span class="muted small">${esc(V.get(id).m[0]?.t || '')}</span></button>`).join('')}</div>` : ''}`;
  }
  function structHTML(st) {
    const cols = st.cols.length ? `<div class="struct">${st.cols.map((c) => `<div class="col">${c.map((x) => `<div>${x}</div>`).join('')}</div>`).join('')}</div>` : '';
    const ex = st.extra.length ? `<div class="struct-extra">${st.extra.map((x) => `<div>${x}</div>`).join('')}</div>` : '';
    return cols + ex;
  }
  function grammarBody(g, opts = {}) {
    const cs = clustersOf.get(g.id) || [];
    const keys = cs.map(({ c, key }) => `<div class="key"><b class="kh">Phân biệt · ${esc(c.name)}:</b> ${esc(key)}</div>`).join('');
    const mates = [];
    cs.forEach(({ c }) => c.members.forEach((m) => { if (m.id !== g.id && !mates.find((x) => x.id === m.id)) mates.push({ id: m.id, key: m.key }); }));
    return `
      <p class="g-title">${g.title} ${spk(g.title)}</p>
      <div class="g-mean">${esc(g.meaning)}</div>
      <div class="chips" style="gap:6px;margin-bottom:10px">${lessonRef(g)}${cs.map(({ c, ci }) => `<button class="chip sm" data-cluster="${ci}">⌘ ${esc(c.name)}</button>`).join('')}</div>
      ${structHTML(g.struct)}
      ${keys}
      ${g.notes.length ? `<ul class="g-notes">${g.notes.map((n) => `<li>${n}</li>`).join('')}</ul>` : ''}
      ${g.supp && g.supp.length ? `<div class="supp"><div class="supp-h">Bổ sung <span>(ngoài giáo trình)</span></div><ul>${g.supp.map((n) => `<li>${n}</li>`).join('')}</ul></div>` : ''}
      ${g.fixnote ? `<div class="fixnote">✎ Đã sửa lỗi in: ${esc(g.fixnote)}</div>` : ''}
      ${g.ex.length ? `<div class="section-title">Ví dụ</div><ol class="g-ex">${g.ex.map((e) => `<li>${e} ${spk(e)}</li>`).join('')}</ol>` : ''}
      ${opts.tr !== false && g.tr.length ? `<div class="section-title">Luyện dịch <span class="muted small" style="text-transform:none;letter-spacing:0">(chạm để hiện đáp án)</span></div><ul class="tr-list">${g.tr.map((t) => `<li><div class="vi">${esc(t.vi)}</div><div class="ja hide" data-reveal>${t.ja || '—'}</div></li>`).join('')}</ul>` : ''}
      ${opts.mates !== false && mates.length ? `<div class="section-title">Mẫu gần nghĩa</div><div class="mates">${mates.slice(0, 12).map((m) => {
        const x = G.get(m.id); return `<button class="mate" data-grammar="${x.id}"><span class="p">${esc(gTitle(x))}</span><span class="d">${esc(x.meaning)}</span></button>`; }).join('')}</div>` : ''}`;
  }

  // drawer
  const drawer = $('#drawer');
  function openDrawer(html) { $('#drawer-body').innerHTML = html; drawer.hidden = false; $('.drawer-panel').scrollTop = 0; }
  function closeDrawer() { drawer.hidden = true; }
  drawer.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeDrawer(); });
  const openVocab = (id) => { const v = V.get(id); if (v) openDrawer(vocabBody(v) + starBtn('v:' + id)); };
  const openKanji = (ch) => { const k = kanjiInfo.get(ch); if (k) openDrawer(kanjiBody(k) + starBtn('k:' + k.id)); else openKanjiMapDirect(ch); };
  const openGrammar = (id) => { const g = G.get(id); if (g) openDrawer(grammarBody(g) + starBtn('g:' + id)); };
  const starBtn = (key) => `<div style="margin-top:18px"><button class="btn sm" data-star="${key}">${STAR.has(key) ? '★ Bỏ đánh dấu' : '☆ Đánh dấu để ôn riêng'}</button></div>`;
  function openKanjiMapDirect(ch) { closeDrawer(); location.hash = '#/map/vocab/' + encodeURIComponent(ch); }

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-vocab],[data-kanji],[data-grammar],[data-kmap],[data-cluster],[data-star],[data-reveal]');
    if (!t) return;
    if (t.closest('.fc') && !t.closest('.fc.flipped')) return; // let the card flip
    e.stopPropagation();
    if (t.dataset.reveal !== undefined) { t.classList.toggle('hide'); return; }
    if (t.dataset.vocab) openVocab(t.dataset.vocab);
    else if (t.dataset.kanji) openKanji(t.dataset.kanji);
    else if (t.dataset.grammar) openGrammar(t.dataset.grammar);
    else if (t.dataset.kmap) { closeDrawer(); location.hash = '#/map/vocab/' + encodeURIComponent(t.dataset.kmap); }
    else if (t.dataset.cluster) { closeDrawer(); location.hash = '#/map/grammar/' + D.clusters[+t.dataset.cluster].id; }
    else if (t.dataset.star) {
      const k = t.dataset.star;
      toggleStar(k);
      if (t.classList.contains('star')) { t.classList.toggle('on', STAR.has(k)); t.textContent = STAR.has(k) ? '★' : '☆'; }
      else t.textContent = STAR.has(k) ? '★ Bỏ đánh dấu' : '☆ Đánh dấu để ôn riêng';
      toast(STAR.has(k) ? 'Đã đánh dấu' : 'Đã bỏ đánh dấu');
    }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !drawer.hidden) closeDrawer(); });

  // ------------------------------------------------------------------ router
  const view = $('#view');
  let cleanup = null;
  function route() {
    if (!D) return;
    if (cleanup) { cleanup(); cleanup = null; }
    onData = null;
    closeDrawer();
    const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    const tab = parts[0] || 'home';
    $$('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
    view.className = 'view';
    window.scrollTo(0, 0);
    if (tab === 'cards') renderCards();
    else if (tab === 'map') renderMap(parts[1] || 'grammar', parts[2]);
    else if (tab === 'browse') renderBrowse(parts[1] || 'vocab');
    else renderHome();
  }
  window.addEventListener('hashchange', route);

  function boot(data) {
    index(data);
    $('#gate').hidden = true;
    $('#app').hidden = false;
    route();
  }

  // ------------------------------------------------------------------ home
  Sync.onChange(() => { const el = $('#sync-st'); if (el) { el.textContent = Sync.text(); el.dataset.state = Sync.state; } });
  function progressOf(cards) {
    WC = 'all';
    let known = 0, learn = 0;
    for (const c of cards) { const s = status(c); if (s === 'known') known++; else if (s === 'learn') learn++; }
    return { known, learn, total: cards.length };
  }
  function allCardsDefault(filter = () => true) {
    return [...cardsFor('v', filter, 'jv'), ...cardsFor('k', filter, 'jv'), ...cardsFor('g', filter, 'jv'), ...cardsFor('t', filter, 'vj')];
  }
  function renderHome() {
    const t = today();
    const dueIds = Object.entries(SRS).filter(([, s]) => s[0] <= t).length;
    const pV = progressOf(cardsFor('v', () => true, 'jv'));
    const pK = progressOf(cardsFor('k', () => true, 'jv'));
    const pG = progressOf(cardsFor('g', () => true, 'jv'));
    const pT = progressOf(cardsFor('t', () => true, 'vj'));
    const pct = (p) => p.total ? Math.round((p.known / p.total) * 100) : 0;
    const bar = (p) => `<div class="bar"><i class="b-known" style="width:${(p.known / p.total) * 100}%"></i><i class="b-learn" style="width:${(p.learn / p.total) * 100}%"></i></div>`;
    const stat = (label, p, href) => `<a class="card stat" href="${href}" style="text-decoration:none;color:inherit"><span class="k">${label}</span><span class="v">${p.known + p.learn}<small> / ${p.total} đã học</small></span>${bar(p)}</a>`;
    const chapRows = chapters().map((c) => {
      const p = progressOf(allCardsDefault((x) => x.c === c));
      return `<div class="chap-row"><b>Chương ${c}</b>${bar(p)}<span class="pct muted small">${p.known} thuộc · ${p.learn} đang học</span></div>`;
    }).join('');
    const reviewedToday = DAYLOG[t] || 0;
    view.innerHTML = `
      <div class="hero">
        <div class="card hero-main">
          <h2>おかえり! Ôn tập hôm nay</h2>
          <p>${dueIds ? `Có <b>${dueIds}</b> thẻ đến hạn ôn.` : 'Không có thẻ nào đến hạn — học thêm thẻ mới nhé.'} Hôm nay đã ôn ${reviewedToday} thẻ.</p>
          <div class="chips">
            <a class="btn" href="#/cards" data-quick="due">${dueIds ? 'Ôn thẻ đến hạn' : 'Bắt đầu học'}</a>
            <a class="btn ghost" href="#/map">Mở sơ đồ tư duy</a>
          </div>
        </div>
        <div class="card pad">
          <div class="muted small" style="font-weight:700">DỮ LIỆU</div>
          <div style="margin-top:6px;font-size:14.5px;line-height:1.9">
            <b>${D.vocab.length}</b> từ vựng · <b>${D.kanji.length}</b> kanji (${kGroups.length} nhóm dễ nhầm)<br>
            <b>${D.grammar.length}</b> mẫu ngữ pháp · <b>${D.clusters.length}</b> cụm gần nghĩa<br>
            <b>${D.grammar.reduce((a, g) => a + g.tr.filter((x) => x.ja).length, 0)}</b> câu luyện dịch có đáp án
          </div>
          <div class="muted small" style="margin-top:8px">Chương 1–9 · ${lessons.length} bài · cập nhật ${esc(D.built)}</div>
          <div class="muted small" style="margin-top:4px">Nhóm & tự/tha động từ, cách dùng phó từ: tham khảo <a href="https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project" target="_blank" rel="noopener">JMdict</a> (EDRDG, CC BY-SA 4.0).</div>
        </div>
      </div>
      <div class="grid k4">
        ${stat('Từ vựng', pV, '#/browse/vocab')}${stat('Kanji', pK, '#/browse/kanji')}${stat('Ngữ pháp', pG, '#/browse/grammar')}${stat('Câu luyện dịch', pT, '#/cards')}
      </div>
      <div class="section-title">Tiến độ theo chương</div>
      <div class="card pad">
        <div class="legend" style="margin-bottom:6px"><span><i style="background:var(--good)"></i>Đã thuộc (khoảng ôn ≥ 7 ngày)</span><span><i style="background:var(--warn)"></i>Đang học</span><span><i style="background:var(--bg-2)"></i>Chưa học</span></div>
        ${chapRows}
      </div>
      <div class="section-title">Phím tắt flashcard</div>
      <div class="card pad small" style="line-height:2">
        <kbd>Space</kbd> lật thẻ · <kbd>1</kbd> Quên · <kbd>2</kbd> Khó · <kbd>3</kbd> Nhớ · <kbd>4</kbd> Dễ · <kbd>S</kbd> nghe phát âm · <kbd>Esc</kbd> đóng bảng chi tiết
      </div>
      <div class="section-title">Tiến độ của bạn</div>
      <div class="card pad">
        <p class="sync-st" id="sync-st" data-state="${Sync.state}">${esc(Sync.text())}</p>
        <p class="muted small" style="margin:0 0 10px">Tiến độ tự đồng bộ giữa các thiết bị mở bằng cùng mật khẩu: học trên máy này thì máy kia cập nhật ngay. Vẫn có thể xuất file để sao lưu.</p>
        <div class="chips">
          <button class="btn sm" id="exp">Xuất tiến độ</button>
          <label class="btn sm">Nhập tiến độ<input type="file" id="imp" accept="application/json" hidden></label>
          <button class="btn sm" id="reset">Xoá tiến độ</button>
          <button class="btn sm" id="logout">Quên mật khẩu trên máy này</button>
        </div>
      </div>`;
    $('[data-quick]', view).addEventListener('click', () => LS.set('cardsQuick', 'due'));
    onData = renderHome;
    $('#exp').onclick = () => {
      const blob = new Blob([JSON.stringify({ srs: SRS, star: [...STAR], daylog: DAYLOG })], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `gungun-n1-tien-do-${new Date().toISOString().slice(0, 10)}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };
    $('#imp').onchange = async (e) => {
      try {
        const j = JSON.parse(await e.target.files[0].text());
        if (!j.srs) throw new Error();
        if (!confirm('Thay toàn bộ tiến độ (cả trên Firestore) bằng nội dung file này?')) return;
        replaceAll({ srs: j.srs, star: j.star || [], daylog: j.daylog || DAYLOG });
        toast('Đã nhập tiến độ'); renderHome();
      } catch { toast('File không hợp lệ'); }
    };
    $('#reset').onclick = () => { if (confirm('Xoá toàn bộ tiến độ học (trên mọi thiết bị đang đồng bộ)?')) { replaceAll({ srs: {}, star: [...STAR], daylog: DAYLOG }); toast('Đã xoá'); renderHome(); } };
    $('#logout').onclick = () => { LS.del('pw'); toast('Lần sau sẽ hỏi lại mật khẩu'); };
  }

  // ------------------------------------------------------------------ flashcards
  const DECKS = [
    { id: 'v', name: 'Từ vựng', dirs: [['jv', 'Nhật → Việt'], ['vj', 'Việt → Nhật']] },
    { id: 'k', name: 'Kanji', dirs: [['jv', 'Chữ → Âm/Nghĩa'], ['vj', 'Âm/Nghĩa → Chữ']] },
    { id: 'g', name: 'Ngữ pháp', dirs: [['jv', 'Mẫu → Nghĩa'], ['vj', 'Nghĩa → Mẫu']] },
    { id: 't', name: 'Luyện dịch', dirs: [['vj', 'Việt → Nhật']] },
  ];
  function renderCards() {
    const st = LS.get('cardsCfg', { deck: 'v', dir: 'jv', sel: ['1.1'], mode: 'srs', newLimit: 20 });
    const quick = LS.get('cardsQuick', null);
    LS.del('cardsQuick');
    const draw = () => {
      onData = draw;
      const deck = DECKS.find((d) => d.id === st.deck);
      WC = st.deck === 'v' ? (st.wc || 'all') : 'all';
      if (!deck.dirs.find((d) => d[0] === st.dir)) st.dir = deck.dirs[0][0];
      const sel = new Set(st.sel);
      const inLesson = (x) => sel.has(x.c + '.' + x.l);
      const cards = st.mode === 'star' ? starredCards(st.deck, st.dir) : cardsFor(st.deck, inLesson, st.dir);
      const t = today();
      const due = cards.filter((c) => SRS[c] && SRS[c][0] <= t).length;
      const fresh = cards.filter((c) => !SRS[c]).length;
      view.innerHTML = `
        <h2 class="page">Flashcard</h2>
        <p class="page-sub">Lặp lại ngắt quãng: thẻ nhớ tốt sẽ giãn lịch ôn, thẻ quên sẽ quay lại sớm.</p>
        <div class="card pad setup">
          <div class="setup-row"><span class="lbl">Bộ thẻ</span><div class="seg" id="deck">${DECKS.map((d) => `<button data-v="${d.id}" class="${d.id === st.deck ? 'on' : ''}">${d.name}</button>`).join('')}</div></div>
          <div class="setup-row"><span class="lbl">Chiều</span><div class="seg" id="dir">${deck.dirs.map(([v, n]) => `<button data-v="${v}" class="${v === st.dir ? 'on' : ''}">${n}</button>`).join('')}</div></div>
          ${st.deck === 'v' ? `<div class="setup-row"><span class="lbl">Loại từ</span><div class="chips" id="wc">${WC_OPTS.map(([v, n]) => `<button class="chip sm ${v === (st.wc || 'all') ? 'on' : ''}" data-v="${v}">${n}</button>`).join('')}</div></div>` : ''}
          <div class="setup-row"><span class="lbl">Chế độ</span><div class="seg" id="mode">
            ${[['srs', 'Đến hạn + thẻ mới'], ['all', 'Ngẫu nhiên tất cả'], ['hard', 'Thẻ hay quên'], ['star', 'Đã đánh dấu ★']].map(([v, n]) => `<button data-v="${v}" class="${v === st.mode ? 'on' : ''}">${n}</button>`).join('')}
          </div></div>
          <div class="setup-row" ${st.mode === 'star' ? 'hidden' : ''}><span class="lbl">Phạm vi <button class="btn sm ghost" id="selall">Chọn tất cả</button> <button class="btn sm ghost" id="selnone">Bỏ chọn</button></span>
            <div class="lesson-grid">${chapters().map((c) => `<div class="lesson-box"><div class="ch" data-ch="${c}">Chương ${c}<span class="muted small">${lessons.filter((x) => x.c === c).every((x) => sel.has(c + '.' + x.l)) ? '✓' : ''}</span></div><div class="ls">${lessons.filter((x) => x.c === c).map((x) => `<span class="chip sm ${sel.has(c + '.' + x.l) ? 'on' : ''}" data-ls="${c}.${x.l}">Bài ${x.l}</span>`).join('')}</div></div>`).join('')}</div>
          </div>
          <div class="setup-row" ${st.mode === 'srs' ? '' : 'hidden'}><span class="lbl">Số thẻ mới mỗi lượt</span><div class="seg" id="nl">${[10, 20, 40, 9999].map((n) => `<button data-v="${n}" class="${n === st.newLimit ? 'on' : ''}">${n === 9999 ? 'Tất cả' : n}</button>`).join('')}</div></div>
          <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
            <button class="btn primary" id="go">Bắt đầu</button>
            <span class="muted small">${cards.length} thẻ trong phạm vi · <b style="color:var(--good)">${due}</b> đến hạn · <b style="color:var(--indigo)">${fresh}</b> chưa học</span>
          </div>
        </div>`;
      const bindSeg = (id, key, num) => $$(`#${id} button`, view).forEach((b) => b.onclick = () => { st[key] = num ? +b.dataset.v : b.dataset.v; LS.set('cardsCfg', st); draw(); });
      $$('#wc button', view).forEach((b) => b.onclick = () => { st.wc = b.dataset.v; LS.set('cardsCfg', st); draw(); });
      bindSeg('deck', 'deck'); bindSeg('dir', 'dir'); bindSeg('mode', 'mode'); bindSeg('nl', 'newLimit', true);
      $$('[data-ls]', view).forEach((ch) => ch.onclick = () => { const k = ch.dataset.ls; sel.has(k) ? sel.delete(k) : sel.add(k); st.sel = [...sel]; LS.set('cardsCfg', st); draw(); });
      $$('[data-ch]', view).forEach((h) => h.onclick = () => {
        const c = +h.dataset.ch; const ks = lessons.filter((x) => x.c === c).map((x) => c + '.' + x.l);
        const all = ks.every((k) => sel.has(k)); ks.forEach((k) => all ? sel.delete(k) : sel.add(k)); st.sel = [...sel]; LS.set('cardsCfg', st); draw();
      });
      const sa = $('#selall', view); if (sa) sa.onclick = () => { st.sel = lessons.map((x) => x.c + '.' + x.l); LS.set('cardsCfg', st); draw(); };
      const sn = $('#selnone', view); if (sn) sn.onclick = () => { st.sel = []; LS.set('cardsCfg', st); draw(); };
      $('#go', view).onclick = () => {
        let q;
        if (st.mode === 'srs') {
          const d = cards.filter((c) => SRS[c] && SRS[c][0] <= t).sort((a, b) => SRS[a][0] - SRS[b][0]);
          const n = cards.filter((c) => !SRS[c]).slice(0, st.newLimit);
          q = []; let i = 0, j = 0;
          while (i < d.length || j < n.length) { if (i < d.length) q.push(d[i++]); if (i < d.length) q.push(d[i++]); if (j < n.length) q.push(n[j++]); }
        } else if (st.mode === 'hard') q = shuffle(cards.filter((c) => SRS[c] && (SRS[c][4] > 0 || SRS[c][2] < 2.3)));
        else q = shuffle(cards.slice());
        if (!q.length) return toast(st.mode === 'srs' ? 'Không có thẻ đến hạn hay thẻ mới trong phạm vi này' : 'Không có thẻ nào');
        startSession(q, () => draw());
      };
    };
    draw();
    if (quick === 'due') {
      const t = today();
      const q = Object.keys(SRS).filter((c) => SRS[c][0] <= t && validCard(c)).sort((a, b) => SRS[a][0] - SRS[b][0]);
      if (q.length) startSession(q, () => draw());
    }
  }
  function validCard(cid) {
    const [type, id] = cid.split(':');
    if (type === 'v') return V.has(id);
    if (type === 'k') return K.has(id);
    if (type === 'g') return G.has(id);
    if (type === 't') { const [gid, i] = id.split('#'); return G.has(gid) && !!G.get(gid).tr[+i]; }
    return false;
  }
  function starredCards(deck, dir) {
    const out = [];
    for (const s of STAR) {
      const [type, id] = s.split(':');
      if (type !== deck && !(deck === 't' && type === 'g')) continue;
      if (deck === 't') { const g = G.get(id); if (g) g.tr.forEach((t, i) => t.ja && out.push(`t:${id}#${i}:vj`)); }
      else out.push(`${type}:${id}:${dir}`);
    }
    return out.filter(validCard);
  }

  function cardFaces(cid) {
    const [type, id, dir] = cid.split(':');
    if (type === 'v') {
      const v = V.get(id);
      const front = dir === 'jv'
        ? `<div class="fc-word">${esc(v.w)}</div><div class="fc-hint">${v.pos ? `<span class="pos">${esc(v.pos)}</span>` : ''}</div>`
        : `<div class="fc-meaning-front">${v.m.map((m) => esc(m.t)).join('<br>')}</div><div class="fc-hint">${v.hv ? `<span class="hv">${esc(v.hv)}</span> ` : ''}${v.pos ? `<span class="pos">${esc(v.pos)}</span>` : ''}</div>`;
      return { tag: 'TỪ VỰNG', front, back: vocabBody(v), say: v.r || v.w, ref: v };
    }
    if (type === 'k') {
      const k = K.get(id);
      const front = dir === 'jv'
        ? `<div class="fc-kanji">${esc(k.k)}</div>`
        : `<div class="fc-meaning-front"><span class="hv" style="font-size:20px">${esc(k.hv)}</span><br>${esc(k.m)}</div>`;
      return { tag: 'KANJI', front, back: kanjiBody(k), say: null, ref: k };
    }
    if (type === 'g') {
      const g = G.get(id);
      const front = dir === 'jv'
        ? `<div class="fc-pattern">${g.title}</div>`
        : `<div class="fc-meaning-front">${esc(g.meaning)}</div><div class="fc-hint">Mẫu ngữ pháp nào?</div>`;
      return { tag: 'NGỮ PHÁP', front, back: grammarBody(g, { tr: false }), say: g.title, ref: g };
    }
    const [gid, i] = id.split('#');
    const g = G.get(gid), t = g.tr[+i];
    const front = `<div class="fc-sentence">${esc(t.vi)}</div>
      <details class="fc-hint" onclick="event.stopPropagation()"><summary>Gợi ý mẫu ngữ pháp</summary><div class="jp" style="font-size:18px;color:var(--indigo);font-weight:700">${g.title}</div></details>
      <textarea class="jp" placeholder="Tự dịch sang tiếng Nhật rồi lật thẻ để so sánh…" onclick="event.stopPropagation()" style="margin-top:14px;max-width:560px"></textarea>`;
    const back = `<div class="vi" style="font-weight:600;color:var(--ink-2)">${esc(t.vi)}</div>
      <div class="jp" style="font-size:22px;line-height:2;margin:10px 0">${t.ja} ${spk(t.ja)}</div>
      <div class="yours"></div>
      <div class="key" style="background:var(--indigo-soft)"><b style="color:var(--indigo)">Mẫu:</b> <span class="jp">${g.title}</span> — ${esc(g.meaning)}
        <button class="rel" data-grammar="${g.id}" style="margin-left:6px">Xem chi tiết</button></div>`;
    return { tag: 'LUYỆN DỊCH', front, back, say: t.ja, ref: g };
  }

  const sayBtn = (say) => `<button class="btn sm ghost" data-say="${esc(plain(say))}">${ICON.sound} Nghe <kbd>S</kbd></button>`;
  function startSession(queue, onExit) {
    let done = 0, flipped = false, cur = null;
    const total0 = queue.length;
    const stats = { 1: 0, 2: 0, 3: 0, 4: 0 };
    const onKey = (e) => {
      if (e.target.matches('textarea, input, select') || e.target.closest('#mic-panel')) return;
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!flipped) flip(); }
      else if (flipped && ['1', '2', '3', '4'].includes(e.key)) rate(+e.key);
      else if (e.key === 's' || e.key === 'S') { if (cur && cur.say && (flipped || !queue[0].endsWith(':vj'))) speak(cur.say); }
    };
    document.addEventListener('keydown', onKey);
    cleanup = () => document.removeEventListener('keydown', onKey);
    onData = null; // don't redraw under an active session; ratings still merge with remote changes
    function counts() {
      let n = 0, l = 0, d = 0;
      for (const c of queue) { const s = SRS[c]; if (!s) n++; else if (s[3] === 0) l++; else d++; }
      return `<span class="n-new">${n} mới</span><span class="n-learn">${l} đang học</span><span class="n-due">${d} ôn</span>`;
    }
    function show() {
      if (!queue.length) return finish();
      flipped = false;
      const cid = queue[0];
      cur = cardFaces(cid);
      const st = SRS[cid];
      view.innerHTML = `
        <div class="session">
          <div class="session-top">
            <button class="btn sm" id="quit">← Thoát</button>
            <div class="bar"><i class="b-known" style="width:${(done / (done + queue.length)) * 100}%"></i></div>
            <div class="counts">${counts()}</div>
          </div>
          <div class="fc" id="fc" tabindex="0" aria-label="Thẻ — nhấn để lật">
            <div class="fc-inner">
              <div class="fc-face fc-front"><span class="fc-tag">${cur.tag}</span><span class="fc-tag fc-tag-r">${cur.ref.c}.${cur.ref.l}</span>${cur.front}<span class="fc-tap">Chạm hoặc nhấn <kbd>Space</kbd> để lật</span></div>
              <div class="fc-face fc-back"><span class="fc-tag">${cur.tag}</span><span class="fc-tag fc-tag-r">${cur.ref.c}.${cur.ref.l}</span><div style="margin-top:8px">${cur.back}</div></div>
            </div>
          </div>
          <div id="actions">
            <button class="btn primary wide flip-cta" id="flip">Lật thẻ <kbd style="background:transparent;color:inherit;border-color:currentColor">Space</kbd></button>
          </div>
          <div class="session-tools">
            ${cur.say && !cid.endsWith(':vj') ? sayBtn(cur.say) : ''}
            <button class="btn sm ghost" data-star="${cid.split(':')[0] === 't' ? 'g:' + cur.ref.id : cid.split(':').slice(0, 2).join(':')}">${STAR.has(cid.split(':')[0] === 't' ? 'g:' + cur.ref.id : cid.split(':').slice(0, 2).join(':')) ? '★ Bỏ đánh dấu' : '☆ Đánh dấu'}</button>
          </div>
        </div>`;
      $('#quit').onclick = finish;
      $('#fc').onclick = (e) => { if (!flipped && !e.target.closest('details,textarea,[data-say]')) flip(); };
      $('#flip').onclick = flip;
      $('#fc').focus({ preventScroll: true });
      cur.st = st;
    }
    function flip() {
      flipped = true;
      const fc = $('#fc');
      const ta = $('textarea', fc);
      if (ta && ta.value.trim()) $('.yours', fc).innerHTML = `<div class="note"><b>Bản dịch của bạn:</b> <span class="jp">${esc(ta.value)}</span></div>`;
      fc.classList.add('flipped');
      if (cur.say && queue[0].endsWith(':vj')) $('.session-tools').insertAdjacentHTML('afterbegin', sayBtn(cur.say));
      const st = cur.st;
      $('#actions').innerHTML = `<div class="rate">
        <button class="r1" data-q="1">Quên<small>${ivlLabel(st, 1)}</small><kbd>1</kbd></button>
        <button class="r2" data-q="2">Khó<small>${ivlLabel(st, 2)}</small><kbd>2</kbd></button>
        <button class="r3" data-q="3">Nhớ<small>${ivlLabel(st, 3)}</small><kbd>3</kbd></button>
        <button class="r4" data-q="4">Dễ<small>${ivlLabel(st, 4)}</small><kbd>4</kbd></button></div>`;
      $$('#actions [data-q]').forEach((b) => b.onclick = () => rate(+b.dataset.q));
    }
    function rate(q) {
      const cid = queue.shift();
      setCard(cid, schedule(SRS[cid], q));
      stats[q]++;
      bumpDay();
      if (q === 1) queue.splice(Math.min(3, queue.length), 0, cid);
      else done++;
      show();
    }
    function finish() {
      if (cleanup) { cleanup(); cleanup = null; }
      const n = stats[1] + stats[2] + stats[3] + stats[4];
      view.innerHTML = `<div class="session card done">
        <div class="big">${queue.length ? '⏸' : '🎉'}</div>
        <h2>${queue.length ? 'Đã dừng lượt ôn' : 'Hoàn thành lượt ôn!'}</h2>
        <p class="muted">${n} lượt chấm · ${done}/${total0} thẻ xong · Quên ${stats[1]} · Khó ${stats[2]} · Nhớ ${stats[3]} · Dễ ${stats[4]}</p>
        <div class="chips" style="justify-content:center;margin-top:16px"><button class="btn primary" id="again">Về màn chọn bộ thẻ</button><a class="btn" href="#/home">Tổng quan</a></div>
      </div>`;
      $('#again').onclick = onExit;
    }
    show();
  }

  // ------------------------------------------------------------------ mind map engine
  const measureCtx = document.createElement('canvas').getContext('2d');
  function textW(s, font) { measureCtx.font = font; return measureCtx.measureText(s).width; }
  function wrap(s, font, maxW, maxLines) {
    const words = s.split(/\s+/); const lines = []; let line = '';
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (textW(t, font) > maxW && line) { lines.push(line); line = w; } else line = t;
      if (lines.length === maxLines) break;
    }
    if (lines.length < maxLines && line) lines.push(line);
    const joined = lines.join(' ');
    if (joined.length < s.length - 1 && lines.length) lines[lines.length - 1] = lines[lines.length - 1].replace(/\s*\S*$/, '') + '…';
    return lines;
  }
  const FONT_UI = getComputedStyle(document.body).fontFamily;
  function mindmap(stage, tree, { onSelect, colorOf } = {}) {
    const ns = 'http://www.w3.org/2000/svg';
    const S = {
      0: { f: 17, w: 700, pad: [18, 12], max: 260, sub: 13 },
      1: { f: 15.5, w: 700, pad: [14, 9], max: 230, sub: 12.5 },
      2: { f: 13.5, w: 500, pad: [11, 7], max: 300, sub: 12 },
      3: { f: 12.5, w: 500, pad: [10, 6], max: 300, sub: 11.5 },
    };
    const jpFont = getComputedStyle(document.documentElement).getPropertyValue('--jp');
    function prep(n, depth, branch) {
      n.depth = depth; n.branch = branch;
      const s = { ...S[Math.min(depth, 3)], ...(n.maxW ? { max: n.maxW } : {}) };
      const lf = `${s.w} ${s.f}px ${n.jp ? jpFont : FONT_UI}`;
      n.lines = n.wrapLabel ? wrap(n.label, lf, s.max, 4) : [n.label];
      const sf = `400 ${s.sub}px ${FONT_UI}`;
      n.subs = n.sub ? wrap(n.sub, sf, s.max, n.subLines || 2) : [];
      const w = Math.max(...n.lines.map((l) => textW(l, lf)), ...n.subs.map((l) => textW(l, sf)), 20);
      n.w = w + s.pad[0] * 2;
      n.h = n.lines.length * s.f * 1.35 + n.subs.length * s.sub * 1.4 + s.pad[1] * 2;
      n.s = s; n.lf = lf;
      (n.children || []).forEach((c, i) => prep(c, depth + 1, depth === 0 ? i : branch));
      const kids = n.children || [];
      const gap = depth === 0 ? 22 : 10;
      n.th = kids.length ? Math.max(n.h, kids.reduce((a, c) => a + c.th, 0) + gap * (kids.length - 1)) : n.h;
      n.gap = gap;
    }
    const HG = 46;
    function place(n, x, y, dir) {
      n.dir = dir; n.cx = x + dir * n.w / 2; n.cy = y;
      const kids = n.children || [];
      if (!kids.length) return;
      const tot = kids.reduce((a, c) => a + c.th, 0) + n.gap * (kids.length - 1);
      let yy = y - tot / 2;
      for (const c of kids) { place(c, x + dir * (n.w + HG), yy + c.th / 2, dir); yy += c.th + n.gap; }
    }
    prep(tree, 0, 0);
    tree.cx = 0; tree.cy = 0; tree.dir = 0;
    const kids = tree.children || [];
    // split children into right/left by cumulative subtree height
    const totalH = kids.reduce((a, c) => a + c.th, 0);
    let acc = 0; const right = [], left = [];
    for (const c of kids) { (acc < totalH / 2 || kids.length < 3 ? right : left).push(c); acc += c.th; }
    if (kids.length < 3 || stage.clientWidth < 700) { right.length = 0; left.length = 0; kids.forEach((c) => right.push(c)); }
    for (const [side, dir] of [[right, 1], [left, -1]]) {
      const tot = side.reduce((a, c) => a + c.th, 0) + tree.gap * Math.max(0, side.length - 1);
      let yy = -tot / 2;
      for (const c of side) { place(c, dir * (tree.w / 2 + HG + 10), yy + c.th / 2, dir); yy += c.th + tree.gap; }
    }
    const all = []; (function walk(n) { all.push(n); (n.children || []).forEach(walk); })(tree);
    const svg = document.createElementNS(ns, 'svg');
    const g = document.createElementNS(ns, 'g');
    svg.appendChild(g);
    const color = (n) => colorOf ? colorOf(n) : `var(--c${n.branch % 12})`;
    let edges = '', nodes = '';
    for (const n of all) {
      for (const c of n.children || []) {
        const x1 = n.depth === 0 ? n.cx + c.dir * n.w / 2 : n.cx + n.dir * n.w / 2;
        const x2 = c.cx - c.dir * c.w / 2;
        const mx = (x1 + x2) / 2;
        edges += `<path class="edge" d="M${x1},${n.cy} C${mx},${n.cy} ${mx},${c.cy} ${x2},${c.cy}" style="stroke:${color(c)}"/>`;
      }
    }
    all.forEach((n, i) => {
      const s = n.s; const x = n.cx - n.w / 2, y = n.cy - n.h / 2;
      const col = color(n);
      const fill = n.depth === 1 ? `color-mix(in srgb, ${col} 14%, var(--surface))` : '';
      let ty = y + s.pad[1] + s.f * 1.02;
      let txt = '';
      n.lines.forEach((l) => { txt += `<text x="${n.cx}" y="${ty}" text-anchor="middle" class="${n.jp ? 'tj' : ''}" style="font-size:${s.f}px;font-weight:${s.w}">${esc(l)}</text>`; ty += s.f * 1.35; });
      ty += s.sub * 0.1;
      n.subs.forEach((l) => { txt += `<text x="${n.cx}" y="${ty}" text-anchor="middle" class="sub" style="font-size:${s.sub}px">${esc(l)}</text>`; ty += s.sub * 1.4; });
      nodes += `<g class="node lvl${Math.min(n.depth, 2)} ${n.depth === 0 ? 'root' : ''}" data-i="${i}">
        <rect x="${x}" y="${y}" width="${n.w}" height="${n.h}" rx="${n.depth === 0 ? 14 : 10}" style="${n.depth ? `stroke:${col};${fill ? 'fill:' + fill : ''}` : ''}"/>${txt}</g>`;
    });
    g.innerHTML = edges + nodes;
    stage.innerHTML = '';
    stage.appendChild(svg);
    // bounds
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const n of all) { bx0 = Math.min(bx0, n.cx - n.w / 2); bx1 = Math.max(bx1, n.cx + n.w / 2); by0 = Math.min(by0, n.cy - n.h / 2); by1 = Math.max(by1, n.cy + n.h / 2); }
    const T = { x: 0, y: 0, k: 1 };
    const apply = () => g.setAttribute('transform', `translate(${T.x},${T.y}) scale(${T.k})`);
    function fit(initial) {
      const W = stage.clientWidth, H = stage.clientHeight;
      const k = Math.min(1.25, (W - 40) / (bx1 - bx0), (H - 90) / (by1 - by0));
      if (initial === true && W < 700 && k < 0.7) {
        // phone: start at a readable zoom anchored on the root instead of shrinking everything
        T.k = 0.72;
        T.x = 12 - bx0 * T.k;
        const th = (by1 - by0) * T.k;
        T.y = th < H - 70 ? (H + 50) / 2 - ((by0 + by1) / 2) * T.k : 60 - by0 * T.k;
        return apply();
      }
      T.k = Math.max(0.12, k);
      T.x = W / 2 - ((bx0 + bx1) / 2) * T.k;
      T.y = (H + 50) / 2 - ((by0 + by1) / 2) * T.k;
      apply();
    }
    function zoomAt(f, px, py) {
      const k = Math.min(3, Math.max(0.08, T.k * f));
      T.x = px - (px - T.x) * (k / T.k); T.y = py - (py - T.y) * (k / T.k); T.k = k; apply();
    }
    const pts = new Map(); let moved = 0, last = null, pinch = null;
    const onDown = (e) => { stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; last = [e.clientX, e.clientY]; if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), k: T.k }; } stage.classList.add('drag'); };
    const onMove = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const r = stage.getBoundingClientRect();
        zoomAt((pinch.k * d / pinch.d) / T.k, (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top); moved = 99; return;
      }
      const dx = e.clientX - last[0], dy = e.clientY - last[1]; last = [e.clientX, e.clientY];
      moved += Math.abs(dx) + Math.abs(dy); T.x += dx; T.y += dy; apply();
    };
    const onUp = (e) => {
      pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
      if (!pts.size) stage.classList.remove('drag');
      if (moved < 6 && e.type === 'pointerup') {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const nd = el && el.closest('.node');
        if (nd) {
          $$('.node.sel', g).forEach((x) => x.classList.remove('sel'));
          nd.classList.add('sel');
          onSelect && onSelect(all[+nd.dataset.i]);
        }
      }
    };
    const onWheel = (e) => { e.preventDefault(); const r = stage.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top); };
    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onUp);
    stage.addEventListener('wheel', onWheel, { passive: false });
    // refit only when the width changes (mobile URL-bar show/hide changes height constantly)
    let lastW = stage.clientWidth;
    const ro = new ResizeObserver(() => { if (Math.abs(stage.clientWidth - lastW) > 2) { lastW = stage.clientWidth; fit(true); } });
    ro.observe(stage);
    fit(true);
    return {
      fit, zoom: (f) => zoomAt(f, stage.clientWidth / 2, stage.clientHeight / 2),
      destroy() { ro.disconnect(); stage.removeEventListener('pointerdown', onDown); stage.removeEventListener('pointermove', onMove); stage.removeEventListener('pointerup', onUp); stage.removeEventListener('pointercancel', onUp); stage.removeEventListener('wheel', onWheel); },
    };
  }

  // ------------------------------------------------------------------ map view
  function renderMap(kind, arg) {
    view.className = 'view full';
    view.innerHTML = `
      <div class="map-wrap">
        <aside class="map-side">
          <div class="seg" id="mkind">
            <button data-v="grammar" class="${kind === 'grammar' ? 'on' : ''}">Ngữ pháp</button>
            <button data-v="kanji" class="${kind === 'kanji' ? 'on' : ''}">Kanji</button>
            <button data-v="vocab" class="${kind === 'vocab' ? 'on' : ''}">Từ vựng</button>
          </div>
          <div id="mside"></div>
        </aside>
        <section class="map-main">
          <div class="map-stage" id="stage"></div>
          <div class="map-title" id="mtitle"></div>
          <div class="map-hint">Kéo để di chuyển · chụm 2 ngón để phóng to</div>
          <div class="map-tools">
            <button class="icon-btn" id="zin" title="Phóng to">${ICON.plus}</button>
            <button class="icon-btn" id="zout" title="Thu nhỏ">${ICON.minus}</button>
            <button class="icon-btn" id="zfit" title="Vừa khung">${ICON.fit}</button>
          </div>
          <div class="map-foot" id="mfoot" hidden></div>
        </section>
      </div>`;
    $$('#mkind button').forEach((b) => b.onclick = () => { location.hash = '#/map/' + b.dataset.v; });
    let mm = null;
    const stage = $('#stage');
    const draw = (tree, opts) => { if (mm) mm.destroy(); mm = mindmap(stage, tree, opts); };
    $('#zin').onclick = () => mm && mm.zoom(1.25);
    $('#zout').onclick = () => mm && mm.zoom(0.8);
    $('#zfit').onclick = () => mm && mm.fit();
    cleanup = () => { if (mm) mm.destroy(); };
    if (kind === 'kanji') return mapKanji(arg, draw);
    if (kind === 'vocab') return mapVocab(arg, draw);
    return mapGrammar(arg, draw);
  }

  function setTitle(h, p) { $('#mtitle').innerHTML = `<h3>${h}</h3>${p ? `<br><p>${p}</p>` : ''}`; }

  function mapGrammar(arg, draw) {
    const side = $('#mside');
    const sel = arg || 'all';
    side.innerHTML = `<h3>Cụm ngữ pháp gần nghĩa</h3><div class="clist">
      <button class="citem ${sel === 'all' ? 'on' : ''}" data-c="all"><span class="dot" style="background:var(--ink)"></span><span class="t">Toàn cảnh<small>全体マップ</small></span><span class="c">${D.clusters.length}</span></button>
      ${D.clusters.map((c, i) => `<button class="citem ${sel === c.id ? 'on' : ''}" data-c="${c.id}"><span class="dot" style="background:var(--c${i % 12})"></span><span class="t">${esc(c.name)}<small>${esc(c.jp)}</small></span><span class="c">${c.members.length}</span></button>`).join('')}
    </div>
    <h3 style="margin-top:18px">Theo bài học</h3>
    <div class="chips">${lessons.map((x) => `<button class="chip sm ${sel === 'L' + x.c + '.' + x.l ? 'on' : ''}" data-c="L${x.c}.${x.l}">${x.c}.${x.l}</button>`).join('')}</div>`;
    $$('[data-c]', side).forEach((b) => b.onclick = () => { location.hash = '#/map/grammar/' + b.dataset.c; });
    const foot = $('#mfoot');
    const selectG = (n) => { if (n.gid) openGrammar(n.gid); else if (n.cid) location.hash = '#/map/grammar/' + n.cid; };
    if (sel === 'all') {
      setTitle('Toàn cảnh ngữ pháp N1', 'Chạm vào một cụm để mở sơ đồ phân biệt chi tiết; chạm vào mẫu để xem giải thích.');
      draw({ label: 'Ngữ pháp N1', sub: `${D.grammar.length} mẫu · ${D.clusters.length} cụm`, children: D.clusters.map((c) => ({
        label: c.name, cid: c.id, sub: c.members.map((m) => gTitle(G.get(m.id))).join('  '), subLines: 3, maxW: 300,
      })) }, { onSelect: selectG });
      foot.hidden = true;
      return;
    }
    if (sel.startsWith('L')) {
      const [c, l] = sel.slice(1).split('.').map(Number);
      const gs = D.grammar.filter((g) => g.c === c && g.l === l);
      setTitle(`Chương ${c} · Bài ${l}`, 'Mỗi mẫu nối tới cụm gần nghĩa và các mẫu cùng cụm ở bài khác.');
      draw({ label: `Bài ${c}.${l}`, sub: `${gs.length} mẫu ngữ pháp`, children: gs.map((g) => ({
        label: gTitle(g), jp: true, sub: g.meaning, gid: g.id,
        children: (clustersOf.get(g.id) || []).map(({ c: cl }) => ({
          label: cl.name, cid: cl.id, sub: cl.members.filter((m) => m.id !== g.id).map((m) => gTitle(G.get(m.id))).slice(0, 6).join('  '), subLines: 2,
        })),
      })) }, { onSelect: selectG });
      foot.hidden = true;
      return;
    }
    const ci = D.clusters.findIndex((c) => c.id === sel);
    const c = D.clusters[ci];
    if (!c) return mapGrammar('all', draw);
    setTitle(`${esc(c.name)} <span class="jp muted" style="font-size:15px">${esc(c.jp)}</span>`, esc(c.desc));
    draw({ label: c.name, sub: c.jp, children: c.members.map((m) => {
      const g = G.get(m.id);
      return { label: gTitle(g), jp: true, sub: g.meaning, gid: g.id, children: [{ label: m.key, wrapLabel: true, gid: g.id, maxW: 250 }] };
    }) }, { onSelect: selectG, colorOf: (n) => n.depth === 0 ? 'var(--ink)' : `var(--c${(n.branch + ci) % 12})` });
    foot.hidden = false;
    const collapsed = LS.get('footCollapsed', false);
    foot.classList.toggle('collapsed', collapsed);
    foot.innerHTML = `
      <div class="map-foot-head"><h4>Mẹo phân biệt & bảng so sánh</h4><span class="muted small">${collapsed ? 'Mở ▲' : 'Thu gọn ▼'}</span></div>
      <ul class="tips">${c.tips.map((t) => `<li>${t}</li>`).join('')}</ul>
      <table class="cmp"><thead><tr><th>Mẫu</th><th>Nghĩa</th><th>Điểm phân biệt</th><th>Bài</th></tr></thead><tbody>
      ${c.members.map((m) => { const g = G.get(m.id); return `<tr><td class="p" data-grammar="${g.id}">${esc(gTitle(g))}</td><td>${esc(g.meaning)}</td><td>${esc(m.key)}</td><td class="muted">${g.c}.${g.l}</td></tr>`; }).join('')}
      </tbody></table>
      ${c.links && c.links.length ? `<div class="links"><b>Liên hệ trình độ dưới:</b> ${c.links.map((l) => `<span>${esc(l)}</span>`).join(' · ')}</div>` : ''}`;
    $('.map-foot-head', foot).onclick = () => { const v = !foot.classList.contains('collapsed'); LS.set('footCollapsed', v); foot.classList.toggle('collapsed', v); $('.map-foot-head span', foot).textContent = v ? 'Mở ▲' : 'Thu gọn ▼'; };
  }

  function mapKanji(arg, draw) {
    const side = $('#mside');
    const chap = LS.get('kmapChap', 1);
    const groups = kGroups.filter((x) => x.c === chap);
    const sel = arg || (groups[0] && groups[0].id);
    side.innerHTML = `<h3>Nhóm kanji dễ nhầm</h3>
      <p class="muted small" style="margin:-4px 0 10px">Theo "Bảng tổng hợp Kanji" cuối mỗi bài: các chữ có hình dạng gần giống nhau.</p>
      <div class="chips" style="margin-bottom:12px">${chapters().map((c) => `<button class="chip sm ${c === chap ? 'on' : ''}" data-chap="${c}">Ch.${c}</button>`).join('')}</div>
      <div class="kgroups">${groups.map((x) => `<button class="kg ${x.id === sel ? 'on' : ''}" data-g="${x.id}">${x.ks.map((k) => esc(k.k)).join('')}<small>${x.c}.${x.l}</small></button>`).join('')}</div>`;
    $$('[data-chap]', side).forEach((b) => b.onclick = () => { LS.set('kmapChap', +b.dataset.chap); const f = kGroups.find((x) => x.c === +b.dataset.chap); location.hash = '#/map/kanji/' + (f ? f.id : ''); });
    $$('[data-g]', side).forEach((b) => b.onclick = () => { location.hash = '#/map/kanji/' + b.dataset.g; });
    const grp = kGroups.find((x) => x.id === sel);
    if (!grp) { setTitle('Chọn một nhóm kanji', ''); return; }
    if (grp.c !== chap) LS.set('kmapChap', grp.c);
    setTitle(`Phân biệt: <span class="jp">${grp.ks.map((k) => esc(k.k)).join(' · ')}</span>`, 'Mỗi nhánh là một chữ, kèm âm Hán Việt và các từ vựng trong giáo trình có chứa chữ đó.');
    draw({ label: grp.ks.map((k) => k.k).join(' '), jp: true, sub: `Bài ${grp.c}.${grp.l}`, children: grp.ks.map((k) => ({
      label: `${k.k}  ${k.hv}`, jp: true, sub: k.m, kch: k.k,
      children: (kanjiWords.get(k.k) || []).slice(0, 6).map((id) => { const v = V.get(id); return { label: v.w, jp: true, sub: `${v.r} · ${v.m[0]?.t || ''}`, vid: id }; }),
    })) }, { onSelect: (n) => { if (n.vid) openVocab(n.vid); else if (n.kch) openKanji(n.kch); } });
  }

  function mapVocab(arg, draw) {
    const side = $('#mside');
    const top = [...kanjiWords.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 60);
    const ch = arg || top[0][0];
    side.innerHTML = `<h3>Mạng từ vựng cùng chữ Hán</h3>
      <p class="muted small" style="margin:-4px 0 10px">Nhập một chữ Hán hoặc một từ để xem các từ trong giáo trình dùng chung chữ đó.</p>
      <form id="kq" style="display:flex;gap:6px;margin-bottom:12px"><input type="search" id="kqi" placeholder="vd: 抑, 報道, ỨC…" class="jp"><button class="btn sm">Xem</button></form>
      <h3>Chữ kết nối nhiều từ nhất</h3>
      <div class="kgroups">${top.map(([c, ids]) => `<button class="kg ${c === ch ? 'on' : ''}" data-k="${esc(c)}">${esc(c)}<small>${ids.length}</small></button>`).join('')}</div>`;
    $$('[data-k]', side).forEach((b) => b.onclick = () => { location.hash = '#/map/vocab/' + encodeURIComponent(b.dataset.k); });
    $('#kq').onsubmit = (e) => {
      e.preventDefault();
      const q = $('#kqi').value.trim();
      if (!q) return;
      let c = Array.from(q).find((x) => kanjiWords.has(x));
      if (!c) { const up = q.toUpperCase(); const k = D.kanji.find((x) => x.hv.split(/[,\s]+/).includes(up)); if (k && kanjiWords.has(k.k)) c = k.k; }
      if (!c) return toast('Không tìm thấy chữ Hán này trong danh sách từ vựng');
      location.hash = '#/map/vocab/' + encodeURIComponent(c);
    };
    const ids = kanjiWords.get(ch);
    if (!ids) { setTitle(`Không có từ nào chứa ${esc(ch)}`, ''); return; }
    const info = kanjiInfo.get(ch);
    setTitle(`Chữ <span class="jp">${esc(ch)}</span>${info ? ' · ' + esc(info.hv) : ''}`, `${ids.length} từ vựng chứa chữ này. Chạm vào một từ để xem chi tiết, chạm vào chữ Hán ở nhánh ngoài để chuyển sơ đồ.`);
    draw({ label: info ? `${ch}  ${info.hv}` : ch, jp: true, sub: info ? info.m : '', children: ids.slice(0, 24).map((id) => {
      const v = V.get(id);
      const others = [...new Set(Array.from(v.w).filter((x) => isKanji(x) && x !== ch))];
      return { label: v.w, jp: true, sub: `${v.r} · ${v.m.map((m) => m.t).join('; ')}`, vid: id,
        children: others.map((o) => ({ label: `${o}${kanjiInfo.get(o) ? ' ' + kanjiInfo.get(o).hv : ''}`, jp: true, sub: `${(kanjiWords.get(o) || []).length} từ`, kch: o })) };
    }) }, { onSelect: (n) => { if (n.vid) openVocab(n.vid); else if (n.kch && n.depth > 0) location.hash = '#/map/vocab/' + encodeURIComponent(n.kch); else if (n.depth === 0 && info) openKanji(ch); } });
  }

  // ------------------------------------------------------------------ browse
  function renderBrowse(kind) {
    const f = LS.get('browse', { q: '', c: 0, l: 0 });
    let limit = 120;
    view.innerHTML = `
      <h2 class="page">Tra cứu</h2>
      <p class="page-sub">Tìm theo chữ, cách đọc, âm Hán Việt hoặc nghĩa tiếng Việt.</p>
      <div class="toolbar">
        <div class="seg" id="bk">${[['vocab', 'Từ vựng'], ['kanji', 'Kanji'], ['grammar', 'Ngữ pháp']].map(([v, n]) => `<button data-v="${v}" class="${v === kind ? 'on' : ''}">${n}</button>`).join('')}</div>
        <input type="search" id="bq" placeholder="Tìm kiếm…" value="${esc(f.q)}">
        <select id="bc"><option value="0">Mọi chương</option>${chapters().map((c) => `<option value="${c}" ${f.c === c ? 'selected' : ''}>Chương ${c}</option>`).join('')}</select>
        ${kind === 'vocab' ? `<select id="bw">${WC_OPTS.map(([v, n]) => `<option value="${v}" ${(f.wc || 'all') === v ? 'selected' : ''}>${n === 'Tất cả' ? 'Mọi loại từ' : n}</option>`).join('')}</select>` : ''}
        <select id="bl"><option value="0">Mọi bài</option>${[1, 2, 3].map((l) => `<option value="${l}" ${f.l === l ? 'selected' : ''}>Bài ${l}</option>`).join('')}</select>
      </div>
      <div class="list" id="blist"></div>
      <div class="more" id="bmore"></div>`;
    $$('#bk button').forEach((b) => b.onclick = () => { location.hash = '#/browse/' + b.dataset.v; });
    const norm = (s) => String(s || '').toLowerCase().normalize('NFC');
    const run = () => {
      const q = norm(f.q.trim());
      const okL = (x) => (!f.c || x.c === f.c) && (!f.l || x.l === f.l);
      let items;
      if (kind === 'vocab') items = D.vocab.filter((v) => okL(v) && wcMatch(v, f.wc || 'all') && (!q || norm(v.w + ' ' + v.r + ' ' + v.hv + ' ' + v.m.map((m) => m.t).join(' ')).includes(q)));
      else if (kind === 'kanji') items = D.kanji.filter((k) => okL(k) && (!q || norm(k.k + ' ' + k.hv + ' ' + k.m).includes(q)));
      else items = D.grammar.filter((g) => okL(g) && (!q || norm(plain(g.title) + ' ' + g.meaning + ' ' + g.notes.map(plain).join(' ')).includes(q)));
      const list = $('#blist');
      if (!items.length) { list.innerHTML = '<div class="empty">Không có kết quả.</div>'; $('#bmore').innerHTML = ''; return; }
      list.innerHTML = items.slice(0, limit).map((x) => {
        if (kind === 'vocab') return row(`v:${x.id}`, `data-vocab="${x.id}"`, `${esc(x.w)}<small>${esc(x.r)}</small>`, `${x.hv ? `<span class="hv">${esc(x.hv)}</span> ` : ''}${wordClassChips(x)} ${esc(x.m.map((m) => m.t).join('; '))}`, x, status(`v:${x.id}:jv`));
        if (kind === 'kanji') return row(`k:${x.id}`, `data-kanji="${esc(x.k)}"`, `<span style="font-family:var(--jp-serif);font-size:28px">${esc(x.k)}</span>`, `<span class="hv">${esc(x.hv)}</span> ${esc(x.m)}`, x, status(`k:${x.id}:jv`));
        return row(`g:${x.id}`, `data-grammar="${x.id}"`, `<span style="color:var(--indigo);font-weight:700">${esc(gTitle(x))}</span>`, esc(x.meaning), x, status(`g:${x.id}:jv`));
      }).join('');
      $('#bmore').innerHTML = items.length > limit ? `<button class="btn" id="bm">Xem thêm (${items.length - limit})</button>` : `<span class="muted small">${items.length} mục</span>`;
      const bm = $('#bm'); if (bm) bm.onclick = () => { limit += 200; run(); };
    };
    const dot = { new: 'var(--line-2)', learn: 'var(--warn)', known: 'var(--good)' };
    const row = (key, data, w, m, x, s) => `<div class="row" ${data}><div class="w jp">${w}</div><div class="m">${m}</div>
      <div class="side"><span class="ref">${x.c}.${x.l}</span><span title="${s === 'known' ? 'Đã thuộc' : s === 'learn' ? 'Đang học' : 'Chưa học'}" style="width:9px;height:9px;border-radius:50%;background:${dot[s]};display:inline-block"></span>
      <button class="star ${STAR.has(key) ? 'on' : ''}" data-star="${key}" title="Đánh dấu">${STAR.has(key) ? '★' : '☆'}</button></div></div>`;
    let tm;
    $('#bq').oninput = (e) => { clearTimeout(tm); tm = setTimeout(() => { f.q = e.target.value; limit = 120; LS.set('browse', f); run(); }, 150); };
    $('#bc').onchange = (e) => { f.c = +e.target.value; limit = 120; LS.set('browse', f); run(); };
    $('#bl').onchange = (e) => { f.l = +e.target.value; limit = 120; LS.set('browse', f); run(); };
    const bw = $('#bw'); if (bw) bw.onchange = (e) => { f.wc = e.target.value; limit = 120; LS.set('browse', f); run(); };
    run();
  }
})();
