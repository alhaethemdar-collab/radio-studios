-- =====================================================================
--  تحديث v8
--  1) جهة الحجز صارت قسم من أربعة (قسم البرامج/الأخبار/الإنتاج الصوتي/الأناشيد) والقسم بينحسب منها
--  2) تذكير قبل ربع ساعة من التسجيل للكونترول والمذيعين (كل دقيقة عبر pg_cron)
--  3) إخفاء الحسابات غير الفعّالة (profiles.active) + تصحيح صلاحية حساب المدير
--  4) رسائل البوت بالفصحى
-- =====================================================================

-- ---------- 1) القسم من جهة الحجز ----------
create or replace function public.bookings_set_dept() returns trigger
language plpgsql as $$
begin
  if new.entity like 'قسم %' then new.dept := substr(new.entity, 5); end if;
  return new;
end $$;
drop trigger if exists bookings_set_dept on public.bookings;
create trigger bookings_set_dept before insert or update of entity on public.bookings
  for each row execute function public.bookings_set_dept();

create or replace function public.create_booking(
  p_studio smallint, p_start timestamptz, p_end timestamptz,
  p_entity text, p_title text, p_notes text,
  p_control uuid, p_presenters uuid[],
  p_episode text default null, p_guest_name text default null, p_guest_phone text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me       public.profiles;
  v_id     uuid;
  v_studio text;
  v_slot   text;
  v_names  text;
  v_ctrl   text;
  v_what   text;
  v_pres   uuid[] := coalesce(p_presenters, '{}');
begin
  me := public.my_profile();
  if me.id is null or not public.role_can_book(me.role::text) then
    raise exception 'ليس لديك صلاحية حجز الاستديو' using errcode = '42501';
  end if;
  if coalesce(trim(p_entity),'') = '' then raise exception 'يجب تحديد الجهة'; end if;
  if p_control is not null and not exists
     (select 1 from public.profiles where id = p_control and public.role_is_control(role::text)) then
    raise exception 'الكنترول المحدد غير صالح';
  end if;

  insert into public.bookings(studio_id,start_at,end_at,entity,title,notes,created_by,control_id,dept,episode,guest_name,guest_phone)
  values (p_studio, p_start, p_end, trim(p_entity), nullif(trim(p_title),''), nullif(trim(p_notes),''), me.id, p_control,
          public.role_dept(me.role::text), nullif(trim(p_episode),''), nullif(trim(p_guest_name),''), nullif(trim(p_guest_phone),''))
  returning id into v_id;

  insert into public.booking_presenters(booking_id, presenter_id)
  select distinct v_id, x from unnest(v_pres) x on conflict do nothing;

  select name into v_studio from public.studios where id = p_studio;
  v_slot := public.ar_slot(p_start, p_end);
  v_what := coalesce(nullif(trim(p_title),'') || coalesce(' — ' || nullif(trim(p_episode),''), '') || ' | ', '');
  select string_agg(full_name, '، ') into v_names from public.profiles where id = any(v_pres);
  select full_name into v_ctrl from public.profiles where id = p_control;

  if p_control is not null and p_control <> me.id then
    insert into public.notifications(user_id,booking_id,kind,title,body,is_important)
    values (p_control, v_id, 'assignment', 'مهمة كونترول — ' || v_studio,
            v_what || v_slot || ' لصالح ' || trim(p_entity) || coalesce(' | المذيعون: ' || v_names, ''), true);
  end if;

  insert into public.notifications(user_id,booking_id,kind,title,body,is_important)
  select distinct x, v_id, 'assignment', 'موعد تسجيل جديد — ' || v_studio,
         v_what || v_slot || ' لصالح ' || trim(p_entity) || coalesce(' | الكونترول: ' || v_ctrl, '')
         || coalesce(' | الضيف: ' || nullif(trim(p_guest_name),''), '') || ' — يرجى تأكيد الاستعداد', true
  from unnest(v_pres) x where x <> me.id;

  insert into public.notifications(user_id,booking_id,kind,title,body)
  select p.id, v_id, 'occupancy', 'إشغال ' || v_studio,
         v_slot || ' لصالح ' || trim(p_entity) || case when trim(p_entity) like 'قسم %' then '' else ' (' || public.role_dept(me.role::text) || ')' end
  from public.profiles p
  where p.id <> me.id and p.id is distinct from p_control and not (p.id = any(v_pres));

  return v_id;
end $$;

-- ---------- 2) تذكير قبل ربع ساعة ----------
alter table public.bookings add column if not exists soon_sent boolean not null default false;

create or replace function public.send_soon_reminders()
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  with due as (
    update public.bookings b set soon_sent = true
    where b.status = 'scheduled' and not b.soon_sent
      and b.start_at > now() and b.start_at <= now() + interval '15 minutes'
    returning b.*
  )
  insert into public.notifications(user_id, booking_id, kind, title, body, is_important)
  select x.u, d.id, 'soon', '⏰ يبدأ التسجيل بعد ربع ساعة — ' || s.name,
         coalesce(d.title || ' — ', '') || public.ar_slot(d.start_at, d.end_at) || ' لصالح ' || d.entity
         || ' — يُرجى الاستعداد والتوجّه إلى الاستديو', true
  from due d
  join public.studios s on s.id = d.studio_id
  cross join lateral (
    select d.control_id as u
    union select bp.presenter_id from public.booking_presenters bp where bp.booking_id = d.id
  ) x
  where x.u is not null;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.send_soon_reminders() from public, anon, authenticated;

-- الحجوزات اللي موعدها فات ما بيوصلها تذكير
update public.bookings set soon_sent = true where start_at <= now() + interval '15 minutes';

do $cron$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('soon-booking-reminder', '* * * * *', 'select public.send_soon_reminders()');
  end if;
end $cron$;

-- ---------- 3) الحسابات ----------
alter table public.profiles add column if not exists active boolean not null default true;
-- حساب الإيميل القديم للمدير (من أيام نسخة الـ APK)
update public.profiles set active = false, is_admin = false where id = '593b14a1-96c6-4523-a463-00ca188b8eea';
-- المدير: منسق + مدير (مو كونترول)
update public.profiles set role = 'coordinator', is_admin = true where tg_id = 8339202059;
update public.tg_allowlist set role = 'coordinator', is_admin = true where username = 'abo_haethem';

-- ---------- 4) رسائل البوت بالفصحى ----------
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

create or replace function public.admin_set_admin(p_user uuid, p_admin boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.i_am_admin() then raise exception 'هذه العملية للمدير فقط' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'لا يمكنك تغيير صلاحية المدير لحسابك'; end if;
  update public.profiles set is_admin = p_admin where id = p_user;
end $$;

create or replace function public.tg_request_file(
  p_tg_id bigint, p_code int, p_file_id text, p_file_type text, p_name text
) returns json language plpgsql security definer set search_path = public as $$
declare me public.profiles; r public.booking_requests; v_state jsonb;
begin
  select * into me from public.profiles where tg_id = p_tg_id;
  if me.id is null then return null; end if;
  v_state := me.tg_state;
  if p_code is not null then
    select * into r from public.booking_requests where code = p_code;
  elsif v_state ? 'request' and (v_state->>'until')::numeric > extract(epoch from now()) then
    select * into r from public.booking_requests where id = (v_state->>'request')::uuid;
  end if;
  if r.id is null then return null; end if;
  if r.status <> 'open' then
    return json_build_object('ok', false, 'msg', 'الطلب #' || r.code || ' ' || case when r.status = 'scheduled' then 'أصبح حجزاً. أرسل السكربت برمز الحجز.' else 'ملغى.' end);
  end if;
  if not (r.created_by = me.id or r.assigned_to = me.id or me.is_admin) then
    return json_build_object('ok', false, 'msg', 'لا تملك صلاحية إرسال سكربت لهذا الطلب.');
  end if;
  update public.booking_requests set script_file_id = p_file_id, script_file_type = p_file_type,
         script_name = coalesce(p_name, 'سكربت.docx'), script_at = now() where id = r.id;
  update public.profiles set tg_state = null where id = me.id;
  -- إشعار للطرف التاني (المنسق المكلّف أو صاحب الطلب) والسكربت مرفق معه
  insert into public.notifications(user_id, request_id, kind, title, body, is_important)
  select u, r.id, 'request_script', 'سكربت طلب الحجز جاهز 📄',
         coalesce(r.title, r.entity) || coalesce(' — ' || r.episode, '') || ' (طلب #' || r.code || ')', true
  from (select r.assigned_to u union select r.created_by) x where u <> me.id;
  return json_build_object('ok', true, 'msg', '✅ وصل السكربت لطلب الحجز — ' || coalesce(r.title, r.entity) || ' (طلب #' || r.code || ')');
end $$;

select 'تم تحديث v8 ✔' as result;
