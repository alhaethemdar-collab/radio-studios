// =====================================================================
//  Supabase Edge Function: tg — بوت تلغرام + الدخول بحساب تلغرام
//
//  بيستقبل 3 أنواع طلبات:
//   1) من تلغرام (webhook)     — ترويسة x-telegram-bot-api-secret-token
//   2) من قاعدة البيانات (إشعار جديد) — ترويسة x-push-secret
//   3) من التطبيق: {action: auth | send_file | pending | report | whoami}
//
//  الأسرار (Edge Functions → Secrets):
//   BOT_TOKEN, TG_WEBHOOK_SECRET, PUSH_SECRET, APP_URL
//  (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY بتنعطى تلقائياً)
//  ⚠️ لازم تكون «Verify JWT» مطفية لهالدالة.
// =====================================================================

const env = (k: string) => (globalThis as any).Deno.env.get(k) ?? "";
const SB = env("SUPABASE_URL");
// المفاتيح: القديمة (JWT) أو الجديدة (sb_secret / sb_publishable)
const firstKey = (k: string) => { try { const o = JSON.parse(env(k) || "{}"); return String(Object.values(o)[0] ?? ""); } catch { return ""; } };
const SRV = env("SUPABASE_SERVICE_ROLE_KEY") || firstKey("SUPABASE_SECRET_KEYS");
const ANON = env("SUPABASE_ANON_KEY") || firstKey("SUPABASE_PUBLISHABLE_KEYS");
const BOT = env("BOT_TOKEN");
const HOOK = env("TG_WEBHOOK_SECRET");
const PUSH = env("PUSH_SECRET");
const APP = env("APP_URL");

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (msg: string, status = 400) => json({ error: msg }, status);
const enc = new TextEncoder();
const escH = (s: string) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));

// ---------------- تلغرام ----------------
async function tg(method: string, body: Record<string, unknown>) {
  const r = await fetch(`https://api.telegram.org/bot${BOT}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return r.json();
}
async function tgForm(method: string, form: FormData) {
  const r = await fetch(`https://api.telegram.org/bot${BOT}/${method}`, { method: "POST", body: form });
  return r.json();
}
const SEND_BY_TYPE: Record<string, [string, string]> = {
  audio: ["sendAudio", "audio"], voice: ["sendVoice", "voice"], video: ["sendVideo", "video"], document: ["sendDocument", "document"],
};
function sendFile(chat: number, fileId: string, type: string, caption: string, markup?: unknown) {
  const [m, f] = SEND_BY_TYPE[type] ?? SEND_BY_TYPE.document;
  return tg(m, { chat_id: chat, [f]: fileId, caption: caption.slice(0, 1000), parse_mode: "HTML", reply_markup: markup });
}
const openBtn = (bookingId?: string | null, text = "📋 فتح الحجز") =>
  ({ inline_keyboard: [[{ text, web_app: { url: APP + (bookingId ? `?b=${bookingId}` : "") } }]] });

// ---------------- Supabase ----------------
const srvH: Record<string, string> = SRV.startsWith("ey")
  ? { apikey: SRV, Authorization: `Bearer ${SRV}`, "Content-Type": "application/json" }
  : { apikey: SRV, "Content-Type": "application/json" };
async function srv(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { ...srvH, ...(init.headers ?? {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(t);
  return t ? JSON.parse(t) : null;
}
const srvRpc = (name: string, args: unknown) => srv(`rpc/${name}`, { method: "POST", body: JSON.stringify(args) });
async function userRpc(token: string, name: string, args: unknown) {
  const r = await fetch(`${SB}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const t = await r.text();
  const d = t ? JSON.parse(t) : null;
  if (!r.ok) throw new Error(d?.message || t);
  return d;
}
/** المستخدم صاحب رمز الدخول + ملفه (tg_id, role) */
async function whoFromToken(req: Request) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) throw new Error("no token");
  const r = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error("انتهت الجلسة");
  const u = await r.json();
  const p = (await srv(`profiles?select=id,full_name,role,is_admin,tg_id&id=eq.${u.id}`))[0];
  if (!p?.tg_id) throw new Error("الحساب غير مربوط بتلغرام");
  return { token, profile: p };
}

// ---------------- التحقق من بيانات تلغرام (initData) ----------------
async function hmac(key: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export async function checkInitData(initData: string, botToken: string, maxAgeSec = 86400) {
  const p = new URLSearchParams(initData);
  const hash = p.get("hash");
  if (!hash) throw new Error("no hash");
  p.delete("hash");
  const dcs = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = await hmac(enc.encode("WebAppData"), enc.encode(botToken));
  if (hex(await hmac(secret, enc.encode(dcs))) !== hash) throw new Error("bad signature");
  const age = Date.now() / 1000 - Number(p.get("auth_date") ?? 0);
  if (age > maxAgeSec) throw new Error("expired");
  return JSON.parse(p.get("user") ?? "null") as { id: number; first_name?: string; last_name?: string; username?: string };
}

// ---------------- الدخول ----------------
async function doAuth(initData: string) {
  const u = await checkInitData(initData, BOT);
  if (!u?.id) throw new Error("no user");
  const email = `tg${u.id}@telegram.radio-sy.app`;
  const name = [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username || `tg${u.id}`;
  let prof = (await srv(`profiles?select=id&tg_id=eq.${u.id}`))[0];
  if (!prof) {
    // أول دخول: لازم يكون بقائمة المسموح لهم (بالمعرّف أو بالرقم)
    const keys = [u.username ? u.username.toLowerCase() : null, `id:${u.id}`].filter(Boolean).map((k) => `"${k}"`).join(",");
    const allow = (await srv(`tg_allowlist?select=*&username=in.(${encodeURIComponent(keys)})`))[0];
    if (!allow) {
      throw new Error(`حسابك ${u.username ? "@" + u.username : "(بدون معرّف)"} غير مسموح له بالدخول بعد.\nرقم حسابك: ${u.id}\nأرسل هذا الرقم لإدارة البرامج والإنتاج ليضيفوك.`);
    }
    const fullName = allow.full_name || name;
    let uid: string | undefined;
    const r = await fetch(`${SB}/auth/v1/admin/users`, {
      method: "POST", headers: srvH, body: JSON.stringify({ email, email_confirm: true, user_metadata: { full_name: fullName } }),
    });
    const j = await r.json();
    if (r.ok) uid = j.id;
    else {
      // موجود من محاولة سابقة: منلاقيه بالإيميل
      for (let page = 1; page <= 20 && !uid; page++) {
        const l = await (await fetch(`${SB}/auth/v1/admin/users?page=${page}&per_page=200`, { headers: srvH })).json();
        const found = (l.users ?? []).find((x: any) => x.email === email);
        if (found) uid = found.id;
        if (!l.users?.length) break;
      }
    }
    if (!uid) throw new Error("تعذّر إنشاء الحساب");
    // الملف بينشأ بالـ trigger؛ منتأكد ومنربطه
    const fields = { tg_id: u.id, tg_username: u.username ?? null, full_name: fullName, role: allow.role, is_admin: !!allow.is_admin };
    await srv(`profiles?id=eq.${uid}`, { method: "PATCH", body: JSON.stringify(fields) });
    const chk = await srv(`profiles?select=id&id=eq.${uid}`);
    if (!chk.length) await srv("profiles", { method: "POST", body: JSON.stringify({ id: uid, ...fields }) });
    prof = { id: uid };
  } else {
    await srv(`profiles?id=eq.${prof.id}`, { method: "PATCH", body: JSON.stringify({ tg_username: u.username ?? null }) });
  }
  // جلسة دخول بدون كلمة سر
  const gl = await (await fetch(`${SB}/auth/v1/admin/generate_link`, {
    method: "POST", headers: srvH, body: JSON.stringify({ type: "magiclink", email }),
  })).json();
  const th = gl.hashed_token ?? gl.properties?.hashed_token;
  if (!th) throw new Error("تعذّر إنشاء الجلسة");
  for (const type of ["magiclink", "email"]) {
    const v = await fetch(`${SB}/auth/v1/verify`, {
      method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ type, token_hash: th }),
    });
    if (v.ok) {
      const s = await v.json();
      return { access_token: s.access_token, refresh_token: s.refresh_token, expires_in: s.expires_in, expires_at: s.expires_at, user: { id: s.user?.id ?? prof.id }, tg_id: u.id };
    }
  }
  throw new Error("تعذّر تسجيل الدخول");
}

// ---------------- إشعار جديد ← رسالة تلغرام ----------------
async function onPush(rec: any) {
  const p = (await srv(`profiles?select=tg_id,role&id=eq.${rec.user_id}`))[0];
  if (!p?.tg_id) return;
  if (rec.request_id && !rec.booking_id) {
    const r = (await srv(`booking_requests?select=id,code,script_file_id,script_file_type&id=eq.${rec.request_id}`))[0];
    const text = `<b>${escH(rec.title)}</b>\n${escH(rec.body)}`;
    const markup = { inline_keyboard: [[{ text: "📝 فتح الطلب", web_app: { url: APP + `?r=${rec.request_id}` } }]] };
    if (["request", "request_script"].includes(rec.kind) && r?.script_file_id) {
      const sent = await sendFile(p.tg_id, r.script_file_id, r.script_file_type || "document", text, markup);
      if (sent.ok) return;
    }
    await tg("sendMessage", { chat_id: p.tg_id, text, parse_mode: "HTML", reply_markup: markup, disable_notification: !rec.is_important });
    return;
  }
  let b: any = null;
  if (rec.booking_id) {
    b = (await srv(`bookings?select=id,code,script_file_id,script_file_type,audio_file_id,audio_file_type&id=eq.${rec.booking_id}`))[0];
  }
  const text = `<b>${escH(rec.title)}</b>\n${escH(rec.body)}${b?.code ? `\n<code>#${b.code}</code>` : ""}`;
  const markup = rec.booking_id ? openBtn(rec.booking_id) : undefined;
  if (rec.kind === "script" && b?.script_file_id) {
    const r = await sendFile(p.tg_id, b.script_file_id, b.script_file_type || "document", text, markup);
    if (r.ok) return;
  }
  if (rec.kind === "mix" && b?.audio_file_id && p.role === "publisher") {
    const r = await sendFile(p.tg_id, b.audio_file_id, b.audio_file_type || "document", text, markup);
    if (r.ok) return;
  }
  await tg("sendMessage", {
    chat_id: p.tg_id, text, parse_mode: "HTML", reply_markup: markup, disable_notification: !rec.is_important,
  });
}

// ---------------- رسائل البوت ----------------
async function onUpdate(up: any) {
  const m = up.message;
  if (!m?.from) return;
  const chat = m.chat.id;
  const file = m.document ?? m.audio ?? m.voice ?? m.video;
  if (file) {
    const type = m.document ? "document" : m.audio ? "audio" : m.voice ? "voice" : "video";
    const cap = String(m.caption ?? "");
    const code = (cap.match(/#?(\d{4,6})/) ?? [])[1];
    const name = file.file_name ?? (type === "voice" ? "تسجيل صوتي.ogg" : m.audio?.title ? `${m.audio.title}.mp3` : null);
    let res: any = null;
    try {
      res = await srvRpc("tg_request_file", {
        p_tg_id: m.from.id, p_code: code ? Number(code) : null, p_file_id: file.file_id, p_file_type: type, p_name: name,
      });
    } catch (_) { res = null; }
    if (res) {
      await tg("sendMessage", { chat_id: chat, text: res.msg, reply_to_message_id: m.message_id });
      return;
    }
    try {
      res = await srvRpc("tg_file_received", {
        p_tg_id: m.from.id, p_code: code ? Number(code) : null, p_file_id: file.file_id, p_file_type: type,
        p_name: name, p_size: file.file_size ?? null, p_caption: cap || null,
      });
    } catch (e) {
      res = { ok: false, msg: "حدث خطأ: " + String((e as Error).message).slice(0, 200) };
    }
    await tg("sendMessage", { chat_id: chat, text: res.msg, reply_to_message_id: m.message_id });
    return;
  }
  const text = String(m.text ?? "");
  const known = (await srv(`profiles?select=id,full_name&tg_id=eq.${m.from.id}`))[0];
  await tg("sendMessage", {
    chat_id: chat,
    parse_mode: "HTML",
    text: known
      ? `أهلاً ${escH(known.full_name)} 👋\nافتح التطبيق من الزر أدناه.\n\n📎 لإرسال سكربت أو مادة صوتية: أرسل الملف هنا واكتب رمز الحجز معه (مثال: <code>#1001</code>)، أو اضغط «إرسال عبر البوت» من تفاصيل الحجز.`
      : `أهلاً بك في بوت حجز استديوهات إذاعة الجيش العربي السوري 🎙️\nاضغط «فتح التطبيق» لتسجيل حسابك، ثم يحدد مدير النظام صلاحيتك.`,
    reply_markup: openBtn(null, "🎙️ فتح التطبيق"),
  });
  void text;
}

// ---------------- ربط البوت (مرة وحدة) ----------------
async function setup() {
  const url = `${SB}/functions/v1/tg`;
  return {
    webhook: await tg("setWebhook", { url, secret_token: HOOK, allowed_updates: ["message"], drop_pending_updates: true }),
    menu: await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "فتح التطبيق", web_app: { url: APP } } }),
    commands: await tg("setMyCommands", { commands: [{ command: "start", description: "فتح التطبيق" }] }),
    desc: await tg("setMyDescription", { description: "حجز استديوهات إذاعة الجيش العربي السوري، توزيع المهام، السكربتات والمواد الصوتية. هنا صوت الجيش العربي السوري." }),
    short: await tg("setMyShortDescription", { short_description: "حجز الاستديوهات — إذاعة الجيش العربي السوري" }),
    info: await tg("getWebhookInfo", {}),
  };
}

// ---------------- الخادم ----------------
(globalThis as any).Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (HOOK && req.headers.get("x-telegram-bot-api-secret-token") === HOOK) {
      await onUpdate(await req.json());
      return json({ ok: true });
    }
    if (PUSH && req.headers.get("x-push-secret") === PUSH) {
      const body = await req.json();
      if (body.type === "notification") await onPush(body.record);
      if (body.type === "setup") return json(await setup());
      return json({ ok: true });
    }

    const body = await req.json();
    switch (body.action) {
      case "setup":
        if (!PUSH || body.secret !== PUSH) return fail("forbidden", 403);
        return json(await setup());

      case "auth":
        return json(await doAuth(String(body.initData ?? "")));

      case "send_file": {
        const { token, profile } = await whoFromToken(req);
        const f = body.request
          ? await userRpc(token, "request_file_info", { p_request: body.request })
          : await userRpc(token, "file_info", { p_booking: body.booking, p_kind: body.kind });
        const r = await sendFile(profile.tg_id, f.file_id, f.file_type, escH(f.caption));
        if (!r.ok) return fail("تعذّر الإرسال: " + (r.description ?? ""));
        return json({ ok: true });
      }

      case "pending": {
        const { token, profile } = await whoFromToken(req);
        const p = body.request
          ? await userRpc(token, "tg_set_pending_request", { p_request: body.request })
          : await userRpc(token, "tg_set_pending", { p_booking: body.booking, p_kind: body.kind });
        const what = p.kind === "script" ? "ملف السكربت (Word)" : "الملف الصوتي (المكساج النهائي)";
        await tg("sendMessage", {
          chat_id: profile.tg_id, parse_mode: "HTML",
          text: `📎 أرسل الآن ${what}\n${body.request ? "لطلب الحجز" : "للحلقة"}: <b>${escH(p.title)}</b>${p.episode ? " — " + escH(p.episode) : ""}  <code>#${p.code}</code>\n\nسيبقى البوت بانتظار الملف مدة 30 دقيقة.${p.kind === "audio" ? "\nيمكنك كتابة ملاحظة للناشر مع الملف." : ""}`,
        });
        return json({ ok: true, code: p.code });
      }

      case "report": {
        const { profile } = await whoFromToken(req);
        const ok = ["control_coordinator", "coordinator", "guest_coordinator", "news_coordinator", "presenter_coordinator", "observer"].includes(profile.role) || profile.is_admin;
        if (!ok) return fail("التقارير غير متاحة لحسابك", 403);
        const bytes = Uint8Array.from(atob(String(body.b64 ?? "")), (c) => c.charCodeAt(0));
        if (bytes.length > 20 * 1024 * 1024) return fail("الملف كبير");
        const form = new FormData();
        form.append("chat_id", String(profile.tg_id));
        form.append("caption", String(body.caption ?? "").slice(0, 1000));
        form.append("document", new Blob([bytes], { type: String(body.mime ?? "application/octet-stream") }), String(body.name ?? "report"));
        const r = await tgForm("sendDocument", form);
        if (!r.ok) return fail("تعذّر الإرسال: " + (r.description ?? ""));
        return json({ ok: true });
      }
    }
    return fail("unknown action");
  } catch (e) {
    return fail(String((e as Error).message ?? e));
  }
});
