// ===== الشاشات والتنقل =====
'use strict';

const App = {
  ready: false,
  me: null,
  people: [],
  notifs: [],
  tab: 'month',
  month: (() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); })(),
  studio: 0,          // فلتر الشهر: 0 = الكل
  monthData: [],
  monthLoading: true,
  week: null,         // { days, studio, data, loading }
  tasks: null,
  ntab: 'imp',
  sheetId: null,
  pendingOpen: null,
  stack: [],          // صفحات فوق التبويب (أسبوع، نموذج، مستخدمين)
  timer: null,
};

// ---------- أدوات الواجهة ----------
function toast(msg, title, err) {
  const box = $('#toast');
  const el = document.createElement('div');
  el.className = 'tst' + (err ? ' err' : '');
  el.innerHTML = (title ? `<b>${esc(title)}</b>` : '') + esc(msg);
  box.appendChild(el);
  setTimeout(() => el.remove(), title ? 6000 : 3500);
}

let dlgClose = null;
function dialog({ title, text, input, ok = 'نعم', cancel = 'رجوع' }) {
  return new Promise((resolve) => {
    const bg = document.createElement('div');
    bg.className = 'dlg-bg';
    bg.innerHTML = `<div class="dlg"><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}
      ${input ? `<textarea class="inp" id="dlgIn" placeholder="${esc(input.ph || '')}">${esc(input.value || '')}</textarea>` : ''}
      <div class="acts"><button data-r="0">${esc(cancel)}</button><button data-r="1">${esc(ok)}</button></div></div>`;
    document.body.appendChild(bg);
    const done = (v) => { bg.remove(); dlgClose = null; resolve(v); };
    dlgClose = () => done(null);
    bg.addEventListener('click', (e) => {
      const r = e.target.closest('[data-r]');
      if (r) done(r.dataset.r === '1' ? (input ? $('#dlgIn').value.trim() : true) : null);
      else if (e.target === bg) done(null);
    });
    if (input) setTimeout(() => $('#dlgIn')?.focus(), 50);
  });
}

function applyTheme() {
  const t = S.theme || 'auto';
  const h = new Date().getHours();
  const dark = t === 'dark' || (t === 'auto' && (h >= 19 || h < 6));
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

const canBook = () => !!App.me && BOOK_ROLES.includes(App.me.role);
const isCC = () => !!App.me && App.me.role === 'control_coordinator';
const isCtrlAny = () => !!App.me && CTRL_ROLES.includes(App.me.role);
const canReport = () => !!App.me && (canBook() || App.me.role === 'observer' || App.me.is_admin);
const controls = () => App.people.filter((p) => p.active !== false && CTRL_ROLES.includes(p.role));
const presenters = () => App.people.filter((p) => p.active !== false && PRESENTER_ROLES.includes(p.role));

// ---------- المسودات: البيانات المكتوبة ما بتضيع إذا طلع المستخدم من الصفحة ----------
const DRAFT = {
  get(k) { try { const d = JSON.parse(localStorage.getItem('draft:' + k) || 'null'); if (d && Date.now() - d.t < 864e5) return d.v; } catch (e) {} return null; },
  set(k, v) { try { localStorage.setItem('draft:' + k, JSON.stringify({ t: Date.now(), v })); } catch (e) {} },
  del(k) { try { localStorage.removeItem('draft:' + k); } catch (e) {} },
};
const DKEYS = ['entity', 'prog', 'title', 'episode', 'guest', 'phone', 'notes'];

// ---------- حقول جهة الحجز حسب القسم ----------
function deptList(entity) { const k = deptKind(entity); return k === 'prog' ? PROGRAMS : k === 'news' ? NEWS_ITEMS : []; }
function initProg(st) { const L = deptList(st.entity); st.prog = L.includes(st.title) ? st.title : st.title ? OTHER : ''; }
/** st: حالة النموذج — px: بادئة معرفات الحقول — dis: الحقول مقفولة (بيانات طلب) */
function deptFieldsHtml(st, px, dis) {
  const d = dis ? 'disabled' : '';
  const k = deptKind(st.entity);
  const legacy = st.entity && !k;   // جهة قديمة مكتوبة نصاً قبل تحديد الأقسام
  let h = `<div class="fld"><label>جهة الحجز *</label><select class="inp" id="${px}Ent" ${d}><option value="">— اختر القسم —</option>
    ${DEPTS.map((x) => `<option ${st.entity === x.v ? 'selected' : ''}>${x.v}</option>`).join('')}
    ${legacy ? `<option selected>${esc(st.entity)}</option>` : ''}</select></div>`;
  if (!st.entity) return h;
  const listFld = (label, list, otherLbl, txtLbl, ph) => {
    if (!list.length) return `<div class="fld"><label>${txtLbl}</label><input class="inp" id="${px}Title" ${d} value="${esc(st.title)}" placeholder="${ph}"></div>`;
    return `<div class="fld"><label>${label}</label><select class="inp" id="${px}Prog" ${d}><option value="">— اختر —</option>
      ${list.map((x) => `<option ${st.prog === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}
      <option value="${OTHER}" ${st.prog === OTHER ? 'selected' : ''}>${otherLbl}</option></select></div>`
      + (st.prog === OTHER ? `<div class="fld"><label>${txtLbl}</label><input class="inp" id="${px}Title" ${d} value="${esc(st.title)}" placeholder="${ph}"></div>` : '');
  };
  if (k === 'prog' || legacy) {
    h += listFld('اسم البرنامج *', PROGRAMS, 'برنامج آخر', 'اسم البرنامج *', 'اكتب اسم البرنامج')
      + `<div class="fld"><label>اسم الحلقة</label><input class="inp" id="${px}Epi" ${d} value="${esc(st.episode)}"></div>
      <div class="fld"><div class="row2">
        <div><label>اسم الضيف</label><input class="inp" id="${px}Guest" ${d} value="${esc(st.guest)}" placeholder="لا يحتاج"></div>
        <div><label>رقم تواصل الضيف</label><input class="inp" id="${px}Phone" ${d} type="tel" dir="ltr" value="${esc(st.phone)}"></div>
      </div></div>`;
  } else if (k === 'news') {
    h += listFld('المادة الإخبارية', NEWS_ITEMS, 'مادة أخرى', 'اسم المادة (اختياري)', 'مثال: نشرة الثانية ظهراً');
  } else {
    h += `<div class="fld"><label>اسم المادة (اختياري)</label><input class="inp" id="${px}Title" ${d} value="${esc(st.title)}" placeholder="${k === 'anthem' ? 'مثال: اسم النشيد' : 'مثال: فاصل، إعلان، ومضة'}"></div>`;
  }
  return h;
}
/** قراءة حقول الجهة من الصفحة إلى الحالة */
function deptRead(st, px, el) {
  const g = (id) => $('#' + px + id, el);
  const ent = g('Ent'); if (!ent) return;
  if (ent.value !== st.entity) {   // تغيّر القسم ← تفريغ الحقول اللي ما بتخصه
    st.entity = ent.value; st.prog = ''; st.title = ''; st.episode = ''; st.guest = ''; st.phone = '';
    return;
  }
  const pr = g('Prog');
  if (pr && pr.value !== st.prog) { st.prog = pr.value; st.title = pr.value === OTHER ? '' : pr.value; }
  else if (pr && pr.value !== OTHER) st.title = pr.value;
  else st.title = g('Title') ? g('Title').value : (pr ? '' : st.title);
  const k = deptKind(st.entity);
  if (k === 'prog' || (st.entity && !k)) {
    st.episode = g('Epi')?.value || ''; st.guest = g('Guest')?.value || ''; st.phone = g('Phone')?.value || '';
  } else { st.episode = ''; st.guest = ''; st.phone = ''; }
}
/** التحقق من حقول الجهة؛ بيرجع رسالة خطأ أو '' */
function deptCheck(st) {
  if (!st.entity) return 'اختر جهة الحجز';
  const k = deptKind(st.entity);
  if ((k === 'prog' || (!k)) && !String(st.title || '').trim()) return 'اختر اسم البرنامج أو اكتبه';
  return '';
}
const bookers = () => App.people.filter((p) => p.active !== false && BOOK_ROLES.includes(p.role));
const canRequest = () => !!App.me && (App.me.is_admin || canBook());

// ---------- البداية ----------
async function boot() {
  applyTheme();
  if (N && N.setServer) N.setServer(CFG.SB_URL, CFG.SB_KEY);
  if (!CFG.SB_URL || CFG.SB_URL.includes('YOUR-PROJECT')) {
    $('#view').innerHTML = `<div class="page login"><div class="in"><img class="lg" src="img/logo_v.png">
      <p class="center" style="line-height:1.9">لم يُضبط عنوان الخادم بعد.<br>املأ SB_URL و SB_KEY في ملف config.js</p></div></div>`;
    $('#nav').hidden = true;
    return;
  }
  if (!inTG) return renderOpenFromBot();
  try {
    TGA.ready(); TGA.expand();
    TGA.setHeaderColor?.('#002623'); TGA.setBackgroundColor?.('#F1F2F2'); TGA.setBottomBarColor?.('#002623');
    TGA.disableVerticalSwipes?.();
    TGA.BackButton?.onClick(() => window.__back());
  } catch (e) {}
  const tgId = TGA.initDataUnsafe?.user?.id;
  const s = API.sess();
  if (!s || s.tg_id !== tgId) {
    $('#nav').hidden = true;
    $('#view').innerHTML = '<div class="page login"><div class="in"><img class="lg" src="img/logo_v.png"><div class="spin"></div><p class="center tag">جارٍ الدخول بحساب تلغرام...</p></div></div>';
    try { await API.tgLogin(); }
    catch (e) {
      $('#view').innerHTML = `<div class="page login"><div class="in"><img class="lg" src="img/logo_v.png">
        <p class="center" style="line-height:1.9;white-space:pre-line">تعذّر الدخول: ${esc(errText(e))}</p><button class="btn gold" data-a="retry">إعادة المحاولة</button></div></div>`;
      return;
    }
  }
  const bq = new URLSearchParams(location.search).get('b');
  if (bq && /^[0-9a-f-]{36}$/i.test(bq)) App.pendingOpen = bq;
  const rq = new URLSearchParams(location.search).get('r');
  if (rq && /^[0-9a-f-]{36}$/i.test(rq)) App.pendingReq = rq;
  await start();
}

function renderOpenFromBot() {
  $('#nav').hidden = true;
  $('#view').innerHTML = `<div class="page login"><div class="in"><img class="lg" src="img/logo_v.png">
    <div class="tag">هنا صوت الجيش العربي السوري</div><div class="ln"></div>
    <p class="center" style="line-height:1.9">هذا التطبيق يعمل من داخل تلغرام.<br>افتح البوت واضغط «فتح التطبيق»</p>
    <a class="btn gold" style="text-decoration:none" href="https://t.me/Radio_sy_Bot">فتح @Radio_sy_Bot</a></div></div>`;
}

async function start() {
  $('#nav').hidden = true;
  $('#view').innerHTML = '<div class="page login"><div class="in"><img class="lg" src="img/logo_v.png"><div class="spin"></div></div></div>';
  try {
    await loadPeople();
    if (!App.me) throw { message: 'لم يُعثر على ملف الحساب' };
  } catch (e) {
    if (e.noauth) return renderLogin();
    $('#view').innerHTML = `<div class="page"><div class="empty">${ic('cancel')}${esc(errText(e))}<br><br>
      <button class="btn" data-a="retry">إعادة المحاولة</button><button class="btn txt" data-a="logout">تسجيل الخروج</button></div></div>`;
    return;
  }
  App.ready = true;
  $('#nav').hidden = false;
  renderNav();
  showTab(App.tab);
  pollNotifs(true);
  clearInterval(App.timer);
  App.timer = setInterval(() => { if (!document.hidden) tick(); }, CFG.POLL_SEC * 1000);
  if (N && !S.askedNotif) { S.askedNotif = 1; save(); N.notifPerm(); }
  if (App.pendingOpen) { const id = App.pendingOpen; App.pendingOpen = null; openBooking(id); }
  else if (App.pendingReq) { const id = App.pendingReq; App.pendingReq = null; openRequest(id); }
}

async function loadPeople() {
  const list = await API.profiles();
  App.people = list;
  App.me = list.find((p) => p.id === API.uid) || null;
}

let tickN = 0;
async function tick() {
  applyTheme();
  await pollNotifs(false);
  if (++tickN % 9 === 0) loadPeople().then(() => App.tab === 'me' && showTab('me')).catch(() => {});
}

/** بيجيب الإشعارات؛ الجديد منها بيطلع كرسالة وبيحدّث الشاشة الحالية */
async function pollNotifs(first) {
  let list;
  try { list = await API.notifications(); }
  catch (e) {
    if (e.noauth) { if (inTG) { API.tgLogin().catch(() => {}); } else logout(true); }
    return;
  }
  const known = new Set(App.notifs.map((n) => n.id));
  const fresh = first ? [] : list.filter((n) => !known.has(n.id) && !n.read);
  App.notifs = list;
  renderNav();
  if (App.tab === 'notif') renderNotifs();
  const maxT = list.reduce((m, n) => Math.max(m, n.at.getTime()), 0);
  if (N && N.setLastShown) N.setLastShown(String(first ? Math.max(maxT, Date.now() - 60000) : maxT));
  if (fresh.length) {
    fresh.slice(0, 2).forEach((n) => toast(n.body, n.title));
    refreshViews();
  } else if (!first) {
    refreshViews(true);
  }
}

/** إعادة تحميل البيانات المعروضة (quiet = بلا مؤشر تحميل) */
function refreshViews(quiet) {
  if (App.tab === 'month') loadMonth(quiet);
  if (App.tab === 'tasks') loadTasks(quiet);
  if (App.tab === 'report' && !quiet) loadReport();
  if (App.week) loadWeek(quiet);
  if (App.sheetId) loadSheet(App.sheetId, true);
}

// ---------- الدخول ----------
let signup = false;
function renderLogin() {
  App.ready = false;
  $('#nav').hidden = true;
  $('#view').innerHTML = `<div class="page login"><div class="in">
    <img class="lg" src="img/logo_v.png">
    <div class="tag">هنا صوت الجيش العربي السوري</div><div class="ln"></div>
    <div class="card"><h2>${signup ? 'إنشاء حساب جديد' : 'نظام حجز الاستديوهات'}</h2>
      ${signup ? '<div class="fld"><label>الاسم الكامل</label><input class="inp" id="lgName" autocomplete="name"></div>' : ''}
      <div class="fld"><label>البريد الإلكتروني</label><input class="inp" id="lgMail" type="email" dir="ltr" autocomplete="email" value="${esc(S.lastMail || '')}"></div>
      <div class="fld"><label>كلمة المرور</label><input class="inp" id="lgPass" type="password" dir="ltr" autocomplete="current-password"></div>
      <button class="btn" id="lgBtn" data-a="doLogin">${signup ? 'إنشاء الحساب' : 'تسجيل الدخول'}</button>
      <button class="link" data-a="toggleSignup">${signup ? 'لديّ حساب — تسجيل الدخول' : 'ليس لديّ حساب — إنشاء حساب'}</button>
      ${signup ? '<p class="muted center" style="margin:0 .9rem .6rem">يُنشأ الحساب بصفة «مقدم»، ويحدد مدير النظام صلاحيتك.</p>' : ''}
    </div></div></div>`;
}

async function doLogin() {
  const mail = $('#lgMail').value.trim(), pass = $('#lgPass').value;
  const name = signup ? $('#lgName').value.trim() : '';
  if (!mail.includes('@')) return toast('أدخل بريداً صحيحاً', null, true);
  if (pass.length < 6) return toast('كلمة المرور 6 أحرف على الأقل', null, true);
  if (signup && name.length < 3) return toast('أدخل الاسم الكامل', null, true);
  const b = $('#lgBtn'); b.disabled = true; b.textContent = 'لحظة...';
  try {
    if (signup) {
      const ok = await API.signup(mail, pass, name);
      if (!ok) { toast('تم إنشاء الحساب. فعّله من بريدك ثم سجّل الدخول.'); signup = false; return renderLogin(); }
    } else {
      await API.login(mail, pass);
    }
    S.lastMail = mail; save();
    if (N && N.setLastShown) N.setLastShown(String(Date.now()));
    await start();
  } catch (e) {
    toast(errText(e), null, true);
    b.disabled = false; b.textContent = signup ? 'إنشاء الحساب' : 'تسجيل الدخول';
  }
}

function logout(expired) {
  clearInterval(App.timer);
  API.logout();
  Object.assign(App, { ready: false, me: null, notifs: [], stack: [], week: null, tasks: null, sheetId: null, tab: 'month' });
  closeSheet();
  $('#toast').innerHTML = '';
  if (expired) toast('انتهت الجلسة، سجّل الدخول من جديد', null, true);
  renderLogin();
}

// ---------- التبويبات ----------
function TABS() {
  const pub = App.me?.role === 'publisher';
  return [['month', 'cal', 'الجدول'], App.me?.role === 'observer' ? null : ['tasks', pub ? 'audio' : 'task', pub ? 'النشر' : 'مهامي'],
    canReport() ? ['report', 'report', 'التقارير'] : null, ['notif', 'bell', 'الإشعارات'], ['me', 'person', 'حسابي']].filter(Boolean);
}
function renderNav() {
  const un = App.notifs.filter((n) => !n.read).length;
  $('#nav').innerHTML = TABS().map(([k, i, t]) => `<button class="${App.tab === k ? 'on' : ''}" data-a="tab" data-t="${k}">
    ${ic(i)}${k === 'notif' && un ? `<span class="bdg">${un > 99 ? '99+' : un}</span>` : ''}<span>${t}</span></button>`).join('');
}

function showTab(t) {
  App.tab = t;
  App.stack.forEach((p) => p.el.remove());
  App.stack = [];
  App.week = null;
  renderNav();
  $('#view').innerHTML = '<div class="page" id="tabPage"></div>';
  if (t === 'month') { renderMonth(); loadMonth(); }
  if (t === 'tasks') { renderTasks(); loadTasks(); }
  if (t === 'notif') renderNotifs();
  if (t === 'me') renderMe();
  if (t === 'report') { renderReport(); loadReport(); }
}

/** صفحة فوق التبويب الحالي */
function pushPage(html, cls = 'slide', onClose) {
  const el = document.createElement('div');
  el.className = 'page ' + cls;
  el.innerHTML = html;
  $('#view').appendChild(el);
  App.stack.push({ el, onClose });
  return el;
}
function popPage() {
  const p = App.stack.pop();
  if (!p) return false;
  p.el.remove();
  if (p.onClose) p.onClose();
  return true;
}

// ---------- الشهر ----------
function renderMonth() {
  const el = $('#tabPage'); if (!el) return;
  const y = App.month.getFullYear(), m = App.month.getMonth(), now = new Date();
  const weeks = D.monthWeeks(y, m);
  const count = (d) => App.monthData.filter((b) => D.same(b.start, d)).length;
  const mine = App.monthData.filter((b) => b.live && D.same(b.start, now) && b.involves(App.me.id));
  el.innerHTML = `
    <div class="hdr"><img class="logo" src="img/logo_h_dark.png">
      <div class="mnav">
        <button class="ib" data-a="mShift" data-n="-1" aria-label="الشهر السابق">${ic('prev')}</button>
        <div class="t"><div class="m">${AR_MONTHS[m]}</div><div class="y">${y} • الشهر ${m + 1}</div></div>
        <button class="ib" data-a="mShift" data-n="1" aria-label="الشهر التالي">${ic('next')}</button>
      </div></div>
    <div class="scroll">
      <div class="seg">${[[0, 'الكل'], [1, 'الاستديو 1'], [2, 'الاستديو 2']].map(([v, t]) =>
        `<button class="${App.studio === v ? 'on' : ''}" data-a="mStudio" data-v="${v}">${t}</button>`).join('')}</div>
      ${mine.length ? `<div class="today-ban" data-a="open" data-id="${mine[0].id}">${ic('alarm')}
        <span>لديك اليوم ${mine.length === 1 ? 'تسجيل واحد' : mine.length + ' تسجيلات'} — ${D.hm(mine[0].start)} في ${esc(mine[0].studio)} لصالح ${esc(mine[0].entity)}</span></div>` : ''}
      <div class="wdays">${weeks[0].map((d) => `<div>${D.day(d)}</div>`).join('')}</div>
      ${App.monthLoading ? '<div class="prog"></div>' : ''}
      <div class="weeks">${weeks.map((w, i) => {
        const cur = w.some((d) => D.same(d, now));
        const tot = w.reduce((s, d) => s + count(d), 0);
        return `<div class="wk ${cur ? 'cur' : ''}" data-a="openWeek" data-i="${i}">
          <div class="top"><span class="lbl">الأسبوع ${i + 1}</span>${cur ? '<span class="badge">الأسبوع الحالي</span>' : ''}
            <span class="cnt">${tot ? tot + ' حجز' : 'لا حجوزات'}</span></div>
          <div class="days">${w.map((d) => {
            const c = Math.min(count(d), 3);
            return `<div class="d ${d.getMonth() !== m ? 'out' : ''} ${D.same(d, now) ? 'today' : ''}">
              <div class="n">${d.getDate()}</div><div class="dots">${'<i></i>'.repeat(c)}</div></div>`;
          }).join('')}</div></div>`;
      }).join('')}</div>
    </div>`;
}

async function loadMonth(quiet) {
  const weeks = D.monthWeeks(App.month.getFullYear(), App.month.getMonth());
  const from = weeks[0][0], to = D.add(weeks[weeks.length - 1][6], 1);
  const key = `${App.month.getTime()}-${App.studio}`;
  if (!quiet) { App.monthLoading = true; renderMonth(); }
  try {
    const data = await API.bookings(from, to, App.studio || null);
    if (key !== `${App.month.getTime()}-${App.studio}`) return;
    App.monthData = data;
  } catch (e) { if (!quiet) toast(errText(e), null, true); }
  App.monthLoading = false;
  if (App.tab === 'month') renderMonth();
}

// ---------- الأسبوع المكبّر ----------
function openWeek(i, el) {
  const weeks = D.monthWeeks(App.month.getFullYear(), App.month.getMonth());
  const r = el.getBoundingClientRect();
  App.week = { days: weeks[i], studio: App.studio || 1, data: [], loading: true };
  const page = pushPage('', 'grow', () => { App.week = null; });
  page.style.transformOrigin = `50% ${r.top + r.height / 2}px`;
  App.week.el = page;
  renderWeek();
  loadWeek();
  setTimeout(() => {
    const sc = page.querySelector('.scroll'); const now = new Date();
    if (sc && App.week && App.week.days.some((d) => D.same(d, now))) {
      const hh = parseFloat(getComputedStyle(document.documentElement).fontSize) * 3.6;
      sc.scrollTop = Math.max(0, (now.getHours() - CFG.START_H - 1) * hh);
    }
  }, 60);
}

function renderWeek() {
  const W = App.week; if (!W) return;
  const { days } = W, now = new Date(), H = CFG.END_H - CFG.START_H;
  const f = days[0], l = days[6];
  const title = f.getMonth() === l.getMonth()
    ? `${f.getDate()} – ${l.getDate()} ${AR_MONTHS[f.getMonth()]}`
    : `${f.getDate()} ${AR_MONTHS[f.getMonth()]} – ${l.getDate()} ${AR_MONTHS[l.getMonth()]}`;
  const cw = 100 / 7;
  let cells = '';
  days.forEach((d, di) => {
    const td = D.same(d, now);
    for (let h = 0; h < H; h++) {
      const past = new Date(d.getFullYear(), d.getMonth(), d.getDate(), CFG.START_H + h + 1) < now;
      cells += `<div class="cell ${past ? 'past' : td ? 'td' : ''}" style="right:${di * cw}%;width:${cw}%;top:calc(var(--hourH)*${h});height:var(--hourH)" data-a="cell" data-d="${di}" data-h="${h}"></div>`;
    }
  });
  let blocks = '';
  W.data.forEach((b) => {
    const di = days.findIndex((d) => D.same(d, b.start)); if (di < 0) return;
    const ds = new Date(b.start.getFullYear(), b.start.getMonth(), b.start.getDate(), CFG.START_H);
    const de = new Date(b.start.getFullYear(), b.start.getMonth(), b.start.getDate(), CFG.END_H);
    const s = b.start < ds ? ds : b.start, e = b.end > de ? de : b.end;
    if (e <= s) return;
    const top = (s - ds) / 3600000, hgt = Math.max((e - s) / 3600000, 0.42);
    const cls = b.state === 'wait' ? 's' + b.studioId : b.state;
    blocks += `<div class="blk ${cls}" style="right:calc(${di * cw}% + 2px);width:calc(${cw}% - 4px);top:calc(var(--hourH)*${top} + 1px);height:calc(var(--hourH)*${hgt} - 2px)" data-a="open" data-id="${b.id}">
      ${b.isDone ? ic('check') : ''}${D.hm(b.start)}<b>${esc(b.entity)}</b></div>`;
  });
  const ti = days.findIndex((d) => D.same(d, now));
  const nowLine = ti >= 0 && now.getHours() >= CFG.START_H
    ? `<div class="now" style="right:${ti * cw}%;width:${cw}%;top:calc(var(--hourH)*${now.getHours() - CFG.START_H + now.getMinutes() / 60})"></div>` : '';

  const sc = W.el.querySelector('.scroll'); const keep = sc ? sc.scrollTop : 0;
  W.el.innerHTML = `
    <div class="bar"><button class="ib" data-a="back">${ic('back')}</button><h1>أسبوع ${title}</h1><span class="sp"></span></div>
    <div class="whead"><div></div>${days.map((d) => `<div class="${D.same(d, now) ? 'today' : ''}"><div class="dn">${D.day(d)}</div><div class="dd">${d.getDate()}</div></div>`).join('')}</div>
    <div class="seg">${[[1, 'الاستديو الأول'], [2, 'الاستديو الثاني']].map(([v, t]) =>
      `<button class="${W.studio === v ? 'on' : ''}" data-a="wStudio" data-v="${v}">${ic('mic')} ${t}</button>`).join('')}</div>
    ${W.loading ? '<div class="prog"></div>' : '<div style="height:2px"></div>'}
    <div class="scroll"><div class="grid">
      <div class="hours">${Array.from({ length: H }, (_, i) => `<div>${two((CFG.START_H + i) % 24)}:00</div>`).join('')}</div>
      <div class="cols" style="height:calc(var(--hourH)*${H})">${cells}${nowLine}${blocks}</div>
    </div></div>
    ${canBook() ? `<button class="fab" data-a="fab">${ic('add')} حجز جديد</button>` : ''}`;
  if (keep) W.el.querySelector('.scroll').scrollTop = keep;
}

async function loadWeek(quiet) {
  const W = App.week; if (!W) return;
  if (!quiet) { W.loading = true; renderWeek(); }
  try {
    const data = await API.bookings(W.days[0], D.add(W.days[6], 1), W.studio);
    if (App.week !== W) return;
    W.data = data;
  } catch (e) { if (!quiet) toast(errText(e), null, true); }
  W.loading = false;
  if (App.week === W) renderWeek();
}

function cellTap(di, h) {
  if (!canBook()) return toast('الحجز متاح للمنسقين فقط');
  const d = App.week.days[di];
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), CFG.START_H + h);
  if (start.getTime() + 3600000 < Date.now()) return toast('لا يمكن الحجز في وقت مضى', null, true);
  openForm(start, App.week.studio, null, true);
}

// ---------- نموذج الحجز ----------
let F = null;
function openForm(start, studio, req, keepSlot) {
  const st = start < new Date() ? new Date(Math.ceil(Date.now() / 900000) * 900000) : start;
  F = {
    studio, date: `${st.getFullYear()}-${two(st.getMonth() + 1)}-${two(st.getDate())}`,
    fh: st.getHours(), fm: st.getMinutes() - (st.getMinutes() % 15), th: (st.getHours() + 1) % 24, tm: st.getMinutes() - (st.getMinutes() % 15),
    control: isCC() ? App.me.id : '', pres: new Set(), entity: '', title: '', notes: '', busy: false,
    episode: '', guest: '', phone: '', file: null, req: req || null, prog: '',
  };
  if (req) Object.assign(F, { entity: req.entity || '', title: req.title || '', episode: req.episode || '', guest: req.guestName || '', phone: req.guestPhone || '', notes: req.notes || '' });
  initProg(F);
  F.key = req ? 'req:' + req.id : 'book';
  const d = DRAFT.get(F.key);
  if (d) {
    const slot = ['studio', 'date', 'fh', 'fm', 'th', 'tm'];
    for (const k of Object.keys(d)) {
      if (k === 'pres') F.pres = new Set(d.pres || []);
      else if (keepSlot && slot.includes(k)) continue;
      else if (req && DKEYS.includes(k) && k !== 'notes') continue;
      else F[k] = d[k];
    }
    F.restored = true;
  }
  F.el = pushPage('', 'slide', () => { F = null; });
  renderForm();
}

function fDates() {
  const [y, m, d] = F.date.split('-').map(Number);
  const s = new Date(y, m - 1, d, F.fh, F.fm);
  let e = new Date(y, m - 1, d, F.th, F.tm);
  if (F.th === 0 && F.tm === 0) e = new Date(y, m - 1, d + 1, 0, 0);
  return { s, e };
}

function renderForm() {
  if (!F) return;
  const { s, e } = fDates();
  const mins = (e - s) / 60000;
  const hOpts = (sel) => Array.from({ length: 24 }, (_, i) => `<option value="${i}" ${i === sel ? 'selected' : ''}>${two(i)}</option>`).join('');
  const mOpts = (sel) => [0, 15, 30, 45].map((i) => `<option value="${i}" ${i === sel ? 'selected' : ''}>${two(i)}</option>`).join('');
  const pr = presenters();
  F.el.innerHTML = `
    <div class="bar"><button class="ib" data-a="back">${ic('back')}</button><h1>${F.req ? 'تحديد موعد الطلب' : 'حجز استديو'}</h1><span class="sp"></span></div>
    <div class="scroll">
      ${F.req ? `<div class="reqban">${ic('assign')}<div><b>طلب #${F.req.code} من ${esc(F.req.creator)}</b><div class="muted">حدّد الاستديو والموعد والكونترول والمذيعين${F.req.scriptName ? ' — السكربت مرفق وسيصلهم تلقائياً' : ''}</div></div></div>` : ''}
      ${F.restored ? `<div class="draftban">${ic('edit')}<span>تمت استعادة البيانات التي أدخلتها سابقاً ولم تُحفظ.</span><button class="chip" data-a="fClear">تفريغ</button></div>` : ''}
      <div class="sec">${ic('cal')} الاستديو والموعد</div>
      <div class="seg" style="margin-top:0">${[[1, 'الاستديو الأول'], [2, 'الاستديو الثاني']].map(([v, t]) =>
        `<button class="${F.studio === v ? 'on' : ''}" data-a="fStudio" data-v="${v}">${t}</button>`).join('')}</div>
      <div class="fld" style="margin-top:.6rem"><label>التاريخ — ${D.day(s)} ${D.dmy(s)}</label>
        <input class="inp" type="date" id="fDate" value="${F.date}" min="${new Date().toISOString().slice(0, 10)}"></div>
      <div class="fld"><div class="row2">
        <div><label>من الساعة</label><div class="tsel"><select class="inp" id="fFh">${hOpts(F.fh)}</select>:<select class="inp" id="fFm">${mOpts(F.fm)}</select></div></div>
        <div><label>إلى الساعة</label><div class="tsel"><select class="inp" id="fTh">${hOpts(F.th)}</select>:<select class="inp" id="fTm">${mOpts(F.tm)}</select></div></div>
      </div></div>
      <div class="dur ${mins > 0 ? '' : 'err'}">${mins > 0 ? `المدة: ${Math.floor(mins / 60)} ساعة${mins % 60 ? ` و ${mins % 60} دقيقة` : ''}` : 'وقت النهاية يجب أن يكون بعد البداية'}</div>

      <div class="sec">${ic('edit')} بيانات الحجز</div>
      ${deptFieldsHtml(F, 'f', !!F.req)}

      <div class="sec">${ic('radio')} الكنترول</div>
      <div class="fld"><select class="inp" id="fCtrl"><option value="">— بدون تحديد —</option>
        ${controls().map((p) => `<option value="${p.id}" ${F.control === p.id ? 'selected' : ''}>${esc(p.full_name)}</option>`).join('')}</select></div>

      <div class="sec">${ic('mic')} المذيعون (${F.pres.size})</div>
      <div class="chips">${pr.length ? pr.map((p) => `<button class="chip ${F.pres.has(p.id) ? 'on' : ''}" data-a="fPres" data-id="${p.id}">${F.pres.has(p.id) ? '✓ ' : ''}${esc(p.full_name)}</button>`).join('')
        : '<span class="muted">لا يوجد مقدمون مسجّلون بعد</span>'}</div>

      ${F.req ? '' : `<div class="sec">${ic('doc')} سكربت الحلقة (Word)</div>
      <p class="muted" style="margin:0 .9rem .4rem">بعد تأكيد الحجز يمكنك إرسال السكربت إلى البوت مباشرة، أو لاحقاً من تفاصيل الحجز.</p>`}

      <div class="sec">${ic('edit')} ملاحظات</div>
      <div class="fld"><textarea class="inp" id="fNotes" placeholder="تفاصيل للكنترول والمذيعين (اختياري)">${esc(F.notes)}</textarea></div>
      <button class="btn gold" data-a="fSave" ${F.busy ? 'disabled' : ''}>${ic('check')} ${F.busy ? 'جارٍ الحجز...' : 'تأكيد الحجز وإرسال الإشعارات'}</button>
      <div style="height:2rem"></div>
    </div>`;
}

/** قراءة الحقول قبل أي إعادة رسم كي لا يضيع ما كُتب */
function fRead() {
  if (!F || !$('#fEnt', F.el)) return;
  deptRead(F, 'f', F.el);
  F.notes = $('#fNotes', F.el).value;
  F.control = $('#fCtrl', F.el).value;
  F.date = $('#fDate', F.el).value || F.date;
  F.fh = +$('#fFh', F.el).value; F.fm = +$('#fFm', F.el).value; F.th = +$('#fTh', F.el).value; F.tm = +$('#fTm', F.el).value;
}

function draftSave() {
  if (F && F.el.isConnected) {
    fRead();
    const v = { studio: F.studio, date: F.date, fh: F.fh, fm: F.fm, th: F.th, tm: F.tm, control: F.control, pres: [...F.pres] };
    DKEYS.forEach((k) => { v[k] = F[k]; });
    DRAFT.set(F.key, v);
  }
  if (RQ && RQ.el.isConnected) {
    rqRead();
    const v = { assignee: RQ.assignee }; DKEYS.forEach((k) => { v[k] = RQ[k]; });
    DRAFT.set('rq', v);
  }
}

async function fSave() {
  fRead();
  const { s, e } = fDates();
  const de = F.req ? '' : deptCheck(F);
  if (de) return toast(de, null, true);
  if (e <= s) return toast('وقت النهاية يجب أن يكون بعد وقت البداية', null, true);
  if (s.getTime() < Date.now() - 5 * 60000) return toast('لا يمكن الحجز في وقت مضى', null, true);
  if (!F.pres.size && !(await dialog({ title: 'بدون مذيع؟', text: 'لم تحدد أي مذيع لهذا الحجز. متابعة؟', ok: 'متابعة' }))) return;
  F.busy = true; renderForm();
  if (F.req) return fSaveReq(s, e);
  const key = F.key;
  try {
    const id = await API.rpc('create_booking', {
      p_studio: F.studio, p_start: s.toISOString(), p_end: e.toISOString(),
      p_entity: F.entity.trim(), p_title: F.title.trim() || null, p_notes: F.notes.trim() || null,
      p_control: F.control || null, p_presenters: [...F.pres],
      p_episode: F.episode.trim() || null, p_guest_name: F.guest.trim() || null, p_guest_phone: F.phone.trim() || null,
    });
    toast('تم الحجز وإرسال الإشعارات ✓');
    DRAFT.del(key);
    popPage();
    refreshViews();
    const nb = await API.booking(id).catch(() => null);
    if (await dialog({ title: `تم الحجز ✓ ${nb?.code ? '#' + nb.code : ''}`, text: 'هل تريد إرسال سكربت الحلقة (Word) إلى البوت الآن؟', ok: 'إرسال الآن', cancel: 'لاحقاً' })) {
      sendViaBot(id, 'script');
    }
  } catch (err) {
    if (F) { F.busy = false; renderForm(); }
    toast(errText(err), null, true);
  }
}

async function fSaveReq(s, e) {
  const req = F.req;
  try {
    const id = await API.rpc('schedule_request', {
      p_request: req.id, p_studio: F.studio, p_start: s.toISOString(), p_end: e.toISOString(),
      p_control: F.control || null, p_presenters: [...F.pres], p_notes: F.notes.trim() || null,
    });
    toast('تم تحديد الموعد وإرسال الإشعارات ✓');
    DRAFT.del('req:' + req.id);
    popPage(); refreshViews(); if (App.tab === 'tasks') loadTasks(true);
    if (!req.scriptName) {
      if (await dialog({ title: 'تم الحجز ✓', text: 'لم يُرفق سكربت بهذا الطلب. هل تريد إرسال السكربت إلى البوت الآن؟', ok: 'إرسال الآن', cancel: 'لاحقاً' })) sendViaBot(id, 'script');
    } else openBooking(id);
  } catch (err) {
    if (F) { F.busy = false; renderForm(); }
    toast(errText(err), null, true);
  }
}

// ---------- طلب حجز بدون موعد ----------
let RQ = null;
function openReqForm() {
  RQ = { assignee: '', entity: '', title: '', episode: '', guest: '', phone: '', notes: '', busy: false, prog: '' };
  const d = DRAFT.get('rq');
  if (d) { Object.assign(RQ, d); RQ.restored = true; }
  RQ.el = pushPage('', 'slide', () => { RQ = null; });
  renderReqForm();
}
function renderReqForm() {
  if (!RQ) return;
  const list = bookers().filter((p) => p.id !== App.me.id);
  RQ.el.innerHTML = `
    <div class="bar"><button class="ib" data-a="back">${ic('back')}</button><h1>طلب حجز بدون موعد</h1><span class="sp"></span></div>
    <div class="scroll">
      ${RQ.restored ? `<div class="draftban">${ic('edit')}<span>تمت استعادة البيانات التي أدخلتها سابقاً ولم تُرسل.</span><button class="chip" data-a="rqClear">تفريغ</button></div>` : ''}
      <p class="muted" style="margin:.8rem .9rem .2rem;line-height:1.8">سجّل بيانات الحلقة وأرسل السكربت، وسيصل إشعار إلى المنسق الذي تختاره ليحدد الاستديو والموعد والمذيع والكونترول.</p>
      <div class="sec">${ic('person')} المنسق المكلّف *</div>
      <div class="fld"><select class="inp" id="rqA"><option value="">— اختر المنسق —</option>
        ${list.map((p) => `<option value="${p.id}" ${RQ.assignee === p.id ? 'selected' : ''}>${esc(p.full_name)} — ${esc(ROLE[p.role] || p.role)}</option>`).join('')}</select></div>
      <div class="sec">${ic('edit')} بيانات الحلقة</div>
      ${deptFieldsHtml(RQ, 'rq', false)}
      <div class="sec">${ic('edit')} ملاحظات للمنسق</div>
      <div class="fld"><textarea class="inp" id="rqNotes" placeholder="مثال: يُفضّل قبل يوم الخميس، المذيع المقترح...">${esc(RQ.notes)}</textarea></div>
      <button class="btn gold" data-a="rqSave" ${RQ.busy ? 'disabled' : ''}>${ic('check')} ${RQ.busy ? 'جارٍ الإرسال...' : 'إرسال الطلب للمنسق'}</button>
      <div style="height:2rem"></div>
    </div>`;
}
function rqRead() {
  if (!RQ || !$('#rqEnt', RQ.el)) return;
  RQ.assignee = $('#rqA', RQ.el).value; deptRead(RQ, 'rq', RQ.el); RQ.notes = $('#rqNotes', RQ.el).value;
}
async function rqSave() {
  rqRead();
  if (!RQ.assignee) return toast('اختر المنسق المكلّف بالحجز', null, true);
  const de = deptCheck(RQ);
  if (de) return toast(de, null, true);
  RQ.busy = true; renderReqForm();
  try {
    const id = await API.rpc('create_request', {
      p_assignee: RQ.assignee, p_entity: RQ.entity.trim(), p_title: RQ.title.trim() || null, p_episode: RQ.episode.trim() || null,
      p_guest_name: RQ.guest.trim() || null, p_guest_phone: RQ.phone.trim() || null, p_notes: RQ.notes.trim() || null,
    });
    const who = App.people.find((p) => p.id === RQ.assignee)?.full_name || 'المنسق';
    DRAFT.del('rq');
    popPage(); loadTasks(true);
    if (await dialog({ title: 'وصل الطلب إلى ' + who + ' ✓', text: 'هل تريد إرسال سكربت الحلقة (Word) إلى البوت الآن؟ سيصل إلى المنسق مع الطلب.', ok: 'إرسال الآن', cancel: 'لاحقاً' })) sendReqViaBot(id);
  } catch (err) {
    if (RQ) { RQ.busy = false; renderReqForm(); }
    toast(errText(err), null, true);
  }
}
async function sendReqViaBot(id) {
  try {
    await API.fn('pending', { request: id });
    toast('أرسل ملف الوورد في محادثة البوت الآن');
    setTimeout(() => TGA?.close?.(), 900);
  } catch (e) { toast(errText(e), null, true); }
}
function reqCard(r, mine) {
  const st = r.status === 'open' ? (mine ? `بانتظار ${esc(r.assignee)}` : 'بانتظار تحديد الموعد') : r.status === 'scheduled' ? 'تم تحديد الموعد ✔' : 'ملغى';
  return `<div class="card tk ${r.status === 'open' && !mine ? 'hl' : ''}" data-a="openReq" data-id="${r.id}">
    <div class="dt req"><b dir="ltr">#${r.code}</b><span>طلب</span></div>
    <div style="flex:1;min-width:0"><div class="e">${esc(r.title || r.entity)}${r.episode ? ' — ' + esc(r.episode) : ''}</div>
      <div class="muted">${mine ? 'إلى ' + esc(r.assignee) : 'من ' + esc(r.creator)} • ${D.ago(r.at)}</div>
      <div style="font-size:.78rem;margin-top:.2rem"><b style="color:var(--gold2)">${st}</b>${r.scriptName ? ' • <span class="wtag">سكربت</span>' : ''}</div></div>
    ${ic('next')}</div>`;
}
function openRequest(id) {
  if (!App.ready) { App.pendingReq = id; return; }
  closeSheet();
  App.sheetId = 'r:' + id;
  const bg = document.createElement('div'); bg.className = 'sheet-bg'; bg.id = 'sheetBg'; bg.dataset.a = 'closeSheet';
  const sh = document.createElement('div'); sh.className = 'sheet'; sh.id = 'sheet';
  sh.innerHTML = '<div class="handle"></div><div class="spin"></div>';
  document.body.append(bg, sh);
  loadReqSheet(id);
}
async function loadReqSheet(id) {
  let r;
  try { r = await API.request(id); } catch (e) { toast(errText(e), null, true); return; }
  if (App.sheetId !== 'r:' + id) return;
  const sh = $('#sheet'); if (!sh) return;
  if (!r) { sh.innerHTML = `<div class="handle"></div><div class="empty">${ic('cancel')}الطلب غير موجود</div>`; return; }
  App.sheetR = r;
  const me = App.me.id, adm = App.me.is_admin, open = r.status === 'open';
  const isA = r.assignedTo === me, isC = r.createdBy === me;
  const st = open ? 'بانتظار تحديد الموعد' : r.status === 'scheduled' ? 'تم تحديد الموعد' : 'ملغى';
  sh.innerHTML = `<div class="handle"></div>
    <div class="dh"><div class="st">${ic('assign')} طلب حجز <span dir="ltr" style="opacity:.8">#${r.code}</span><span class="pill ${open ? 'wait' : r.status === 'scheduled' ? 'ok' : 'bad'}">${st}</span></div>
      <div class="ent">${esc(r.title || r.entity)}</div>
      <div style="opacity:.85">${r.title ? esc(r.entity) : ''}${r.episode ? (r.title ? ' • ' : '') + esc(r.episode) : ''}</div>
      <div class="tm" style="font-size:1rem">الموعد: ${open ? 'لم يُحدد بعد' : r.status === 'scheduled' ? 'محدد ✔' : '—'}</div></div>
    <div class="card">
      <div class="li">${ic('person')}<div class="grow1"><div class="k">صاحب الطلب</div><div class="v">${esc(r.creator)}</div><div class="muted">${D.dmy(r.at)} ${D.hm(r.at)}</div></div></div>
      <div class="li">${ic('assign')}<div class="grow1"><div class="k">المنسق المكلّف</div><div class="v">${esc(r.assignee)}</div></div>
        ${open && (isC || adm) ? `<button class="chip" data-a="rqReassign">تغيير</button>` : ''}</div>
      <div class="li">${ic('users')}<div class="grow1"><div class="k">الضيف</div><div class="v">${esc(r.guestName || 'لا يحتاج')}</div></div>
        ${r.guestPhone ? `<a class="chip" href="tel:${esc(r.guestPhone.replace(/[^0-9+]/g, ''))}" dir="ltr">${ic('phone')} ${esc(r.guestPhone)}</a>` : ''}</div>
      ${r.notes ? `<div class="li">${ic('edit')}<div class="grow1"><div class="k">ملاحظات</div><div>${esc(r.notes)}</div></div></div>` : ''}
    </div>
    <div class="sec">${ic('doc')} سكربت الحلقة</div>
    <div class="card">${r.scriptName ? `<div class="li">${ic('doc')}<div class="grow1"><div class="v" style="word-break:break-all">${esc(docName(r.scriptName))} <span class="wtag">Word</span></div>
        <div class="muted">${r.scriptAt ? 'وصل ' + D.ago(r.scriptAt) : ''}</div></div></div>
      <button class="btn" style="width:calc(100% - 1.2rem);margin:.2rem .6rem .6rem" data-a="rqSend">${ic('download')} إرسال السكربت لمحادثتي</button>`
      : `<div class="li">${ic('doc')}<div class="grow1 muted">لم يُرسل السكربت بعد</div></div>`}
      ${open && (isA || isC || adm) ? `<button class="btn gold" style="width:calc(100% - 1.2rem);margin:0 .6rem .7rem" data-a="rqBot">${ic('upload')} ${r.scriptName ? 'استبدال السكربت عبر البوت' : 'إرسال السكربت عبر البوت'}</button>` : ''}
    </div>
    ${open && (isA || adm) ? `<button class="btn gold" style="margin-top:.6rem" data-a="rqSchedule">${ic('cal')} تحديد الموعد والمذيع والكونترول</button>` : ''}
    ${r.status === 'scheduled' && r.bookingId ? `<button class="btn" style="margin-top:.6rem" data-a="open" data-id="${r.bookingId}">${ic('next')} فتح الحجز</button>` : ''}
    ${open && (isC || adm) ? `<button class="btn txt" data-a="rqCancel">${ic('cancel')} إلغاء الطلب</button>` : ''}`;
}
function rqSchedule() {
  const r = App.sheetR; if (!r) return;
  closeSheet();
  const n = new Date();
  const h = Math.min(Math.max(n.getHours() + 1, CFG.START_H), CFG.END_H - 1);
  const start = n.getHours() + 1 >= CFG.END_H ? new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 10) : new Date(n.getFullYear(), n.getMonth(), n.getDate(), h);
  openForm(start, 1, r);
}
async function rqReassign() {
  const r = App.sheetR; if (!r) return;
  const list = bookers().filter((p) => p.id !== r.assignedTo);
  const sh = $('#sheet'); if (!sh) return;
  sh.innerHTML = `<div class="handle"></div><div class="sec">${ic('assign')} اختر المنسق الجديد</div>
    <div class="card">${list.map((p) => `<div class="li" data-a="rqPick" data-id="${p.id}" style="cursor:pointer">${ic('person')}<div class="grow1"><div class="v">${esc(p.full_name)}</div><div class="muted">${esc(ROLE[p.role] || p.role)}</div></div>${ic('next')}</div>`).join('')}</div>
    <button class="btn txt" data-a="openReq" data-id="${r.id}">رجوع</button>`;
}

// ---------- تفاصيل الحجز ----------
function openBooking(id) {
  if (!App.ready) { App.pendingOpen = id; return; }
  closeSheet();
  App.sheetId = id;
  const bg = document.createElement('div'); bg.className = 'sheet-bg'; bg.id = 'sheetBg'; bg.dataset.a = 'closeSheet';
  const sh = document.createElement('div'); sh.className = 'sheet'; sh.id = 'sheet';
  sh.innerHTML = '<div class="handle"></div><div class="spin"></div>';
  document.body.append(bg, sh);
  loadSheet(id);
}
function closeSheet() {
  App.sheetId = null; App.sheetB = null; App.sheetR = null;
  $('#sheet')?.remove(); $('#sheetBg')?.remove();
}

async function loadSheet(id, quiet) {
  let b;
  try { b = await API.booking(id); } catch (e) { if (!quiet) toast(errText(e), null, true); return; }
  if (App.sheetId !== id) return;
  const sh = $('#sheet'); if (!sh) return;
  if (!b) { sh.innerHTML = `<div class="handle"></div><div class="empty">${ic('cancel')}الحجز غير موجود أو أُلغي</div>`; return; }
  const me = App.me.id;
  const iCtrl = b.controlId === me || (!b.controlId && isCtrlAny());
  const myP = b.presenters.find((p) => p.id === me);
  const canDone = b.live && (b.createdBy === me || b.controlId === me || myP || isCC() || App.me.is_admin);
  const canCancel = b.live && (b.createdBy === me || isCC() || App.me.is_admin);
  const canEdit = b.status !== 'cancelled' && (b.createdBy === me || isCC() || App.me.is_admin);
  const canRead = b.involves(me) || canBook() || App.me.role === 'observer' || App.me.is_admin;
  App.sheetB = b;
  const rd = (s) => `<span class="rd ${READY[s].c}">${ic(READY[s].i)} ${READY[s].t}</span>`;
  sh.innerHTML = `<div class="handle"></div>
    <div class="dh"><div class="st">${ic('mic')} ${esc(b.studio)}${b.code ? ` <span dir="ltr" style="opacity:.8">#${b.code}</span>` : ''}<span class="pill ${b.state}">${b.stateText}</span></div>
      <div class="ent">${esc(b.title || b.entity)}</div>
      <div style="opacity:.85">${esc([b.title ? b.entity : null, deptKind(b.entity) ? null : b.dept, b.episode].filter(Boolean).join(' • '))}</div>
      <div style="margin-top:.4rem">${D.day(b.start)} ${D.dmy(b.start)}</div>
      <div class="tm">من ${D.hm(b.start)} إلى ${D.hm(b.end)}</div></div>
    ${b.isDone ? `<div class="donebox">${ic('done')}<div><b>تم إنجاز المهمة</b><div class="muted">بواسطة ${esc(b.doneBy || '—')}${b.doneAt ? ' • ' + D.dmy(b.doneAt) + ' ' + D.hm(b.doneAt) : ''}</div></div></div>` : ''}
    <div class="card">
      <div class="li">${ic('person')}<div class="grow1"><div class="k">المنسق</div><div class="v">${esc(b.creator)}</div></div></div>
      ${b.episode ? `<div class="li">${ic('radio')}<div class="grow1"><div class="k">اسم الحلقة</div><div class="v">${esc(b.episode)}</div></div></div>` : ''}
      <div class="li">${ic('users')}<div class="grow1"><div class="k">الضيف</div><div class="v">${esc(b.guestName || 'لا يحتاج')}</div></div>
        ${b.guestPhone ? `<a class="chip" href="tel:${esc(b.guestPhone.replace(/[^0-9+]/g, ''))}" dir="ltr">${ic('phone')} ${esc(b.guestPhone)}</a>` : ''}</div>
      <div class="li">${ic('radio')}<div class="grow1"><div class="k">الكنترول</div><div class="v">${esc(b.control || 'غير محدد')}</div></div>${rd(b.controlStatus)}</div>
      ${b.presenters.length ? b.presenters.map((p) => `<div class="li">${ic('mic')}<div class="grow1"><div class="k">مذيع</div><div class="v">${esc(p.name)}</div>${p.note ? `<div class="muted">${esc(p.note)}</div>` : ''}</div>${rd(p.status)}</div>`).join('')
        : `<div class="li">${ic('mic')}<div class="grow1 muted">لا يوجد مذيعون</div></div>`}
      ${b.notes ? `<div class="li">${ic('edit')}<div class="grow1"><div class="k">ملاحظات</div><div>${esc(b.notes)}</div></div></div>` : ''}
    </div>
    <div class="sec">${ic('doc')} سكربت الحلقة</div>
    <div class="card">${b.scriptName ? `<div class="li">${ic('doc')}<div class="grow1"><div class="v" style="word-break:break-all">${esc(docName(b.scriptName))} <span class="wtag">Word</span></div>
        <div class="muted">${b.scriptAt ? 'آخر تحديث ' + D.ago(b.scriptAt) : ''}</div></div></div>
      ${canRead && b.scriptFileId ? `<button class="btn" style="width:calc(100% - 1.2rem);margin:.2rem .6rem .6rem" data-a="scSend">${ic('download')} إرسال السكربت لمحادثتي</button>` : ''}`
      : `<div class="li">${ic('doc')}<div class="grow1 muted">لم يُرسل السكربت بعد</div></div>`}
      ${canEdit ? `<button class="btn gold" style="width:calc(100% - 1.2rem);margin:0 .6rem .7rem" data-a="scBot">${ic('upload')} ${b.scriptName ? 'استبدال السكربت عبر البوت' : 'إرسال السكربت عبر البوت'}</button>` : ''}
    </div>
    ${canEdit ? `<button class="btn" style="background:var(--g2)" data-a="editB">${ic('edit')} تعديل بيانات الحجز</button>` : ''}
    ${mixSection(b)}
    ${b.live && (iCtrl || myP) ? `<div class="sec">${ic('person')} ${iCtrl ? 'هيئة الحجز (الكونترول)' : 'استعدادك لموعد التسجيل'}</div>
      <div class="btn2"><button class="btn em" data-a="ready" data-id="${b.id}">${ic('check')} ${iCtrl ? 'مستعد للتسجيل' : 'مستعد'}</button>
      <button class="btn line" data-a="notReady" data-id="${b.id}">${ic('close')} غير مستعد</button></div>` : ''}
    ${canDone ? `<button class="btn gold" style="margin-top:.9rem" data-a="done" data-id="${b.id}">${ic('done')} إنجاز المهمة</button>` : ''}
    ${canCancel ? `<button class="btn txt" data-a="cancelB" data-id="${b.id}">${ic('cancel')} إلغاء الحجز</button>` : ''}`;
}

async function act(fn, ok) {
  try { await fn(); toast(ok); refreshViews(); }
  catch (e) { toast(errText(e), null, true); }
}

// ---------- مهامي ----------
function renderTasks() {
  const el = $('#tabPage'); if (!el) return;
  if (App.me.role === 'publisher') return renderPublish(el);
  const all = App.tasks;
  const now = new Date(), t0 = D.only(now);
  const rs = App.reqs || [], me = App.me.id;
  const toMe = rs.filter((r) => r.status === 'open' && r.assignedTo === me);
  const mine = rs.filter((r) => r.createdBy === me && (r.status === 'open' || Date.now() - r.at < 7 * 864e5));
  const reqHtml = (canRequest() ? `<button class="btn gold" style="margin-top:.8rem" data-a="rqNew">${ic('add')} طلب حجز بدون موعد</button>` : '')
    + (toMe.length ? `<div class="sec">${ic('assign')} طلبات بانتظارك لتحديد الموعد (${toMe.length})</div>` + toMe.map((r) => reqCard(r, false)).join('') : '')
    + (mine.length ? `<div class="sec">${ic('edit')} طلباتي</div>` + mine.map((r) => reqCard(r, true)).join('') : '');
  let body;
  if (!all) body = '<div class="spin"></div>';
  else if (!all.length) body = toMe.length || mine.length ? '' : `<div class="empty">${ic('task')}لا توجد مهام مسندة إليك حالياً</div>`;
  else {
    const groups = [
      ['اليوم', 'alarm', all.filter((b) => b.live && D.same(b.start, now)), true],
      ['القادمة', 'cal', all.filter((b) => b.live && D.only(b.start) > t0), false],
      ['بانتظار الإنجاز', 'clock', all.filter((b) => b.live && D.only(b.start) < t0), false],
      ['منجزة', 'done', all.filter((b) => b.isDone).reverse(), false],
    ];
    body = groups.filter((g) => g[2].length).map(([t, i, list, hl]) =>
      `<div class="sec">${ic(i)} ${t}</div>` + list.map((b) => taskCard(b, hl)).join('')).join('');
  }
  el.innerHTML = `<div class="bar"><span class="sp"></span><h1>مهامي</h1><span class="sp"></span></div><div class="scroll">${reqHtml}${body}<div style="height:1rem"></div></div>`;
}
function taskCard(b, hl) {
  const me = App.me.id;
  const myP = b.presenters.find((p) => p.id === me);
  const role = b.controlId === me ? 'كونترول' : myP ? 'مذيع' : 'منسق الحجز';
  const st = b.controlId === me ? b.controlStatus : myP?.status;
  return `<div class="card tk ${hl ? 'hl' : ''}" data-a="open" data-id="${b.id}">
    <div class="dt ${b.state}"><b>${b.start.getDate()}</b><span>${AR_MONTHS[b.start.getMonth()]}</span></div>
    <div class="grow1" style="flex:1;min-width:0"><div class="e">${esc(b.entity)}</div>
      <div class="muted">${esc(b.studio)} • ${D.hm(b.start)} - ${D.hm(b.end)}</div>
      <div style="font-size:.78rem;margin-top:.2rem"><span style="color:var(--gold2);font-weight:700">دوري: ${role}</span>
      ${b.isDone ? ' • <b style="color:var(--em)">منجزة</b>' : st ? ` • <b class="rd ${READY[st].c}" style="border:0;background:none;padding:0">${READY[st].t}</b>` : ''}</div></div>
    ${ic('next')}</div>`;
}
async function loadTasks(quiet) {
  const n = new Date();
  try {
    const pub = App.me.role === 'publisher';
    const list = await API.bookings(new Date(n.getFullYear(), n.getMonth(), n.getDate() - (pub ? 45 : 7)), new Date(n.getFullYear(), n.getMonth(), n.getDate() + (pub ? 1 : 60)));
    App.tasks = App.me.role === 'publisher' ? list : list.filter((b) => b.involves(App.me.id));
    if (canRequest() || App.me.role !== 'publisher') App.reqs = await API.requests().catch(() => App.reqs || []);
  } catch (e) { if (!quiet) toast(errText(e), null, true); if (!App.tasks) App.tasks = []; }
  if (App.tab === 'tasks') renderTasks();
}

// ---------- الإشعارات ----------
function renderNotifs() {
  const el = $('#tabPage'); if (!el || App.tab !== 'notif') return;
  const list = App.ntab === 'imp' ? App.notifs.filter((n) => n.important) : App.notifs;
  const sc = el.querySelector('.scroll'); const keep = sc ? sc.scrollTop : 0;
  el.innerHTML = `<div class="bar"><span class="sp"></span><h1>الإشعارات</h1><button class="ib" data-a="readAll" aria-label="تحديد الكل كمقروء">${ic('all')}</button></div>
    <div class="tabs"><button class="${App.ntab === 'imp' ? 'on' : ''}" data-a="ntab" data-v="imp">${ic('pin')} الهامة</button>
      <button class="${App.ntab === 'all' ? 'on' : ''}" data-a="ntab" data-v="all">${ic('bell')} الكل</button></div>
    <div class="scroll" style="padding-top:.7rem">${list.length ? list.map((n) => `
      <div class="card nt ${n.read ? 'read' : 'unread'} ${n.important ? 'imp' : ''}" data-a="nOpen" data-id="${n.id}">
        <div class="av">${ic(n.icon)}</div>
        <div style="flex:1;min-width:0"><div class="tt"><span>${esc(n.title)}</span>${n.important ? ic('pin') : ''}</div>
          <div class="bd">${esc(n.body)}</div><div class="ag">${D.ago(n.at)}</div></div></div>`).join('')
      : `<div class="empty">${ic('bell')}${App.ntab === 'imp' ? 'لا توجد إشعارات هامة' : 'لا توجد إشعارات'}</div>`}
      <div style="height:1rem"></div></div>`;
  if (keep) el.querySelector('.scroll').scrollTop = keep;
}

// ---------- حسابي ----------
function renderMe() {
  const el = $('#tabPage'); if (!el) return;
  const me = App.me;
  const nst = N ? N.notifState() : 'web';
  const th = S.theme || 'auto';
  el.innerHTML = `<div class="bar"><span class="sp"></span><h1>حسابي</h1><span class="sp"></span></div>
    <div class="scroll">
      <div class="dh" style="margin-top:.9rem;text-align:center">
        <img src="img/logo_icon.png" style="height:4rem"><div class="ent">${esc(me.full_name)}</div>
        <div class="tm" style="font-size:1rem">${ROLE[me.role]}${me.is_admin ? ' • مدير النظام' : ''}</div>
        ${me.tg_username ? `<div dir="ltr" style="opacity:.8;margin-top:.2rem">@${esc(me.tg_username)}</div>` : ''}</div>
      <div class="card">
        <div class="li" data-a="editName">${ic('edit')}<div class="grow1"><div class="k">الاسم</div><div class="v">${esc(me.full_name)}</div></div>${ic('next')}</div>
        <div class="li">${ic('person')}<div class="grow1"><div class="k">الصلاحية</div><div class="v">${ROLE[me.role]}</div>
          <div class="muted">${ROLE_HINT[me.role] || ''}</div></div></div>
        <div class="li">${ic('bell')}<div class="grow1"><div class="k">إشعارات الجوال</div>
          <div class="v">${inTG ? 'رسائل فورية من البوت @Radio_sy_Bot' : nst === 'on' ? 'مفعّلة' : nst === 'denied' ? 'مغلقة من إعدادات الجوال' : 'داخل التطبيق فقط'}</div></div>
          ${nst === 'denied' ? '<button class="chip" data-a="nPerm">تفعيل</button>' : ''}</div>
      </div>
      <div class="sec">${ic('sun')} المظهر</div>
      <div class="seg" style="margin-top:0">${[['auto', 'تلقائي'], ['light', 'نهاري'], ['dark', 'ليلي']].map(([v, t]) =>
        `<button class="${th === v ? 'on' : ''}" data-a="theme" data-v="${v}">${t}</button>`).join('')}</div>
      ${me.is_admin ? `<div class="sec">${ic('users')} الإدارة</div>
        <div class="card"><div class="li" data-a="users">${ic('users')}<div class="grow1"><div class="v">إدارة المستخدمين والصلاحيات</div>
        <div class="muted">${App.people.length} حساب</div></div>${ic('next')}</div></div>` : ''}
      ${inTG ? '' : `<button class="btn line" style="margin-top:1.2rem" data-a="logout">${ic('logout')} تسجيل الخروج</button>`}
      <p class="muted center">حجز الاستديوهات — النسخة ${CFG.APPV}<br>إذاعة الجيش العربي السوري</p>
    </div>`;
}

function openUsers() {
  const el = pushPage('', 'slide');
  let allow = [];
  const roleOpts = (sel) => Object.entries(ROLE).map(([k, t]) => `<option value="${k}" ${sel === k ? 'selected' : ''}>${t}</option>`).join('');
  const draw = () => {
    const keep = ['alUser', 'alName', 'alRole', 'alAdmin'].map((id) => [id, el.querySelector('#' + id)?.value]);
    const sc = el.querySelector('.scroll')?.scrollTop || 0;
    const tgUsers = App.people.filter((p) => p.tg_id);
    const waiting = allow.filter((a) => !App.people.some((p) => (p.tg_username && p.tg_username.toLowerCase() === a.username) || `id:${p.tg_id}` === a.username));
    el.innerHTML = `<div class="bar"><button class="ib" data-a="back">${ic('back')}</button><h1>المستخدمون</h1><span class="sp"></span></div>
      <div class="scroll" style="padding-top:.4rem">
      <div class="sec">${ic('add')} إضافة شخص مسموح له بالدخول</div>
      <div class="card" style="padding:.7rem .2rem .2rem">
        <div class="fld"><label>معرّف تلغرام أو رقم الحساب</label><input class="inp" id="alUser" dir="ltr" placeholder="@username  أو  8339202059"></div>
        <div class="fld"><label>الاسم (اختياري)</label><input class="inp" id="alName"></div>
        <div class="fld"><div class="row2"><div><label>الصلاحية</label><select class="inp" id="alRole">${roleOpts('presenter')}</select></div>
          <div><label>مدير النظام</label><select class="inp" id="alAdmin"><option value="0">لا</option><option value="1">نعم</option></select></div></div></div>
        <button class="btn gold" data-a="alAdd">${ic('add')} إضافة للقائمة</button>
        <p class="muted" style="margin:.2rem .9rem .6rem">بعد الإضافة يفتح الشخص البوت ويضغط «فتح التطبيق»، فتُمنح له الصلاحية تلقائياً.</p>
      </div>
      ${waiting.length ? `<div class="sec">${ic('clock')} بانتظار أول دخول (${waiting.length})</div>` + waiting.map((a) => `<div class="card li" style="border-top:1px solid var(--line)">
        ${ic('person')}<div class="grow1"><div class="v" dir="ltr" style="text-align:right">${a.username.startsWith('id:') ? 'رقم ' + esc(a.username.slice(3)) : '@' + esc(a.username)}</div>
        <div class="muted">${esc(a.full_name || '')} • ${ROLE[a.role]}${a.is_admin ? ' • مدير' : ''}</div></div>
        <button class="chip" data-a="alDel" data-u="${esc(a.username)}">حذف</button></div>`).join('') : ''}
      <div class="sec">${ic('users')} الحسابات (${tgUsers.length})</div>
      ${tgUsers.map((p) => `<div class="card li" style="border-top:1px solid var(--line);flex-wrap:wrap">
        ${ic('person')}<div class="grow1"><div class="v">${esc(p.full_name)}${p.is_admin ? ' <span class="wtag" style="background:var(--gold2)">مدير</span>' : ''}</div>
          <div class="muted" dir="ltr" style="text-align:right">${p.tg_username ? '@' + esc(p.tg_username) : 'تلغرام ' + p.tg_id}</div></div>
        <select class="inp" style="width:auto;padding:.45rem" data-uid="${p.id}">${roleOpts(p.role)}</select>
        ${p.id !== App.me.id ? `<button class="chip" data-a="adToggle" data-uid="${p.id}" data-v="${p.is_admin ? 0 : 1}">${p.is_admin ? 'إلغاء المدير' : 'جعله مدير'}</button>` : ''}
      </div>`).join('')}
      <div style="height:1.5rem"></div></div>`;
    keep.forEach(([id, v]) => { if (v != null) el.querySelector('#' + id).value = v; });
    if (sc) el.querySelector('.scroll').scrollTop = sc;
  };
  const load = async () => {
    try { allow = await API.req('GET', 'tg_allowlist?select=*&order=added_at.desc'); } catch (e) { allow = []; }
    await loadPeople().catch(() => {});
    draw();
  };
  el._reload = load;
  draw(); load();
  el.addEventListener('change', async (e) => {
    const s = e.target.closest('select[data-uid]'); if (!s) return;
    try { await API.rpc('admin_set_role', { p_user: s.dataset.uid, p_role: s.value }); toast('تم تعديل الصلاحية'); }
    catch (err) { toast(errText(err), null, true); }
    load();
  });
}
async function allowAdd() {
  const raw = $('#alUser').value.trim().replace(/^@/, '').toLowerCase();
  const u = /^\d{5,15}$/.test(raw) ? `id:${raw}` : raw;
  if (!/^(id:\d{5,15}|[a-z0-9_]{4,32})$/.test(u)) return toast('اكتب معرّف تلغرام صحيح (مثل @name) أو رقم الحساب', null, true);
  try {
    await API.req('POST', 'tg_allowlist', { username: u, full_name: $('#alName').value.trim() || null, role: $('#alRole').value, is_admin: $('#alAdmin').value === '1', added_by: App.me.id });
    toast('تمت الإضافة ✓ — اطلب منه فتح البوت @Radio_sy_Bot');
    $('#alUser').value = ''; $('#alName').value = '';
  } catch (e) { toast(e.code === '23505' ? 'هذا المعرّف موجود في القائمة' : errText(e), null, true); }
  App.stack[App.stack.length - 1]?.el._reload?.();
}


// ---------- ملف السكربت ----------
const docName = (n) => String(n || 'سكربت').replace(/\.(docx?)$/i, '');
function checkWord(file) {
  if (!file) return false;
  if (!/\.(docx?)$/i.test(file.name)) { toast('اختر ملف Word (doc أو docx)', null, true); return false; }
  if (file.size > 10 * 1024 * 1024) { toast('الملف كبير، الحد الأقصى 10 ميغا', null, true); return false; }
  return true;
}
async function scriptUpload(file) {
  const b = App.sheetB; if (!b || !checkWord(file)) return;
  toast('جارٍ رفع السكربت...');
  try { await API.uploadScript(b.id, file); toast('تم رفع السكربت وإبلاغ المذيعين والكونترول ✓'); loadSheet(b.id, true); }
  catch (e) { toast(errText(e), null, true); }
}
async function scriptGet(mode) {
  const b = App.sheetB; if (!b?.scriptPath) return;
  toast('جارٍ تجهيز الملف...');
  try {
    const ext = b.scriptPath.split('.').pop();
    const base = (b.scriptName || `سكربت ${b.title || b.entity}.${ext}`).replace(/\.(docx?)$/i, '');
    await API.getFile('scripts', b.scriptPath, `${base}.${ext}`, mode);
  } catch (e) { toast(errText(e), null, true); }
}

// ---------- تعديل بيانات الحجز ----------
let ED = null;
function openEdit() {
  const b = App.sheetB; if (!b) return;
  closeSheet();
  ED = { b, entity: b.entity, title: b.title || '', episode: b.episode || '', guest: b.guestName || '', phone: b.guestPhone || '', notes: b.notes || '', prog: '' };
  initProg(ED);
  ED.el = pushPage('', 'slide', () => { ED = null; });
  renderEdit();
}
function renderEdit() {
  if (!ED) return;
  const b = ED.b;
  ED.el.innerHTML = `<div class="bar"><button class="ib" data-a="back">${ic('back')}</button><h1>تعديل بيانات الحجز</h1><span class="sp"></span></div>
    <div class="scroll">
      <div class="card" style="margin-top:.9rem"><div class="li">${ic('cal')}<div class="grow1"><div class="v">${esc(b.studio)}</div>
        <div class="muted">${D.day(b.start)} ${D.dmy(b.start)} • ${D.hm(b.start)} - ${D.hm(b.end)}</div></div></div></div>
      ${deptFieldsHtml(ED, 'e', false)}
      <div class="fld"><label>ملاحظات</label><textarea class="inp" id="eNotes">${esc(ED.notes)}</textarea></div>
      <p class="muted" style="margin:0 .9rem .5rem">لتغيير الموعد أو الاستديو: ألغِ الحجز واحجز من جديد.</p>
      <button class="btn gold" data-a="editSave" data-id="${b.id}">${ic('check')} حفظ التعديلات وإبلاغ المعنيين</button>
      <div style="height:2rem"></div></div>`;
}
function edRead() { if (!ED || !$('#eEnt', ED.el)) return; deptRead(ED, 'e', ED.el); ED.notes = $('#eNotes', ED.el).value; }
async function editSave(id, btn) {
  edRead();
  const de = deptCheck(ED);
  if (de) return toast(de, null, true);
  btn.disabled = true;
  const t = (x) => String(x || '').trim() || null;
  try {
    await API.rpc('update_booking_details', {
      p_booking: id, p_entity: ED.entity, p_title: t(ED.title), p_episode: t(ED.episode),
      p_guest_name: t(ED.guest), p_guest_phone: t(ED.phone), p_notes: t(ED.notes),
    });
    toast('تم حفظ التعديلات ✓');
    popPage(); refreshViews(); openBooking(id);
  } catch (e) { btn.disabled = false; toast(errText(e), null, true); }
}

// ---------- التقارير ----------
const R = { mode: 'week', anchor: new Date(), studio: 0, dept: '', data: null, loading: false };
function rPeriod() {
  const a = R.anchor;
  if (R.mode === 'week') { const s = D.weekStart(a); return { from: s, to: D.add(s, 7) }; }
  return { from: new Date(a.getFullYear(), a.getMonth(), 1), to: new Date(a.getFullYear(), a.getMonth() + 1, 1) };
}
function rTitles() {
  const { from, to } = rPeriod(), l = D.add(to, -1);
  const span = R.mode === 'week' ? `من ${D.day(from)} ${D.dmy(from)} إلى ${D.day(l)} ${D.dmy(l)}` : `${AR_MONTHS[from.getMonth()]} ${from.getFullYear()}`;
  const filt = [R.studio ? `الاستديو ${R.studio === 1 ? 'الأول' : 'الثاني'}` : 'الاستديوهان', R.dept ? `قسم ${R.dept}` : 'كل الأقسام'].join(' • ');
  return {
    title: R.mode === 'week' ? 'فورم الحلقات الأسبوعي' : 'التقرير الشهري للحلقات',
    sub: `${span} — ${filt}`,
    file: `${R.mode === 'week' ? 'تقرير أسبوعي' : 'تقرير شهري'} ${from.getDate()}-${from.getMonth() + 1}-${from.getFullYear()}`,
    footer: `أُعدّ بواسطة: ${App.me.full_name} — ${D.dmy(new Date())} ${D.hm(new Date())}`,
  };
}
function rList() { return (R.data || []).filter((b) => !R.dept || b.dept === R.dept); }

function renderReport() {
  const el = $('#tabPage'); if (!el || App.tab !== 'report') return;
  const t = rTitles(), list = rList(), sum = reportSummary(list);
  el.innerHTML = `<div class="bar"><span class="sp"></span><h1>التقارير</h1><span class="sp"></span></div>
    <div class="scroll">
      <div class="seg">${[['week', 'أسبوعي'], ['month', 'شهري']].map(([v, x]) => `<button class="${R.mode === v ? 'on' : ''}" data-a="rMode" data-v="${v}">${x}</button>`).join('')}</div>
      <div class="mnav rnav"><button class="ib" data-a="rShift" data-n="-1">${ic('prev')}</button>
        <div class="t"><div class="rt">${esc(t.title)}</div><div class="muted">${esc(t.sub.split(' — ')[0])}</div></div>
        <button class="ib" data-a="rShift" data-n="1">${ic('next')}</button></div>
      <div class="seg" style="margin-top:.2rem">${[[0, 'الكل'], [1, 'الاستديو 1'], [2, 'الاستديو 2']].map(([v, x]) => `<button class="${R.studio === v ? 'on' : ''}" data-a="rStudio" data-v="${v}">${x}</button>`).join('')}</div>
      <div class="seg" style="margin-top:.2rem">${[['', 'كل الأقسام'], ['البرامج', 'البرامج'], ['الأخبار', 'الأخبار'], ['الإنتاج الصوتي', 'الإنتاج الصوتي'], ['الأناشيد', 'الأناشيد']].map(([v, x]) => `<button class="${R.dept === v ? 'on' : ''}" data-a="rDept" data-v="${v}">${x}</button>`).join('')}</div>
      ${R.loading ? '<div class="prog"></div>' : ''}
      <div class="sums">${sum.map(([k, v]) => `<div><b>${v}</b>${k}</div>`).join('')}</div>
      <button class="btn" style="margin-top:.4rem" data-a="rXlsx">${ic('table')} إرسال Excel لمحادثتي</button>
      <button class="btn gold" data-a="rPrint">${ic('print')} إرسال نسخة للطباعة / PDF لمحادثتي</button>
      <div class="sec">${ic('cal')} الحلقات (${list.length})</div>
      ${R.data === null ? '<div class="spin"></div>' : list.length ? list.map((b) => `<div class="card tk" data-a="open" data-id="${b.id}">
        <div class="dt ${b.state}"><b>${b.start.getDate()}</b><span>${AR_MONTHS[b.start.getMonth()]}</span></div>
        <div style="flex:1;min-width:0"><div class="e">${esc(b.title || b.entity)}${b.episode ? ` — <span style="font-weight:500">${esc(b.episode)}</span>` : ''}</div>
          <div class="muted">${D.day(b.start)} ${D.hm(b.start)} - ${D.hm(b.end)} • ${esc(b.studio)} • ${esc(b.dept)}</div>
          <div class="muted">${esc(b.presenters.map((p) => p.name).join('، ') || 'بدون مذيع')}${b.guestName ? ' • الضيف: ' + esc(b.guestName) : ''}${b.scriptPath ? ' • 📄' : ''}</div></div></div>`).join('')
        : `<div class="empty">${ic('report')}لا توجد حجوزات ضمن هذه الفترة</div>`}
      <div style="height:1rem"></div></div>`;
}
async function loadReport() {
  const { from, to } = rPeriod();
  const key = `${R.mode}${from.getTime()}${R.studio}`;
  R.loading = true; renderReport();
  try {
    const d = await API.bookings(from, to, R.studio || null);
    if (key !== `${R.mode}${rPeriod().from.getTime()}${R.studio}`) return;
    R.data = d.filter((b) => b.start >= from && b.start < to);
  } catch (e) { toast(errText(e), null, true); if (!R.data) R.data = []; }
  R.loading = false; renderReport();
}


// ---------- المكساج والنشر ----------
const mb = (n) => n ? `${(n / 1048576).toFixed(1)} ميغا` : '';
function mixSection(b) {
  const me = App.me, uid = me.id;
  const canMix = b.status !== 'cancelled' && (b.controlId === uid || isCC() || me.is_admin);
  const canGet = !!b.audioFileId && (['publisher', 'observer', 'control_coordinator'].includes(me.role) || me.is_admin || b.createdBy === uid || b.controlId === uid);
  const isPub = me.role === 'publisher' || me.is_admin;
  if (!b.isDone && !canMix && !b.mixStatus) return '';
  let st;
  if (b.mixStatus === 'received') st = `<div class="li">${ic('done')}<div class="grow1"><div class="v" style="color:var(--em)">استلم الناشر المادة ✔</div>
      <div class="muted">${esc(b.receivedBy || '—')}${b.receivedAt ? ' • ' + D.dmy(b.receivedAt) + ' ' + D.hm(b.receivedAt) : ''}</div></div></div>`;
  else if (b.mixStatus === 'ready') st = `<div class="li">${ic('audio')}<div class="grow1"><div class="v" style="color:var(--em)">المكساج النهائي جاهز ✔</div>
      <div class="muted">${esc(b.mixBy || '—')}${b.mixAt ? ' • ' + D.ago(b.mixAt) : ''}</div>
      <div style="margin-top:.2rem;font-weight:700">${b.audioFileId ? `${ic('audio')} ${esc((b.audioName || 'المادة').replace(/\.[a-z0-9]+$/i, ''))} <span class="muted">${mb(b.audioSize)}</span>` : '💾 التسليم على فلاشة من الكونترول'}</div>
      ${b.mixNote ? `<div class="muted">${esc(b.mixNote)}</div>` : ''}</div></div>`;
  else st = `<div class="li">${ic('clock')}<div class="grow1 muted">المكساج النهائي لم يُنجز بعد</div></div>`;
  return `<div class="sec">${ic('audio')} المكساج والنشر</div><div class="card">${st}
    ${canGet && b.mixStatus !== null ? `<button class="btn" style="width:calc(100% - 1.2rem);margin:.2rem .6rem .7rem" data-a="auSend">${ic('download')} إرسال المادة لمحادثتي</button>` : ''}
    ${isPub && b.mixStatus === 'ready' ? `<button class="btn gold" style="width:calc(100% - 1.2rem);margin:0 .6rem .7rem" data-a="received">${ic('check')} تم الاستلام</button>` : ''}
    ${canMix && b.mixStatus !== 'received' ? `<button class="btn gold" style="width:calc(100% - 1.2rem);margin:0 .6rem .7rem" data-a="mixOpen">${ic('audio')} ${b.mixStatus === 'ready' ? 'تعديل المادة / استبدال الملف' : 'المكساج النهائي جاهز'}</button>` : ''}
  </div>`;
}

let MX = null;
function openMix() {
  const b = App.sheetB; if (!b) return;
  closeSheet();
  MX = { b, how: b.mixStatus === 'ready' && !b.audioFileId ? 'usb' : 'file', file: null, busy: false, pct: 0, note: b.mixNote || '' };
  MX.el = pushPage('', 'slide', () => { MX = null; });
  renderMix();
}
function renderMix() {
  if (!MX) return;
  const { b } = MX;
  const n = $('#mxNote', MX.el); if (n) MX.note = n.value;
  MX.el.innerHTML = `<div class="bar"><button class="ib" data-a="back">${ic('back')}</button><h1>المكساج النهائي</h1><span class="sp"></span></div>
    <div class="scroll">
      <div class="card" style="margin-top:.9rem"><div class="li">${ic('radio')}<div class="grow1"><div class="v">${esc(b.title || b.entity)}${b.episode ? ' — ' + esc(b.episode) : ''}</div>
        <div class="muted">${esc(b.studio)} • ${D.day(b.start)} ${D.dmy(b.start)} • ${D.hm(b.start)}</div></div></div></div>
      ${b.live ? `<p class="muted" style="margin:0 .9rem .6rem">سيتم أيضاً تعليم التسجيل كمنجز.</p>` : ''}
      <div class="sec">${ic('audio')} تسليم المادة للناشر</div>
      <div class="seg" style="margin-top:0">
        <button class="${MX.how === 'file' ? 'on' : ''}" data-a="mxHow" data-v="file">${ic('upload')} إرسال الملف عبر البوت</button>
        <button class="${MX.how === 'usb' ? 'on' : ''}" data-a="mxHow" data-v="usb">💾 على فلاشة</button></div>
      ${MX.how === 'file'
        ? `<p style="margin:.7rem .9rem;line-height:1.8">اضغط الزر أدناه ليُفتح البوت وترسل الملف الصوتي (بأي حجم، حتى ملفات WAV الطويلة).<br>يصل الملف إلى الناشر مباشرة، ويُعلَّم «المكساج جاهز» تلقائياً.<br><span class="muted">يمكنك كتابة ملاحظة للناشر مع الملف في البوت.</span></p>`
        : `<p style="margin:.7rem .9rem">سيصل إلى الناشر إشعار بأن المادة جاهزة وتُستلم منك على ذاكرة خارجية (فلاشة).</p>
      <div class="fld" style="margin-top:.6rem"><label>ملاحظة للناشر (اختياري)</label><textarea class="inp" id="mxNote" placeholder="مثال: المدة 28 دقيقة، النسخة النهائية بعد التعديل">${esc(MX.note)}</textarea></div>`}
      ${MX.busy && MX.pct ? `<div class="pbar"><i style="width:${Math.round(MX.pct * 100)}%"></i><span>${Math.round(MX.pct * 100)}%</span></div>` : ''}
      <button class="btn gold" data-a="mxSave" ${MX.busy ? 'disabled' : ''}>${ic(MX.how === 'file' ? 'upload' : 'check')} ${MX.busy ? 'لحظة...' : MX.how === 'file' ? 'فتح البوت لإرسال الملف' : 'المادة جاهزة — أبلغ الناشر'}</button>
      <div style="height:2rem"></div></div>`;
}
async function mixSave() {
  const { b } = MX;
  if (MX.how === 'file') return sendViaBot(b.id, 'audio');
  const n = $('#mxNote', MX.el); if (n) MX.note = n.value;
  const keepOld = MX.how === 'file' && !MX.file && b.audioPath;
  if (MX.how === 'file' && !MX.file && !keepOld) return toast('اختر الملف الصوتي أو اختر «على فلاشة»', null, true);
  MX.busy = true; MX.pct = 0; renderMix();
  try {
    let path = null, name = null, size = null;
    if (MX.how === 'file') {
      if (MX.file) {
        path = await API.uploadMedia(b.id, MX.file, (p) => { if (MX) { MX.pct = p; renderMix(); } });
        name = MX.file.name; size = MX.file.size;
      } else { path = b.audioPath; name = b.audioName; size = b.audioSize; }
    }
    const old = await API.rpc('mark_mix_ready', { p_booking: b.id, p_path: path, p_name: name, p_size: size, p_note: MX.note.trim() || null });
    if (old) API.deleteMedia(old);
    toast('تم إبلاغ الناشر بأن المادة جاهزة ✓');
    popPage(); refreshViews(); openBooking(b.id);
  } catch (e) {
    if (MX) { MX.busy = false; MX.pct = 0; renderMix(); }
    toast(errText(e), null, true);
  }
}
async function markReceived() {
  const b = App.sheetB; if (!b) return;
  const ok = await dialog({
    title: 'تم استلام المادة',
    text: b.audioPath ? 'تأكد من تنزيل الملف الصوتي. بعد التأكيد سيُحذف من الخادم لتوفير المساحة.' : 'تأكيد استلام المادة من الكونترول (على فلاشة)؟',
    ok: 'تأكيد الاستلام',
  });
  if (!ok) return;
  try {
    const path = await API.rpc('mark_received', { p_booking: b.id });
    if (path && !String(path).endsWith('/tg')) await API.deleteMedia(path);
    toast('تم الاستلام وإبلاغ الكونترول ✓'); refreshViews();
  } catch (e) { toast(errText(e), null, true); }
}
function audioGet(mode) {
  const b = App.sheetB; if (!b?.audioPath) return;
  const ext = b.audioPath.split('.').pop();
  const name = `${(b.title || b.entity)}${b.episode ? ' - ' + b.episode : ''} ${b.start.getDate()}-${b.start.getMonth() + 1}.${ext}`;
  toast(mode === 'save' ? 'جارٍ التنزيل...' : 'جارٍ تجهيز الملف...');
  API.getFile('media', b.audioPath, name, mode).catch((e) => toast(errText(e), null, true));
}

// النشر: قائمة الناشر
function renderPublish(el) {
  const all = App.tasks;
  let body;
  if (!all) body = '<div class="spin"></div>';
  else {
    const groups = [
      ['جاهزة للنشر', 'audio', all.filter((b) => b.mixStatus === 'ready'), true],
      ['بانتظار المكساج', 'clock', all.filter((b) => b.isDone && !b.mixStatus).reverse(), false],
      ['التسجيلات القادمة', 'cal', all.filter((b) => b.live), false],
      ['مستلمة', 'done', all.filter((b) => b.mixStatus === 'received').reverse().slice(0, 30), false],
    ].filter((g) => g[2].length);
    body = groups.length ? groups.map(([t, i, list, hl]) => `<div class="sec">${ic(i)} ${t} (${list.length})</div>` + list.map((b) => `
      <div class="card tk ${hl ? 'hl' : ''}" data-a="open" data-id="${b.id}">
        <div class="dt ${b.mixStatus === 'received' ? 'done' : b.mixStatus === 'ready' ? 'ok' : b.state}"><b>${b.start.getDate()}</b><span>${AR_MONTHS[b.start.getMonth()]}</span></div>
        <div style="flex:1;min-width:0"><div class="e">${esc(b.title || b.entity)}${b.episode ? ` — <span style="font-weight:500">${esc(b.episode)}</span>` : ''}</div>
          <div class="muted">${esc(b.studio)} • ${D.hm(b.start)} - ${D.hm(b.end)} • ${esc(b.dept)}</div>
          <div style="font-size:.78rem;margin-top:.15rem;color:var(--gold2);font-weight:700">${b.mixStatus === 'ready' ? (b.audioPath ? '🎧 الملف مرفوع ' + mb(b.audioSize) : '💾 على فلاشة') + ' • الكونترول: ' + esc(b.mixBy || b.control || '—')
            : b.mixStatus === 'received' ? 'استلمها ' + esc(b.receivedBy || '') : 'الكونترول: ' + esc(b.control || '—')}</div></div>
        ${ic('next')}</div>`).join('')).join('')
      : `<div class="empty">${ic('audio')}لا توجد مواد حالياً</div>`;
  }
  el.innerHTML = `<div class="bar"><span class="sp"></span><h1>مواد النشر</h1><span class="sp"></span></div><div class="scroll">${body}<div style="height:1rem"></div></div>`;
}


// ---------- تلغرام: الملفات عبر البوت ----------
async function sendViaBot(bookingId, kind) {
  try {
    await API.fn('pending', { booking: bookingId, kind });
    toast(kind === 'script' ? 'أرسل ملف الوورد في محادثة البوت الآن' : 'أرسل الملف الصوتي في محادثة البوت الآن');
    setTimeout(() => TGA?.close?.(), 900);
  } catch (e) { toast(errText(e), null, true); }
}
async function sendToChat(kind, btn) {
  const b = App.sheetB; if (!b) return;
  if (btn) btn.disabled = true;
  try { await API.fn('send_file', { booking: b.id, kind }); toast('وصلك الملف في محادثة البوت ✓'); TGA?.HapticFeedback?.notificationOccurred?.('success'); }
  catch (e) { toast(errText(e), null, true); }
  if (btn) btn.disabled = false;
}
async function sendReport(blob, name, mime, caption) {
  toast('جارٍ الإرسال إلى محادثتك...');
  try { await API.fn('report', { name, mime, caption, b64: await blobToB64(blob) }); toast('وصل التقرير إلى محادثة البوت ✓'); }
  catch (e) { toast(errText(e), null, true); }
}
async function standaloneReport(html) {
  try {
    const blob = await (await fetch('img/logo_h_dark.png')).blob();
    const uri = 'data:image/png;base64,' + await blobToB64(blob);
    html = html.replace('src="img/logo_h_dark.png"', `src="${uri}"`);
  } catch (e) {}
  return html.replace(/@font-face\{[^}]*\}/g, '').replace("font-family:T,Arial", "font-family:Tahoma,Arial");
}
function syncBack() {
  const bb = TGA?.BackButton; if (!bb) return;
  const show = !!dlgClose || !!App.sheetId || App.stack.length > 0 || (App.ready && App.tab !== 'month');
  try { show ? bb.show() : bb.hide(); } catch (e) {}
}
setInterval(syncBack, 250);

// ---------- الأحداث ----------
const ACTIONS = {
  retry: () => boot(),
  logout: () => logout(),
  toggleSignup: () => { signup = !signup; renderLogin(); },
  doLogin: () => doLogin(),
  tab: (d) => { if (App.tab === d.t && !App.stack.length) return; closeSheet(); showTab(d.t); },
  mShift: (d) => { App.month = new Date(App.month.getFullYear(), App.month.getMonth() + +d.n, 1); App.monthData = []; loadMonth(); },
  mStudio: (d) => { App.studio = +d.v; loadMonth(); },
  openWeek: (d, el) => openWeek(+d.i, el),
  wStudio: (d) => { App.week.studio = +d.v; loadWeek(); },
  cell: (d) => cellTap(+d.d, +d.h),
  fab: () => {
    const now = new Date();
    const day = App.week.days.find((x) => D.only(x) >= D.only(now)) || App.week.days[0];
    const h = D.same(day, now) ? Math.min(Math.max(now.getHours() + 1, CFG.START_H), CFG.END_H - 1) : 10;
    openForm(new Date(day.getFullYear(), day.getMonth(), day.getDate(), h), App.week.studio);
  },
  back: () => popPage(),
  fStudio: (d) => { fRead(); F.studio = +d.v; renderForm(); draftSave(); },
  fPres: (d) => { fRead(); F.pres.has(d.id) ? F.pres.delete(d.id) : F.pres.add(d.id); renderForm(); draftSave(); },
  fClear: () => {
    DRAFT.del(F.key);
    const keep = { studio: F.studio, date: F.date, fh: F.fh, fm: F.fm, th: F.th, tm: F.tm, req: F.req, el: F.el, key: F.key };
    Object.assign(F, { control: isCC() ? App.me.id : '', pres: new Set(), entity: '', title: '', notes: '', episode: '', guest: '', phone: '', prog: '', restored: false }, keep);
    if (F.req) { Object.assign(F, { entity: F.req.entity || '', title: F.req.title || '', episode: F.req.episode || '', guest: F.req.guestName || '', phone: F.req.guestPhone || '', notes: F.req.notes || '' }); initProg(F); }
    renderForm();
  },
  rqClear: () => { DRAFT.del('rq'); Object.assign(RQ, { assignee: '', entity: '', title: '', episode: '', guest: '', phone: '', notes: '', prog: '', restored: false }); renderReqForm(); },
  fSave: () => fSave(),
  open: (d) => openBooking(d.id),
  closeSheet: () => closeSheet(),
  ready: (d) => act(() => API.rpc('set_readiness', { p_booking: d.id, p_ready: true, p_note: null }), 'تم تأكيد الاستعداد ✓'),
  notReady: async (d) => {
    const note = await dialog({ title: 'غير مستعد', text: 'سيتم إبلاغ المنسق والمعنيين.', input: { ph: 'السبب (اختياري)' }, ok: 'إرسال' });
    if (note === null) return;
    act(() => API.rpc('set_readiness', { p_booking: d.id, p_ready: false, p_note: note || null }), 'تم إبلاغ المنسق');
  },
  done: async (d) => {
    if (await dialog({ title: 'إنجاز المهمة', text: 'تأكيد إنجاز التسجيل؟ سيظهر لجميع المستخدمين أنه أُنجز.' }))
      act(() => API.rpc('mark_done', { p_booking: d.id }), 'تم إنجاز المهمة ✓');
  },
  cancelB: async (d) => {
    if (await dialog({ title: 'إلغاء الحجز', text: 'هل تريد إلغاء هذا الحجز؟ سيتم إبلاغ الجميع.', ok: 'إلغاء الحجز', cancel: 'تراجع' })) {
      await act(() => API.rpc('cancel_booking', { p_booking: d.id }), 'تم إلغاء الحجز');
      closeSheet();
    }
  },
  ntab: (d) => { App.ntab = d.v; renderNotifs(); },
  nOpen: (d) => {
    const n = App.notifs.find((x) => x.id === d.id);
    if (n && !n.read) { n.read = true; renderNav(); renderNotifs(); API.markRead(n.id).catch(() => {}); }
    if (n?.bookingId) openBooking(n.bookingId);
    else if (n?.requestId) openRequest(n.requestId);
  },
  readAll: () => { App.notifs.forEach((n) => { n.read = true; }); renderNav(); renderNotifs(); API.markAllRead().catch(() => {}); },
  editName: async () => {
    const v = await dialog({ title: 'تعديل الاسم', input: { value: App.me.full_name }, ok: 'حفظ' });
    if (!v || v.length < 3) return;
    try { await API.updateName(v); await loadPeople(); renderMe(); toast('تم حفظ الاسم'); } catch (e) { toast(errText(e), null, true); }
  },
  theme: (d) => { S.theme = d.v; save(); applyTheme(); renderMe(); },
  nPerm: () => N && N.notifPerm(),
  users: () => openUsers(),
  alAdd: () => allowAdd(),
  alDel: async (d) => {
    if (!(await dialog({ title: 'حذف من القائمة', text: `حذف @${d.u}؟ لن يتمكن من الدخول.`, ok: 'حذف' }))) return;
    try { await API.req('DELETE', `tg_allowlist?username=eq.${encodeURIComponent(d.u)}`); } catch (e) { toast(errText(e), null, true); }
    App.stack[App.stack.length - 1]?.el._reload?.();
  },
  adToggle: async (d) => {
    try { await API.rpc('admin_set_admin', { p_user: d.uid, p_admin: d.v === '1' }); toast('تم'); } catch (e) { toast(errText(e), null, true); }
    App.stack[App.stack.length - 1]?.el._reload?.();
  },
  fFilePick: () => $('#fFile', F.el).click(),
  fFileClear: () => { fRead(); F.file = null; renderForm(); },
  scPick: () => $('#scFile').click(),
  scOpen: () => scriptGet('open'),
  scSave: () => scriptGet('save'),
  scSend: (d, el) => sendToChat('script', el),
  scBot: () => sendViaBot(App.sheetB.id, 'script'),
  auSend: (d, el) => sendToChat('audio', el),
  editB: () => openEdit(),
  mixOpen: () => openMix(),
  mxHow: (d) => { MX.how = d.v; renderMix(); },
  mxPick: () => $('#mxFile', MX.el).click(),
  mxSave: () => mixSave(),
  received: () => markReceived(),
  auOpen: () => audioGet('open'),
  auSave: () => audioGet('save'),
  editSave: (d, el) => editSave(d.id, el),
  rqNew: () => openReqForm(),
  rqSave: () => rqSave(),
  openReq: (d) => openRequest(d.id),
  rqSchedule: () => rqSchedule(),
  rqBot: () => App.sheetR && sendReqViaBot(App.sheetR.id),
  rqSend: async (d, el) => {
    const r = App.sheetR; if (!r) return; el.disabled = true;
    try { await API.fn('send_file', { request: r.id }); toast('وصلك الملف في محادثة البوت ✓'); } catch (e) { toast(errText(e), null, true); }
    el.disabled = false;
  },
  rqCancel: async () => {
    const r = App.sheetR; if (!r) return;
    if (!(await dialog({ title: 'إلغاء الطلب', text: 'هل تريد إلغاء طلب الحجز؟ سيصل إشعار إلى المنسق المكلّف.', ok: 'إلغاء الطلب', cancel: 'تراجع' }))) return;
    try { await API.rpc('cancel_request', { p_request: r.id }); toast('تم إلغاء الطلب'); closeSheet(); loadTasks(true); } catch (e) { toast(errText(e), null, true); }
  },
  rqReassign: () => rqReassign(),
  rqPick: async (d) => {
    const r = App.sheetR; if (!r) return;
    try { await API.rpc('reassign_request', { p_request: r.id, p_assignee: d.id }); toast('تم تحويل الطلب ✓'); loadTasks(true); openRequest(r.id); } catch (e) { toast(errText(e), null, true); }
  },
  rMode: (d) => { R.mode = d.v; R.anchor = new Date(); R.data = null; loadReport(); },
  rShift: (d) => {
    const a = R.anchor, n = +d.n;
    R.anchor = R.mode === 'week' ? D.add(a, 7 * n) : new Date(a.getFullYear(), a.getMonth() + n, 1);
    R.data = null; loadReport();
  },
  rStudio: (d) => { R.studio = +d.v; R.data = null; loadReport(); },
  rDept: (d) => { R.dept = d.v; renderReport(); },
  rXlsx: async () => {
    if (!R.data) return;
    const t = rTitles();
    sendReport(buildXlsx(t.title, t.sub, rList(), t.footer), t.file + '.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${t.title} — ${t.sub}`);
  },
  rPrint: async () => {
    if (!R.data) return;
    const t = rTitles();
    const html = await standaloneReport(buildReportHtml(t.title, t.sub, rList(), t.footer));
    sendReport(new Blob([html], { type: 'text/html' }), t.file + ' (للطباعة).html', 'text/html',
      'افتح الملف واختر «طباعة» أو «حفظ بصيغة PDF» — ' + t.title);
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (!el) return;
  const f = ACTIONS[el.dataset.a];
  if (f) f(el.dataset, el);
});
document.addEventListener('input', (e) => { if (e.target.closest('.page')) draftSave(); });
document.addEventListener('change', (e) => {
  const id = e.target.id;
  if (F && F.el.contains(e.target) && ['fDate', 'fFh', 'fFm', 'fTh', 'fTm', 'fEnt', 'fProg'].includes(id)) { fRead(); renderForm(); }
  if (RQ && RQ.el.contains(e.target) && ['rqEnt', 'rqProg'].includes(id)) { rqRead(); renderReqForm(); }
  if (ED && ED.el.contains(e.target) && ['eEnt', 'eProg'].includes(id)) { edRead(); renderEdit(); }
  if (e.target.closest('.page')) draftSave();
  if (e.target.id === 'fFile' && F) { const f = e.target.files[0]; if (checkWord(f)) { fRead(); F.file = f; renderForm(); } }
  if (e.target.id === 'mxFile' && MX) {
    const f = e.target.files[0];
    if (f && f.size > 50 * 1024 * 1024) toast('الملف أكبر من 50 ميغابايت — سلّمه على ذاكرة خارجية (فلاشة)', null, true);
    else if (f) { MX.file = f; renderMix(); }
  }
  if (e.target.id === 'scFile') { const f = e.target.files[0]; e.target.value = ''; scriptUpload(f); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && $('#lgBtn') && !App.ready) doLogin(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && App.ready) tick(); });

// زر الرجوع بالجوال
window.__back = () => {
  if (dlgClose) { dlgClose(); return true; }
  if (App.sheetId) { closeSheet(); return true; }
  if (App.stack.length) { popPage(); return true; }
  if (App.ready && App.tab !== 'month') { showTab('month'); return true; }
  return false;
};
window.__nfPerm = () => { if (App.tab === 'me') renderMe(); };
window.__fileDone = () => {};

// يستدعيها الغلاف (أندرويد)
App.openFromNotif = (id) => openBooking(id);
App.onResume = () => { if (App.ready) tick(); };
window.App = App;

boot();
