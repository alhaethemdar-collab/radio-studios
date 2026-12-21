-- =====================================================================
--  تحديث v4 — التطبيق داخل تلغرام (Mini App + بوت)
--  شغّل بعد schema.sql و v2 و v3
-- =====================================================================

create extension if not exists pg_net;

-- ---------- حساب تلغرام ----------
alter table public.profiles
  add column if not exists tg_id       bigint unique,
  add column if not exists tg_username text,
  add column if not exists tg_state    jsonb;        -- ملف منتظر من البوت: {booking, kind, until}

-- ---------- رمز قصير لكل حجز (#1001) + معرّفات ملفات تلغرام ----------
create sequence if not exists public.booking_code_seq start 1001;
alter table public.bookings
  add column if not exists code             int unique default nextval('public.booking_code_seq'),
  add column if not exists script_file_id   text,
  add column if not exists script_file_type text,
  add column if not exists audio_file_id    text,
  add column if not exists audio_file_type  text;
update public.bookings set code = nextval('public.booking_code_seq') where code is null;

-- ---------- إعدادات خاصة (رابط الدالة وسر الإرسال) — مخفية عن التطبيق ----------
create schema if not exists private;
create table if not exists private.settings (key text primary key, value text not null);
revoke all on schema private from public, anon, authenticated;

-- =====================================================================
--  كل إشعار جديد ← دالة البوت (بتبعته رسالة تلغرام)
-- =====================================================================
create or replace function public.tg_push() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_url text; v_secret text;
begin
  select value into v_url from private.settings where key = 'tg_function_url';
  select value into v_secret from private.settings where key = 'push_secret';
  if v_url is null or v_secret is null then return new; end if;
  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
    body := jsonb_build_object('type', 'notification', 'record', to_jsonb(new))
  );
  return new;
exception when others then
  return new;   -- الإشعار بيضل بالتطبيق حتى لو فشل الإرسال
end $$;

drop trigger if exists notifications_tg_push on public.notifications;
create trigger notifications_tg_push after insert on public.notifications
  for each row execute function public.tg_push();

-- ---------- تنفيذ دالة «كأنه المستخدم» (للبوت) ----------
create or replace function public.tg_act_as(p_uid uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
end $$;

-- =====================================================================
--  نص إشعار المكساج: الملف مرفق مع الرسالة
-- =====================================================================
create or replace function public.mark_mix_ready(
  p_booking uuid, p_path text default null, p_name text default null,
  p_size bigint default null, p_note text default null
) returns text
language plpgsql security definer set search_path = public as $$
declare
  me public.profiles; b public.bookings; v_studio text; v_what text; v_how text; v_old text;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if b.status = 'cancelled' then raise exception 'الحجز ملغى'; end if;
  if not (b.control_id = me.id or me.role::text = 'control_coordinator' or me.is_admin) then
    raise exception 'المكساج من مهام الكونترول المكلّف بالحجز' using errcode = '42501';
  end if;
  if p_path is not null and (public.script_booking(p_path) is distinct from p_booking) then
    raise exception 'مسار الملف غير صالح';
  end if;
  select name into v_studio from public.studios where id = b.studio_id;
  if b.status = 'scheduled' then
    update public.bookings set status = 'done', done_by = me.id, done_at = now() where id = p_booking;
    insert into public.notifications(user_id,booking_id,kind,title,body)
    select p.id, p_booking, 'done', 'تم إنجاز المهمة ✔ — ' || v_studio,
           public.ar_slot(b.start_at,b.end_at) || ' لصالح ' || b.entity || ' — بواسطة ' || me.full_name
    from public.profiles p where p.id <> me.id and p.role::text <> 'publisher';
  end if;
  v_old := case when b.audio_path is not null and b.audio_path is distinct from p_path then b.audio_path end;
  if p_path is null then
    update public.bookings set audio_file_id = null, audio_file_type = null where id = p_booking;
  end if;
  update public.bookings set
     mix_status = 'ready', mix_at = now(), mix_by = me.id, mix_note = nullif(trim(p_note),''),
     audio_path = p_path, audio_name = case when p_path is null then null else nullif(trim(p_name),'') end,
     audio_size = case when p_path is null then null else p_size end,
     received_at = null, received_by = null
   where id = p_booking;
  v_what := coalesce(b.title, b.entity) || coalesce(' — ' || b.episode, '');
  v_how  := case when p_path is not null then 'الملف الصوتي مرفق 🎧' else 'التسليم على فلاشة من الكونترول ' || me.full_name end;
  insert into public.notifications(user_id,booking_id,kind,title,body,is_important)
  select p.id, p_booking, 'mix', 'المادة جاهزة للنشر 🎧',
         v_what || ' | ' || public.ar_slot(b.start_at,b.end_at) || ' | ' || v_how
         || coalesce(' | ' || nullif(trim(p_note),''), ''), true
  from public.profiles p where p.role::text = 'publisher' and p.id <> me.id;
  if b.created_by <> me.id then
    insert into public.notifications(user_id,booking_id,kind,title,body)
    values (b.created_by, p_booking, 'mix', 'المكساج النهائي جاهز — ' || me.full_name, v_what || ' | ' || v_how);
  end if;
  return v_old;
end $$;

-- =====================================================================
--  التطبيق: «أرسل الملف عبر البوت» — البوت بينتظر الملف 30 دقيقة
-- =====================================================================
create or replace function public.tg_set_pending(p_booking uuid, p_kind text)
returns json language plpgsql security definer set search_path = public as $$
declare me public.profiles; b public.bookings; v_p text := p_booking::text || '/tg';
begin
  me := public.my_profile();
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if p_kind = 'script' and not public.can_write_script(v_p) then
    raise exception 'لا تملك صلاحية إرسال سكربت لهذا الحجز' using errcode = '42501';
  elsif p_kind = 'audio' and not public.can_write_media(v_p) then
    raise exception 'إرسال المادة الصوتية من مهام الكونترول المكلّف' using errcode = '42501';
  elsif p_kind not in ('script','audio') then
    raise exception 'نوع غير معروف';
  end if;
  update public.profiles set tg_state = jsonb_build_object('booking', p_booking, 'kind', p_kind,
         'until', extract(epoch from now() + interval '30 minutes'))
   where id = me.id;
  return json_build_object('code', b.code, 'title', coalesce(b.title, b.entity), 'episode', b.episode, 'kind', p_kind);
end $$;

-- =====================================================================
--  التطبيق: «إرسال لمحادثتي» — معرّف الملف إذا مسموح
-- =====================================================================
create or replace function public.file_info(p_booking uuid, p_kind text)
returns json language plpgsql security definer set search_path = public as $$
declare b public.bookings; v_p text := p_booking::text || '/tg';
begin
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if p_kind = 'script' then
    if not public.can_read_script(v_p) then raise exception 'لا تملك صلاحية تنزيل هذا الملف' using errcode = '42501'; end if;
    if b.script_file_id is null then raise exception 'السكربت غير موجود'; end if;
    return json_build_object('file_id', b.script_file_id, 'file_type', coalesce(b.script_file_type,'document'),
      'caption', 'سكربت: ' || coalesce(b.title, b.entity) || coalesce(' — ' || b.episode, '') || ' (#' || b.code || ')');
  elsif p_kind = 'audio' then
    if not public.can_read_media(v_p) then raise exception 'لا تملك صلاحية تنزيل هذا الملف' using errcode = '42501'; end if;
    if b.audio_file_id is null then raise exception 'الملف الصوتي غير موجود'; end if;
    return json_build_object('file_id', b.audio_file_id, 'file_type', coalesce(b.audio_file_type,'document'),
      'caption', '🎧 ' || coalesce(b.title, b.entity) || coalesce(' — ' || b.episode, '') || ' (#' || b.code || ')');
  end if;
  raise exception 'نوع غير معروف';
end $$;

-- =====================================================================
--  البوت: وصل ملف من مستخدم (بالرمز أو بانتظار سابق)
-- =====================================================================
create or replace function public.tg_file_received(
  p_tg_id bigint, p_code int, p_file_id text, p_file_type text,
  p_name text, p_size bigint, p_caption text
) returns json language plpgsql security definer set search_path = public as $$
declare
  me public.profiles; b public.bookings; v_kind text; v_state jsonb; v_p text; v_audio boolean; v_word boolean;
  v_note text;
begin
  select * into me from public.profiles where tg_id = p_tg_id;
  if me.id is null then
    return json_build_object('ok', false, 'msg', 'حسابك غير مسجّل. افتح التطبيق من زر «فتح التطبيق» أولاً.');
  end if;
  perform public.tg_act_as(me.id);

  v_audio := p_file_type in ('audio','voice') or coalesce(p_name,'') ~* '\.(mp3|wav|m4a|aac|ogg|opus|flac|wma)$';
  v_word  := coalesce(p_name,'') ~* '\.(docx?|rtf|odt|pdf)$';
  v_state := me.tg_state;

  if p_code is not null then
    select * into b from public.bookings where code = p_code;
    if b.id is null then return json_build_object('ok', false, 'msg', 'لا يوجد حجز بالرمز #' || p_code); end if;
    v_kind := case when v_audio then 'audio' when v_word then 'script'
                   when v_state->>'booking' = b.id::text then v_state->>'kind' end;
  elsif v_state is not null and (v_state->>'until')::numeric > extract(epoch from now()) then
    select * into b from public.bookings where id = (v_state->>'booking')::uuid;
    v_kind := v_state->>'kind';
  else
    return json_build_object('ok', false, 'msg',
      'لأي حجز هذا الملف؟ أرسله من جديد واكتب رمز الحجز معه (مثال: #1001)، أو اضغط «إرسال عبر البوت» من تفاصيل الحجز في التطبيق.');
  end if;
  if b.id is null then return json_build_object('ok', false, 'msg', 'الحجز غير موجود'); end if;
  if v_kind is null then
    return json_build_object('ok', false, 'msg', 'تعذّر التعرّف على نوع الملف. يجب أن يكون السكربت ملف Word، والمادة ملفاً صوتياً.');
  end if;
  v_p := b.id::text || '/tg';
  v_note := nullif(trim(regexp_replace(coalesce(p_caption,''), '#?\d{3,6}', '', 'g')), '');

  if v_kind = 'script' then
    if not public.can_write_script(v_p) then
      return json_build_object('ok', false, 'msg', 'لا تملك صلاحية إرسال سكربت لهذا الحجز.');
    end if;
    update public.bookings set script_file_id = p_file_id, script_file_type = p_file_type where id = b.id;
    perform public.set_script(b.id, v_p, coalesce(p_name, 'سكربت.docx'));
  else
    if not public.can_write_media(v_p) then
      return json_build_object('ok', false, 'msg', 'إرسال المادة الصوتية من مهام الكونترول المكلّف بالحجز.');
    end if;
    update public.bookings set audio_file_id = p_file_id, audio_file_type = p_file_type where id = b.id;
    perform public.mark_mix_ready(b.id, v_p, coalesce(p_name, 'مادة صوتية'), p_size, v_note);
  end if;

  update public.profiles set tg_state = null where id = me.id;
  return json_build_object('ok', true, 'kind', v_kind, 'code', b.code,
    'msg', case when v_kind = 'script'
                then '✅ وصل السكربت وأُرسل إلى المذيعين والكونترول — ' || coalesce(b.title, b.entity) || ' (#' || b.code || ')'
                else '✅ وصلت المادة وأُرسلت إلى الناشر — ' || coalesce(b.title, b.entity) || ' (#' || b.code || ')' end);
end $$;

-- ---------- صلاحيات ----------
revoke execute on function public.tg_file_received(bigint,int,text,text,text,bigint,text) from public, anon, authenticated;
revoke execute on function public.tg_act_as(uuid) from public, anon, authenticated;
grant execute on function public.tg_set_pending(uuid,text) to authenticated;
grant execute on function public.file_info(uuid,text) to authenticated;
do $$ begin
  grant execute on function public.tg_file_received(bigint,int,text,text,text,bigint,text) to service_role;
  grant execute on function public.tg_act_as(uuid) to service_role;
exception when undefined_object then null; end $$;

select 'تم تحديث v4 (تلغرام) ✔' as result;

-- مشاريع Supabase الجديدة ما بتعطي service_role صلاحيات تلقائية (دالة البوت بتحتاجها)
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
