// ===== الأساسيات: الجسر مع الجوال، الاتصال بـ Supabase، التواريخ، أدوات =====
'use strict';

const N = window.StudioNative || null;   // موجود بس داخل تطبيق الأندرويد
const TGA = window.Telegram?.WebApp || null; // تلغرام
const inTG = !!(TGA && TGA.initData);

// ---------- التخزين المحلي (مفتاح واحد S) ----------
const S = (() => {
  let d = {};
  try { d = JSON.parse(localStorage.getItem('S') || '{}'); } catch (e) { d = {}; }
  return d;
})();
function save() { try { localStorage.setItem('S', JSON.stringify(S)); } catch (e) {} }

// ---------- أدوات ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const two = (n) => String(n).padStart(2, '0');

// ---------- التواريخ ----------
const AR_MONTHS = ['كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول'];
const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const D = {
  day: (d) => AR_DAYS[d.getDay()],
  hm: (d) => `${two(d.getHours())}:${two(d.getMinutes())}`,
  dmy: (d) => `${d.getDate()} ${AR_MONTHS[d.getMonth()]} ${d.getFullYear()}`,
  only: (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()),
  same: (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(),
  add: (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n),
  weekStart(d) {
    const diff = (d.getDay() - CFG.WEEK_START + 7) % 7;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - diff);
  },
  week(start) { return [0, 1, 2, 3, 4, 5, 6].map((i) => D.add(start, i)); },
  monthWeeks(y, m) {
    const last = new Date(y, m + 1, 0);
    let s = D.weekStart(new Date(y, m, 1));
    const out = [];
    while (s <= last) { out.push(D.week(s)); s = D.add(s, 7); }
    return out;
  },
  ago(t) {
    const m = Math.floor((Date.now() - t.getTime()) / 60000);
    if (m < 1) return 'الآن';
    if (m < 60) return `منذ ${m} دقيقة`;
    const h = Math.floor(m / 60);
    if (h < 24) return `منذ ${h} ساعة`;
    const d = Math.floor(h / 24);
    if (d < 7) return d === 1 ? 'منذ يوم' : d === 2 ? 'منذ يومين' : `منذ ${d} أيام`;
    return D.dmy(t);
  },
};

// ---------- الاتصال بـ Supabase (بدون مكتبات) ----------
const API = {
  sess() {
    try {
      const raw = N ? N.getSession() : localStorage.getItem('sess');
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  },
  setSess(s) {
    const v = s ? JSON.stringify(s) : '';
    if (N) N.setSession(v); else localStorage.setItem('sess', v);
  },
  get uid() { return this.sess()?.user_id || null; },

  _pack(r) {
    return {
      access_token: r.access_token,
      refresh_token: r.refresh_token,
      expires_at: r.expires_at || Math.floor(Date.now() / 1000) + (r.expires_in || 3600),
      user_id: r.user?.id,
    };
  },

  async auth(path, body) {
    let res;
    try {
      res = await fetch(`${CFG.SB_URL}/auth/v1/${path}`, {
        method: 'POST',
        headers: { apikey: CFG.SB_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (e) { throw { net: true }; }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw { auth: true, status: res.status, message: j.error_description || j.msg || j.message || '' , code: j.error_code || j.code };
    return j;
  },
  async login(email, password) {
    const r = await this.auth('token?grant_type=password', { email, password });
    this.setSess(this._pack(r));
  },
  async signup(email, password, full_name) {
    const r = await this.auth('signup', { email, password, data: { full_name } });
    if (r.access_token) { this.setSess(this._pack(r)); return true; }
    return false;
  },
  _refreshing: null,
  async refresh() {
    if (this._refreshing) return this._refreshing;
    this._refreshing = (async () => {
      const s = this.sess();
      if (!s?.refresh_token) throw { noauth: true };
      try {
        const r = await this.auth('token?grant_type=refresh_token', { refresh_token: s.refresh_token });
        this.setSess(this._pack(r));
      } catch (e) {
        if (e.auth) { this.setSess(null); throw { noauth: true }; }
        throw e;
      }
    })();
    try { await this._refreshing; } finally { this._refreshing = null; }
  },
  async token() {
    let s = this.sess();
    if (!s) throw { noauth: true };
    if (s.expires_at * 1000 < Date.now() + 60000) { await this.refresh(); s = this.sess(); }
    return s.access_token;
  },
  async req(method, path, body, retry = true) {
    const t = await this.token();
    let res;
    try {
      res = await fetch(`${CFG.SB_URL}/rest/v1/${path}`, {
        method,
        headers: {
          apikey: CFG.SB_KEY,
          Authorization: `Bearer ${t}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) { throw { net: true }; }
    if (res.status === 401 && retry) { await this.refresh(); return this.req(method, path, body, false); }
    const txt = await res.text();
    let data = null;
    try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = txt; }
    if (!res.ok) throw { code: data?.code, message: data?.message || String(res.status) };
    return data;
  },
  rpc(name, args) { return this.req('POST', `rpc/${name}`, args || {}); },
  logout() {
    const s = this.sess();
    if (s) fetch(`${CFG.SB_URL}/auth/v1/logout`, { method: 'POST', headers: { apikey: CFG.SB_KEY, Authorization: `Bearer ${s.access_token}` } }).catch(() => {});
    this.setSess(null);
  },

  // ----- البيانات -----
  SEL: '*,studio:studios(name),creator:profiles!bookings_created_by_fkey(id,full_name),'
     + 'control:profiles!bookings_control_id_fkey(id,full_name),done:profiles!bookings_done_by_fkey(full_name),'
     + 'mixer:profiles!bookings_mix_by_fkey(full_name),receiver:profiles!bookings_received_by_fkey(full_name),'
     + 'booking_presenters(status,note,presenter:profiles(id,full_name))',

  async profiles() { return this.req('GET', 'profiles?select=id,full_name,role,is_admin,tg_username,tg_id,active&order=full_name'); },

  /** دالة البوت على Supabase */
  async fn(action, payload = {}, auth = true) {
    const h = { apikey: CFG.SB_KEY, 'Content-Type': 'application/json' };
    if (auth) h.Authorization = `Bearer ${await this.token()}`;
    let res;
    try {
      res = await fetch(`${CFG.SB_URL}/functions/v1/tg`, { method: 'POST', headers: h, body: JSON.stringify({ action, ...payload }) });
    } catch (e) { throw { net: true }; }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw { message: j.error || 'حدث خطأ بالخادم' };
    return j;
  },
  async tgLogin() {
    const r = await this.fn('auth', { initData: TGA.initData }, false);
    this.setSess(Object.assign(this._pack(r), { tg_id: r.tg_id }));
  },
  async bookings(from, to, studio) {
    let q = `bookings?select=${encodeURIComponent(this.SEL)}&status=neq.cancelled`
      + `&start_at=lt.${encodeURIComponent(to.toISOString())}&end_at=gt.${encodeURIComponent(from.toISOString())}&order=start_at`;
    if (studio) q += `&studio_id=eq.${studio}`;
    return (await this.req('GET', q)).map(Bk);
  },
  async booking(id) {
    const r = await this.req('GET', `bookings?select=${encodeURIComponent(this.SEL)}&id=eq.${id}`);
    return r && r[0] ? Bk(r[0]) : null;
  },
  async notifications() {
    return (await this.req('GET', `notifications?select=*&user_id=eq.${this.uid}&order=created_at.desc&limit=200`)).map(Nt);
  },
  async requests() {
    const sel = encodeURIComponent('*,creator:profiles!booking_requests_created_by_fkey(full_name),assignee:profiles!booking_requests_assigned_to_fkey(full_name)');
    return (await this.req('GET', `booking_requests?select=${sel}&or=(status.eq.open,created_at.gt.${encodeURIComponent(new Date(Date.now() - 14 * 864e5).toISOString())})&order=created_at.desc&limit=100`)).map(Rq);
  },
  async request(id) {
    const sel = encodeURIComponent('*,creator:profiles!booking_requests_created_by_fkey(full_name),assignee:profiles!booking_requests_assigned_to_fkey(full_name)');
    const r = await this.req('GET', `booking_requests?select=${sel}&id=eq.${id}`);
    return r && r[0] ? Rq(r[0]) : null;
  },
  markRead(id) { return this.req('PATCH', `notifications?id=eq.${id}`, { read_at: new Date().toISOString() }); },
  markAllRead() { return this.req('PATCH', `notifications?user_id=eq.${this.uid}&read_at=is.null`, { read_at: new Date().toISOString() }); },
  updateName(n) { return this.req('PATCH', `profiles?id=eq.${this.uid}`, { full_name: n }); },

  // ----- ملفات السكربت (Supabase Storage) -----
  async storage(method, path, body, ctype, retry = true) {
    const t = await this.token();
    let res;
    try {
      res = await fetch(`${CFG.SB_URL}/storage/v1/object/${path}`, {
        method,
        headers: Object.assign({ apikey: CFG.SB_KEY, Authorization: `Bearer ${t}` },
          body ? { 'Content-Type': ctype || 'application/octet-stream', 'x-upsert': 'true' } : {}),
        body,
      });
    } catch (e) { throw { net: true }; }
    if (res.status === 401 && retry) { await this.refresh(); return this.storage(method, path, body, ctype, false); }
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw { code: String(j.statusCode || res.status), message: j.message || j.error || 'تعذّر رفع/تنزيل الملف' };
    }
    return res;
  },
  async uploadScript(bookingId, file) {
    const ext = (file.name.match(/\.(docx?|DOCX?)$/) || ['', 'docx'])[1].toLowerCase();
    const path = `${bookingId}/${Date.now()}.${ext}`;
    await this.storage('POST', `scripts/${path}`, file,
      ext === 'doc' ? 'application/msword' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    await this.rpc('set_script', { p_booking: bookingId, p_path: path, p_name: file.name });
  },
  async downloadScript(path) {
    return (await this.storage('GET', `authenticated/scripts/${path}`)).blob();
  },

  // ----- المادة الصوتية (مخزن media) -----
  async uploadMedia(bookingId, file, onProgress) {
    const t = await this.token();
    const ext = ((file.name.match(/\.([a-z0-9]{2,5})$/i) || ['', 'mp3'])[1]).toLowerCase();
    const path = `${bookingId}/${Date.now()}.${ext}`;
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `${CFG.SB_URL}/storage/v1/object/media/${path}`);
      x.setRequestHeader('apikey', CFG.SB_KEY);
      x.setRequestHeader('Authorization', `Bearer ${t}`);
      x.setRequestHeader('Content-Type', file.type || 'audio/mpeg');
      x.setRequestHeader('x-upsert', 'true');
      x.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
      x.onload = () => {
        if (x.status < 300) return resolve(path);
        let j = {}; try { j = JSON.parse(x.responseText); } catch (e) {}
        reject({ code: String(j.statusCode || x.status), message: j.message || 'تعذّر رفع الملف' });
      };
      x.onerror = () => reject({ net: true });
      x.send(file);
    });
  },
  deleteMedia(path) { return this.storage('DELETE', `media/${path}`).catch(() => {}); },

  /** تنزيل ملف من المخزن: داخل التطبيق بيتنزّل مباشرة للقرص (مناسب للملفات الكبيرة) */
  async getFile(bucket, path, name, mode) {
    if (N && N.fetchFile) { await this.token(); N.fetchFile(`${bucket}/${path}`, name, mode); return; }
    const blob = await (await this.storage('GET', `authenticated/${bucket}/${path}`)).blob();
    await deliverFile(blob, name, mode);
  },
};

function errText(e) {
  if (!e) return 'حدث خطأ';
  if (e.net) return 'تعذّر الاتصال بالخادم، تحقق من الإنترنت';
  if (e.noauth) return 'انتهت الجلسة، سجّل الدخول من جديد';
  if (e.code === '23P01') return 'الاستديو محجوز ضمن هذا الوقت، اختر وقتاً آخر';
  if (e.code === '23514') return 'وقت النهاية يجب أن يكون بعد وقت البداية';
  if (e.code === '403' || e.code === '42501') return e.message && !/row-level|violates/i.test(e.message) ? e.message : 'لا تملك صلاحية لهذه العملية';
  if (e.code === '413') return 'الملف أكبر من الحد المسموح';
  if (e.auth) {
    const m = (e.message || '').toLowerCase();
    if (m.includes('invalid login')) return 'البريد أو كلمة المرور غير صحيحة';
    if (m.includes('already registered') || m.includes('already been registered')) return 'هذا البريد مسجّل مسبقاً';
    if (m.includes('not confirmed')) return 'الحساب غير مفعّل بعد';
    if (m.includes('password')) return 'كلمة المرور ضعيفة (6 أحرف على الأقل)';
    return e.message || 'تعذّر تسجيل الدخول';
  }
  return e.message || 'حدث خطأ';
}

// ---------- النماذج ----------
const ROLE = {
  control_coordinator: 'منسق + كونترول', coordinator: 'منسق', guest_coordinator: 'منسق ضيوف',
  news_coordinator: 'منسق قسم الأخبار', control: 'كونترول', presenter_coordinator: 'مقدم + منسق', presenter: 'مقدم', publisher: 'ناشر', observer: 'مراقب',
};
const ROLE_HINT = {
  control_coordinator: 'يحق لك الحجز، وتعديل هيئة الحجز (مستعد / غير مستعد)، ورفع السكربت والتقارير',
  coordinator: 'يحق لك حجز الاستديو ورفع السكربت والتقارير',
  guest_coordinator: 'يحق لك حجز الاستديو ورفع السكربت والتقارير (تنسيق الضيوف)',
  news_coordinator: 'يحق لك حجز الاستديو ورفع السكربت والتقارير (قسم الأخبار)',
  control: 'تصلك مهام الكونترول وتعطي هيئة الحجز (مستعد / غير مستعد)',
  presenter_coordinator: 'يحق لك حجز الاستديو، وتصلك مهام التسجيل كمذيع وتعطي استعدادك',
  presenter: 'تصلك مهام التسجيل والسكربت وتعطي استعدادك',
  publisher: 'يصلك إشعار بإنجاز التسجيل وجاهزية المكساج النهائي، وتستلم المادة للنشر',
  observer: 'متابعة الجدول والتقارير فقط',
};
// ---------- جهات الحجز والقوائم ----------
// الجهة بتنحفظ بعمود entity، والقسم (dept) بينحسب منها بقاعدة البيانات
const DEPTS = [
  { v: 'قسم البرامج', k: 'prog' },
  { v: 'قسم الأخبار', k: 'news' },
  { v: 'قسم الإنتاج الصوتي', k: 'audio' },
  { v: 'قسم الأناشيد', k: 'anthem' },
];
const deptKind = (entity) => (DEPTS.find((d) => d.v === entity) || {}).k || '';
// أسماء البرامج (قسم البرامج) — بيضاف بآخرها خيار «برنامج آخر»
const PROGRAMS = [];
// مواد قسم الأخبار (نشرة، موجز...) — بيضاف بآخرها خيار «مادة أخرى»
const NEWS_ITEMS = [];
const OTHER = '__other';

const BOOK_ROLES = ['control_coordinator', 'coordinator', 'guest_coordinator', 'news_coordinator', 'presenter_coordinator'];
const PRESENTER_ROLES = ['presenter', 'presenter_coordinator'];
const CTRL_ROLES = ['control', 'control_coordinator'];
const READY = {
  ready: { t: 'مستعد', c: 'ok', i: 'check' },
  not_ready: { t: 'غير مستعد', c: 'bad', i: 'close' },
  pending: { t: 'بانتظار الرد', c: 'wait', i: 'clock' },
};

function Bk(m) {
  const b = {
    id: m.id,
    studioId: m.studio_id,
    studio: m.studio?.name || `الاستديو ${m.studio_id}`,
    start: new Date(m.start_at),
    end: new Date(m.end_at),
    entity: m.entity,
    title: m.title,
    notes: m.notes,
    createdBy: m.created_by,
    creator: m.creator?.full_name || '—',
    controlId: m.control_id,
    control: m.control?.full_name || null,
    controlStatus: m.control_status || 'pending',
    status: m.status,
    doneBy: m.done?.full_name || null,
    doneAt: m.done_at ? new Date(m.done_at) : null,
    dept: m.dept || 'البرامج',
    episode: m.episode, guestName: m.guest_name, guestPhone: m.guest_phone,
    code: m.code, scriptFileId: m.script_file_id, audioFileId: m.audio_file_id,
    scriptPath: m.script_path, scriptName: m.script_name, scriptAt: m.script_at ? new Date(m.script_at) : null,
    mixStatus: m.mix_status || null, mixAt: m.mix_at ? new Date(m.mix_at) : null, mixBy: m.mixer?.full_name || null,
    mixNote: m.mix_note, audioPath: m.audio_path, audioName: m.audio_name, audioSize: m.audio_size,
    receivedAt: m.received_at ? new Date(m.received_at) : null, receivedBy: m.receiver?.full_name || null,
    presenters: (m.booking_presenters || []).map((p) => ({
      id: p.presenter?.id, name: p.presenter?.full_name || '—', status: p.status, note: p.note,
    })),
  };
  b.isDone = b.status === 'done';
  b.live = b.status === 'scheduled';
  b.involves = (u) => b.createdBy === u || b.controlId === u || b.presenters.some((p) => p.id === u);
  b.anyNot = b.controlStatus === 'not_ready' || b.presenters.some((p) => p.status === 'not_ready');
  b.allReady = b.controlStatus === 'ready' && b.presenters.every((p) => p.status === 'ready');
  b.state = b.isDone ? 'done' : b.anyNot ? 'bad' : b.allReady ? 'ok' : 'wait';
  b.stateText = { done: 'منجزة', bad: 'يوجد غير مستعد', ok: 'جاهز للتسجيل', wait: 'بانتظار الاستعداد' }[b.state];
  return b;
}

function Rq(m) {
  return {
    id: m.id, code: m.code, createdBy: m.created_by, creator: m.creator?.full_name || '—',
    assignedTo: m.assigned_to, assignee: m.assignee?.full_name || '—',
    entity: m.entity, title: m.title, episode: m.episode, guestName: m.guest_name, guestPhone: m.guest_phone, notes: m.notes,
    scriptFileId: m.script_file_id, scriptName: m.script_name, scriptAt: m.script_at ? new Date(m.script_at) : null,
    status: m.status, bookingId: m.booking_id, at: new Date(m.created_at),
  };
}

function Nt(m) {
  return {
    id: m.id, bookingId: m.booking_id, requestId: m.request_id, kind: m.kind, title: m.title, body: m.body,
    important: !!m.is_important, read: !!m.read_at, at: new Date(m.created_at),
    icon: { assignment: 'assign', occupancy: 'radio', readiness: 'person', done: 'done', cancelled: 'cancel', reminder: 'alarm', script: 'doc', updated: 'edit', mix: 'audio', received: 'done', soon: 'alarm', request: 'assign', request_script: 'doc', request_done: 'done' }[m.kind] || 'bell',
  };
}

// ---------- أيقونات (Material, SVG) ----------
const ICONS = {
  cal: 'M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 16H5V9h14v11zM7 11h5v5H7z',
  task: 'M19 3h-4.18C14.4 1.84 13.3 1 12 1s-2.4.84-2.82 2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm-7 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2zm-2 14-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z',
  bell: 'M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4a1.5 1.5 0 0 0-3 0v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z',
  mic: 'M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5.3-3c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.48 6-3.3 6-6.72h-1.7z',
  next: 'M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z',
  prev: 'M8.59 16.59 10 18l6-6-6-6-1.41 1.41L13.17 12z',
  back: 'M4 11h12.17l-5.59-5.59L12 4l8 8-8 8-1.41-1.41L16.17 13H4z',
  add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  check: 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
  clock: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z',
  alarm: 'M22 5.72 17.4 1.86l-1.29 1.53 4.6 3.86zM7.88 3.39 6.6 1.86 2 5.71l1.29 1.53zM12.5 8H11v6l4.75 2.85.75-1.23-4-2.37zM12 4a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 16a7 7 0 1 1 0-14 7 7 0 0 1 0 14z',
  assign: 'M19 3h-4.18C14.4 1.84 13.3 1 12 1s-2.4.84-2.82 2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm-7 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2zm0 4a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm6 12H6v-1.4c0-2 4-3.1 6-3.1s6 1.1 6 3.1V19z',
  radio: 'M3.24 6.15C2.51 6.43 2 7.17 2 8v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8c0-1.11-.89-2-2-2H8.3l8.26-3.34L15.88 1 3.24 6.15zM7 20a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm13-8h-2v-2h-2v2H4V8h16v4z',
  done: 'M22 5.18 10.59 16.6l-4.24-4.24 1.41-1.41 2.83 2.83 10-10L22 5.18zM19.79 10.22A8 8 0 1 1 12 4c1.57 0 3.04.46 4.28 1.25l1.44-1.44A9.9 9.9 0 0 0 12 2a10 10 0 1 0 9.64 7.33l-1.85 1.89z',
  cancel: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm5 13.59L15.59 17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z',
  pin: 'M16 9V4h1V2H7v2h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z',
  all: 'M18 7l-1.41-1.41-6.34 6.34 1.41 1.41L18 7zm4.24-1.41L11.66 16.17 7.48 12l-1.41 1.41L11.66 19l12-12-1.42-1.41zM.41 13.41 6 19l1.41-1.41L1.83 12 .41 13.41z',
  logout: 'M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8v-2H4V5z',
  edit: 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z',
  users: 'M16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm-8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5C15 14.17 10.33 13 8 13zm8 0c-.29 0-.62.02-.97.05C16.19 13.89 17 15.02 17 16.5V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z',
  audio: 'M12 3a9 9 0 0 0-9 9v7a2 2 0 0 0 2 2h3v-8H5v-1a7 7 0 0 1 14 0v1h-3v8h3a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9z',
  play: 'M8 5v14l11-7z',
  doc: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z',
  upload: 'M9 16h6v-6h4l-7-7-7 7h4v6zm-4 2h14v2H5z',
  download: 'M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z',
  print: 'M19 8H5a3 3 0 0 0-3 3v6h4v4h12v-4h4v-6a3 3 0 0 0-3-3zm-3 11H8v-5h8v5zm3-7a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm-1-9H6v4h12V3z',
  report: 'M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM9 17H7v-7h2v7zm4 0h-2V7h2v10zm4 0h-2v-4h2v4z',
  table: 'M10 10.02h5V21h-5zM17 21h3a2 2 0 0 0 2-2v-9h-5v11zm3-18H5a2 2 0 0 0-2 2v3h19V5a2 2 0 0 0-2-2zM3 19a2 2 0 0 0 2 2h3V10H3v9z',
  phone: 'M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z',
  sun: 'M6.76 4.84 4.96 3.05 3.55 4.46l1.79 1.79 1.42-1.41zM1 10.5h3v2H1zM11 .55h2V3.5h-2zm8.04 2.495 1.408 1.407-1.79 1.79-1.407-1.408zM17.24 18.16l1.79 1.8 1.41-1.41-1.8-1.79zM20 10.5h3v2h-3zm-8-5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zm-1 16.95h2V19.5h-2zm-7.45-3.91 1.41 1.41 1.79-1.8-1.41-1.41z',
};
const ic = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[n] || ICONS.bell}"/></svg>`;
