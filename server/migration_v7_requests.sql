-- =====================================================================
--  تحديث v7 — «طلب حجز بدون موعد»
--  المدير (أو منسق) بيسجّل طلب + سكربت، وبيحدد منسق يكمّل الموعد والمقدم والكونترول
-- =====================================================================

create table if not exists public.booking_requests (
  id               uuid primary key default gen_random_uuid(),
  code             int unique default nextval('public.booking_code_seq'),
  created_by       uuid not null references public.profiles(id),
  assigned_to      uuid not null references public.profiles(id),
  entity           text not null,
  title            text,
  episode          text,
  guest_name       text,
  guest_phone      text,
  notes            text,
  script_file_id   text,
  script_file_type text,
  script_name      text,
  script_at        timestamptz,
  status           text not null default 'open' check (status in ('open','scheduled','cancelled')),
  booking_id       uuid references public.bookings(id),
  created_at       timestamptz not null default now(),
  scheduled_at     timestamptz
);
alter table public.booking_requests enable row level security;
drop policy if exists "requests read" on public.booking_requests;
create policy "requests read" on public.booking_requests for select to authenticated using (true);
grant select on public.booking_requests to authenticated;
grant all on public.booking_requests to service_role;

alter table public.notifications add column if not exists request_id uuid references public.booking_requests(id) on delete cascade;

-- ---------- إنشاء طلب ----------
create or replace function public.create_request(
  p_assignee uuid, p_entity text, p_title text, p_episode text,
  p_guest_name text, p_guest_phone text, p_notes text
) returns uuid language plpgsql security definer set search_path = public as $$
declare me public.profiles; a public.profiles; v_id uuid; v_code int;
begin
  me := public.my_profile();
  if me.id is null or not (me.is_admin or public.role_can_book(me.role::text)) then
    raise exception 'ليس لديك صلاحية إنشاء طلب حجز' using errcode = '42501';
  end if;
  select * into a from public.profiles where id = p_assignee;
  if a.id is null or not public.role_can_book(a.role::text) then
    raise exception 'المنسق المحدد لا يملك صلاحية الحجز';
  end if;
  if coalesce(trim(p_entity),'') = '' then raise exception 'يجب تحديد الجهة'; end if;
  insert into public.booking_requests(created_by, assigned_to, entity, title, episode, guest_name, guest_phone, notes)
  values (me.id, a.id, trim(p_entity), nullif(trim(p_title),''), nullif(trim(p_episode),''),
          nullif(trim(p_guest_name),''), nullif(trim(p_guest_phone),''), nullif(trim(p_notes),''))
  returning id, code into v_id, v_code;
  if a.id <> me.id then
    insert into public.notifications(user_id, request_id, kind, title, body, is_important)
    values (a.id, v_id, 'request', 'طلب حجز جديد من ' || me.full_name || ' 📝',
            coalesce(nullif(trim(p_title),'') || coalesce(' — ' || nullif(trim(p_episode),''), '') || ' | ', '')
            || 'لصالح ' || trim(p_entity) || ' — حدّد الموعد والمقدم والكونترول (طلب #' || v_code || ')', true);
  end if;
  return v_id;
end $$;

-- ---------- تحويل الطلب لحجز (المنسق المكلّف) ----------
create or replace function public.schedule_request(
  p_request uuid, p_studio smallint, p_start timestamptz, p_end timestamptz,
  p_control uuid, p_presenters uuid[], p_notes text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare me public.profiles; r public.booking_requests; v_bid uuid; v_code int;
begin
  me := public.my_profile();
  select * into r from public.booking_requests where id = p_request for update;
  if r.id is null then raise exception 'الطلب غير موجود'; end if;
  if r.status <> 'open' then raise exception 'الطلب ليس مفتوحاً (تم تحديد موعده أو أُلغي)'; end if;
  if not (r.assigned_to = me.id or me.is_admin) then
    raise exception 'هذا الطلب مكلّف به منسق آخر' using errcode = '42501';
  end if;
  v_bid := public.create_booking(p_studio, p_start, p_end, r.entity, r.title,
             coalesce(nullif(trim(p_notes),''), r.notes), p_control, p_presenters,
             r.episode, r.guest_name, r.guest_phone);
  select code into v_code from public.bookings where id = v_bid;
  update public.booking_requests set status = 'scheduled', booking_id = v_bid, scheduled_at = now() where id = r.id;
  -- السكربت ينتقل للحجز ويوصل للمذيعين والكونترول
  if r.script_file_id is not null then
    update public.bookings set script_file_id = r.script_file_id, script_file_type = r.script_file_type where id = v_bid;
    if public.can_write_script(v_bid::text || '/tg') then
      perform public.set_script(v_bid, v_bid::text || '/tg', coalesce(r.script_name, 'سكربت.docx'));
    else
      update public.bookings set script_path = v_bid::text || '/tg', script_name = r.script_name, script_at = now(), script_by = r.created_by where id = v_bid;
    end if;
  end if;
  if r.created_by <> me.id then
    insert into public.notifications(user_id, booking_id, request_id, kind, title, body, is_important)
    values (r.created_by, v_bid, r.id, 'request_done', 'تم تحديد موعد طلبك ✔ — ' || me.full_name,
            coalesce(r.title, r.entity) || coalesce(' — ' || r.episode, '') || ' | ' || public.ar_slot(p_start, p_end)
            || ' (حجز #' || v_code || ')', false);
  end if;
  return v_bid;
end $$;

-- ---------- إلغاء / تعديل الطلب ----------
create or replace function public.cancel_request(p_request uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me public.profiles; r public.booking_requests;
begin
  me := public.my_profile();
  select * into r from public.booking_requests where id = p_request;
  if r.id is null then raise exception 'الطلب غير موجود'; end if;
  if r.status <> 'open' then raise exception 'الطلب ليس مفتوحاً'; end if;
  if not (r.created_by = me.id or me.is_admin) then raise exception 'لا تملك صلاحية إلغاء الطلب' using errcode = '42501'; end if;
  update public.booking_requests set status = 'cancelled' where id = r.id;
  if r.assigned_to <> me.id then
    insert into public.notifications(user_id, request_id, kind, title, body)
    values (r.assigned_to, r.id, 'cancelled', 'إلغاء طلب حجز — ' || me.full_name,
            coalesce(r.title, r.entity) || coalesce(' — ' || r.episode, '') || ' (طلب #' || r.code || ')');
  end if;
end $$;

create or replace function public.reassign_request(p_request uuid, p_assignee uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me public.profiles; r public.booking_requests; a public.profiles;
begin
  me := public.my_profile();
  select * into r from public.booking_requests where id = p_request;
  if r.id is null or r.status <> 'open' then raise exception 'الطلب غير متاح'; end if;
  if not (r.created_by = me.id or me.is_admin) then raise exception 'لا تملك صلاحية تعديل الطلب' using errcode = '42501'; end if;
  select * into a from public.profiles where id = p_assignee;
  if a.id is null or not public.role_can_book(a.role::text) then raise exception 'المنسق المحدد لا يملك صلاحية الحجز'; end if;
  update public.booking_requests set assigned_to = a.id where id = r.id;
  insert into public.notifications(user_id, request_id, kind, title, body, is_important)
  values (a.id, r.id, 'request', 'طلب حجز جديد من ' || me.full_name || ' 📝',
          coalesce(r.title || coalesce(' — ' || r.episode, '') || ' | ', '') || 'لصالح ' || r.entity
          || ' — حدّد الموعد والمقدم والكونترول (طلب #' || r.code || ')', true);
end $$;

-- ---------- سكربت الطلب عبر البوت ----------
create or replace function public.tg_set_pending_request(p_request uuid)
returns json language plpgsql security definer set search_path = public as $$
declare me public.profiles; r public.booking_requests;
begin
  me := public.my_profile();
  select * into r from public.booking_requests where id = p_request;
  if r.id is null or r.status <> 'open' then raise exception 'الطلب غير متاح'; end if;
  if not (r.created_by = me.id or r.assigned_to = me.id or me.is_admin) then
    raise exception 'لا تملك صلاحية إرسال سكربت لهذا الطلب' using errcode = '42501';
  end if;
  update public.profiles set tg_state = jsonb_build_object('request', p_request, 'kind', 'script',
         'until', extract(epoch from now() + interval '30 minutes')) where id = me.id;
  return json_build_object('code', r.code, 'title', coalesce(r.title, r.entity), 'episode', r.episode, 'kind', 'script');
end $$;

create or replace function public.request_file_info(p_request uuid)
returns json language plpgsql security definer set search_path = public as $$
declare me public.profiles; r public.booking_requests;
begin
  me := public.my_profile();
  select * into r from public.booking_requests where id = p_request;
  if r.id is null then raise exception 'الطلب غير موجود'; end if;
  if not (r.created_by = me.id or r.assigned_to = me.id or me.is_admin or me.role::text = 'observer') then
    raise exception 'لا تملك صلاحية تنزيل هذا الملف' using errcode = '42501';
  end if;
  if r.script_file_id is null then raise exception 'السكربت غير موجود'; end if;
  return json_build_object('file_id', r.script_file_id, 'file_type', coalesce(r.script_file_type, 'document'),
    'caption', 'سكربت: ' || coalesce(r.title, r.entity) || coalesce(' — ' || r.episode, '') || ' (طلب #' || r.code || ')');
end $$;

-- البوت: ملف لطلب (بالرمز أو بانتظار). بيرجّع null إذا ما في طلب مطابق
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

revoke execute on function public.tg_request_file(bigint,int,text,text,text) from public, anon, authenticated;
grant execute on function public.tg_request_file(bigint,int,text,text,text) to service_role;
grant execute on function public.create_request(uuid,text,text,text,text,text,text) to authenticated;
grant execute on function public.schedule_request(uuid,smallint,timestamptz,timestamptz,uuid,uuid[],text) to authenticated;
grant execute on function public.cancel_request(uuid) to authenticated;
grant execute on function public.reassign_request(uuid,uuid) to authenticated;
grant execute on function public.tg_set_pending_request(uuid) to authenticated;
grant execute on function public.request_file_info(uuid) to authenticated;

select 'تم تحديث v7 ✔' as result;
