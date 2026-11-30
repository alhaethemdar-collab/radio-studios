-- =====================================================================
--  تحديث v2 — الحسابات الجديدة، بيانات الحلقة والضيف، ملف السكربت (Word)، تعديل الحجز
--  للمشروع الموجود: شغّل هذا الملف مرة واحدة من SQL Editor (بعد schema.sql)
-- =====================================================================

-- ---------- الحسابات الجديدة ----------
-- control = كونترول | control_coordinator = منسق + كونترول | coordinator = منسق
-- guest_coordinator = منسق ضيوف | news_coordinator = منسق قسم الأخبار
-- presenter = مقدم | observer = مراقب (متابعة وتقارير فقط)
alter type public.user_role add value if not exists 'control';
alter type public.user_role add value if not exists 'observer';
alter type public.user_role add value if not exists 'guest_coordinator';
alter type public.user_role add value if not exists 'news_coordinator';

create or replace function public.role_can_book(r text) returns boolean language sql immutable as $$
  select r in ('control_coordinator','coordinator','guest_coordinator','news_coordinator')
$$;
create or replace function public.role_is_control(r text) returns boolean language sql immutable as $$
  select r in ('control','control_coordinator')
$$;
create or replace function public.role_dept(r text) returns text language sql immutable as $$
  select case r when 'guest_coordinator' then 'الضيوف' when 'news_coordinator' then 'الأخبار' else 'البرامج' end
$$;

-- ---------- بيانات الحلقة والضيف والسكربت ----------
alter table public.bookings
  add column if not exists dept        text not null default 'البرامج',
  add column if not exists episode     text,
  add column if not exists guest_name  text,
  add column if not exists guest_phone text,
  add column if not exists script_path text,
  add column if not exists script_name text,
  add column if not exists script_at   timestamptz,
  add column if not exists script_by   uuid references public.profiles(id);

-- =====================================================================
--  إنشاء حجز (كل المنسقين)
-- =====================================================================
drop function if exists public.create_booking(smallint,timestamptz,timestamptz,text,text,text,uuid,uuid[]);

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
         v_slot || ' لصالح ' || trim(p_entity) || ' (' || public.role_dept(me.role::text) || ')'
  from public.profiles p
  where p.id <> me.id and p.id is distinct from p_control and not (p.id = any(v_pres));

  return v_id;
end $$;

-- =====================================================================
--  تعديل بيانات الحجز بعد الحجز (المادة، الحلقة، الضيف، الملاحظات)
-- =====================================================================
create or replace function public.update_booking_details(
  p_booking uuid, p_entity text, p_title text, p_episode text,
  p_guest_name text, p_guest_phone text, p_notes text
) returns void language plpgsql security definer set search_path = public as $$
declare me public.profiles; b public.bookings;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if b.status = 'cancelled' then raise exception 'الحجز ملغى'; end if;
  if not (b.created_by = me.id or me.role::text = 'control_coordinator' or me.is_admin) then
    raise exception 'لا تملك صلاحية تعديل هذا الحجز' using errcode = '42501';
  end if;
  if coalesce(trim(p_entity),'') = '' then raise exception 'يجب تحديد الجهة'; end if;
  update public.bookings set entity = trim(p_entity), title = nullif(trim(p_title),''), episode = nullif(trim(p_episode),''),
         guest_name = nullif(trim(p_guest_name),''), guest_phone = nullif(trim(p_guest_phone),''), notes = nullif(trim(p_notes),'')
   where id = p_booking;

  insert into public.notifications(user_id,booking_id,kind,title,body)
  select u, p_booking, 'updated', 'تعديل بيانات حجز — ' || me.full_name,
         public.ar_slot(b.start_at,b.end_at) || ' — ' || trim(p_entity)
  from (select b.created_by u union select b.control_id union
        select presenter_id from public.booking_presenters where booking_id = p_booking) x
  where u is not null and u <> me.id;
end $$;

-- =====================================================================
--  ملف السكربت (Word) — مخزّن بـ Storage بمسار  <booking_id>/<ملف>
-- =====================================================================
create or replace function public.script_booking(p_name text) returns uuid
language plpgsql immutable as $$
begin
  return split_part(p_name, '/', 1)::uuid;
exception when others then return null;
end $$;

-- مين بيقدر يقرا/ينزّل السكربت: المعنيون بالحجز + المنسقين + المراقب + المدير
create or replace function public.can_read_script(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles; b public.bookings;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = public.script_booking(p_name);
  if me.id is null or b.id is null then return false; end if;
  return b.created_by = me.id or b.control_id = me.id or me.is_admin
      or me.role::text = 'observer' or public.role_can_book(me.role::text)
      or exists (select 1 from public.booking_presenters where booking_id = b.id and presenter_id = me.id);
end $$;

-- مين بيقدر يرفع/يبدّل السكربت: منشئ الحجز، منسق + كونترول، المدير
create or replace function public.can_write_script(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles; b public.bookings;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = public.script_booking(p_name);
  if me.id is null or b.id is null or b.status = 'cancelled' then return false; end if;
  return b.created_by = me.id or me.role::text = 'control_coordinator' or me.is_admin;
end $$;

-- بعد رفع الملف: تسجيله بالحجز وإشعار المذيعين والكونترول
create or replace function public.set_script(p_booking uuid, p_path text, p_name text)
returns void language plpgsql security definer set search_path = public as $$
declare me public.profiles; b public.bookings; v_new boolean;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if public.script_booking(p_path) is distinct from p_booking or not public.can_write_script(p_path) then
    raise exception 'لا تملك صلاحية رفع سكربت لهذا الحجز' using errcode = '42501';
  end if;
  v_new := b.script_path is null;
  update public.bookings set script_path = p_path, script_name = nullif(trim(p_name),''), script_at = now(), script_by = me.id
   where id = p_booking;

  insert into public.notifications(user_id,booking_id,kind,title,body,is_important)
  select u, p_booking, 'script',
         case when v_new then 'سكربت الحلقة جاهز 📄' else 'تم تعديل سكربت الحلقة 📄' end,
         coalesce(b.title || ' — ', '') || public.ar_slot(b.start_at,b.end_at) || ' لصالح ' || b.entity
         || ' | الملف: ' || coalesce(nullif(trim(p_name),''), 'script.docx'), true
  from (select b.control_id u union select b.created_by union
        select presenter_id from public.booking_presenters where booking_id = p_booking) x
  where u is not null and u <> me.id;
end $$;

-- ---------- مخزن الملفات ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('scripts', 'scripts', false, 10485760)
on conflict (id) do nothing;

drop policy if exists "scripts read"   on storage.objects;
drop policy if exists "scripts insert" on storage.objects;
drop policy if exists "scripts update" on storage.objects;
create policy "scripts read" on storage.objects for select to authenticated
  using (bucket_id = 'scripts' and public.can_read_script(name));
create policy "scripts insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'scripts' and public.can_write_script(name));
create policy "scripts update" on storage.objects for update to authenticated
  using (bucket_id = 'scripts' and public.can_write_script(name))
  with check (bucket_id = 'scripts' and public.can_write_script(name));

-- =====================================================================
--  تحديث الدوال القديمة للحسابات الجديدة
-- =====================================================================
create or replace function public.set_readiness(p_booking uuid, p_ready boolean, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  me public.profiles; b public.bookings; v_ok boolean := false; v_txt text; v_st public.readiness;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if b.status <> 'scheduled' then raise exception 'لا يمكن تعديل حجز منجز أو ملغى'; end if;
  v_st  := case when p_ready then 'ready' else 'not_ready' end;
  v_txt := case when p_ready then 'مستعد للتسجيل' else 'غير مستعد' end;

  if b.control_id = me.id or (b.control_id is null and public.role_is_control(me.role::text)) then
    update public.bookings set control_id = me.id, control_status = v_st where id = p_booking;
    v_ok := true;
  end if;
  if exists (select 1 from public.booking_presenters where booking_id = p_booking and presenter_id = me.id) then
    update public.booking_presenters set status = v_st, note = nullif(trim(p_note),''), updated_at = now()
     where booking_id = p_booking and presenter_id = me.id;
    v_ok := true;
  end if;
  if not v_ok then raise exception 'لست مكلّفاً بهذا الحجز' using errcode = '42501'; end if;

  insert into public.notifications(user_id,booking_id,kind,title,body)
  select u, p_booking, 'readiness', me.full_name || ': ' || v_txt,
         public.ar_slot(b.start_at,b.end_at) || ' — ' || b.entity || coalesce(' | ' || nullif(trim(p_note),''), '')
  from (select b.created_by as u union select coalesce(b.control_id, me.id)
        union select presenter_id from public.booking_presenters where booking_id = p_booking) x
  where u is not null and u <> me.id;
end $$;

create or replace function public.mark_done(p_booking uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me public.profiles; b public.bookings; v_studio text;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if b.status <> 'scheduled' then raise exception 'الحجز ليس قيد التنفيذ'; end if;
  if not (b.created_by = me.id or b.control_id = me.id or me.role::text = 'control_coordinator' or me.is_admin
          or exists (select 1 from public.booking_presenters where booking_id = p_booking and presenter_id = me.id)) then
    raise exception 'لا تملك صلاحية إنجاز هذه المهمة' using errcode = '42501';
  end if;
  update public.bookings set status = 'done', done_by = me.id, done_at = now() where id = p_booking;
  select name into v_studio from public.studios where id = b.studio_id;
  insert into public.notifications(user_id,booking_id,kind,title,body)
  select p.id, p_booking, 'done', 'تم إنجاز المهمة ✔ — ' || v_studio,
         public.ar_slot(b.start_at,b.end_at) || ' لصالح ' || b.entity || ' — بواسطة ' || me.full_name
  from public.profiles p where p.id <> me.id;
end $$;

create or replace function public.cancel_booking(p_booking uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me public.profiles; b public.bookings; v_studio text;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if b.status <> 'scheduled' then raise exception 'الحجز ليس قيد التنفيذ'; end if;
  if not (b.created_by = me.id or me.role::text = 'control_coordinator' or me.is_admin) then
    raise exception 'لا تملك صلاحية إلغاء هذا الحجز' using errcode = '42501';
  end if;
  update public.bookings set status = 'cancelled' where id = p_booking;
  select name into v_studio from public.studios where id = b.studio_id;
  insert into public.notifications(user_id,booking_id,kind,title,body,is_important)
  select p.id, p_booking, 'cancelled', 'إلغاء حجز — ' || v_studio,
         public.ar_slot(b.start_at,b.end_at) || ' لصالح ' || b.entity || ' — ألغاه ' || me.full_name,
         (coalesce(p.id = b.control_id, false) or exists (select 1 from public.booking_presenters bp
                                         where bp.booking_id = p_booking and bp.presenter_id = p.id))
  from public.profiles p where p.id <> me.id;
end $$;

-- ---------- الصلاحيات ----------
revoke execute on function public.script_booking(text) from public, anon;
grant execute on function public.create_booking(smallint,timestamptz,timestamptz,text,text,text,uuid,uuid[],text,text,text) to authenticated;
grant execute on function public.update_booking_details(uuid,text,text,text,text,text,text) to authenticated;
grant execute on function public.set_script(uuid,text,text) to authenticated;
grant execute on function public.can_read_script(text) to authenticated;
grant execute on function public.can_write_script(text) to authenticated;
grant execute on function public.script_booking(text) to authenticated;
grant select on public.profiles, public.studios, public.bookings, public.booking_presenters, public.notifications to authenticated;

select 'تم تحديث v2 ✔' as result;
