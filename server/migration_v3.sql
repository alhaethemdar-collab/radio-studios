-- =====================================================================
--  تحديث v3 — حساب الناشر، المكساج النهائي، رفع المادة الصوتية (اختياري)
--  شغّل بعد schema.sql و migration_v2.sql
-- =====================================================================

alter type public.user_role add value if not exists 'publisher';   -- ناشر

alter table public.bookings
  add column if not exists mix_status  text check (mix_status in ('ready','received')),
  add column if not exists mix_at      timestamptz,
  add column if not exists mix_by      uuid references public.profiles(id),
  add column if not exists mix_note    text,
  add column if not exists audio_path  text,
  add column if not exists audio_name  text,
  add column if not exists audio_size  bigint,
  add column if not exists received_at timestamptz,
  add column if not exists received_by uuid references public.profiles(id);

-- ---------- صلاحيات ملف الصوت (مسار  <booking_id>/<ملف> بمخزن media) ----------
-- رفع/استبدال: الكونترول المكلّف، منسق + كونترول، المدير
create or replace function public.can_write_media(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles; b public.bookings;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = public.script_booking(p_name);
  if me.id is null or b.id is null or b.status = 'cancelled' then return false; end if;
  return b.control_id = me.id or me.role::text = 'control_coordinator' or me.is_admin;
end $$;

-- تنزيل: الناشر، المدير، المراقب، منشئ الحجز، الكونترول المكلّف، منسق + كونترول
create or replace function public.can_read_media(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles; b public.bookings;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = public.script_booking(p_name);
  if me.id is null or b.id is null then return false; end if;
  return me.role::text in ('publisher','observer','control_coordinator') or me.is_admin
      or b.created_by = me.id or b.control_id = me.id;
end $$;

-- حذف (بعد الاستلام أو الاستبدال): الناشر، المدير، ومن يحق له الرفع
create or replace function public.can_delete_media(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles;
begin
  me := public.my_profile();
  if me.id is null then return false; end if;
  return me.role::text = 'publisher' or me.is_admin or public.can_write_media(p_name);
end $$;

insert into storage.buckets (id, name, public, file_size_limit)
values ('media', 'media', false, 52428800)
on conflict (id) do update set file_size_limit = excluded.file_size_limit;

drop policy if exists "media read"   on storage.objects;
drop policy if exists "media insert" on storage.objects;
drop policy if exists "media update" on storage.objects;
drop policy if exists "media delete" on storage.objects;
create policy "media read" on storage.objects for select to authenticated
  using (bucket_id = 'media' and public.can_read_media(name));
create policy "media insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and public.can_write_media(name));
create policy "media update" on storage.objects for update to authenticated
  using (bucket_id = 'media' and public.can_write_media(name))
  with check (bucket_id = 'media' and public.can_write_media(name));
create policy "media delete" on storage.objects for delete to authenticated
  using (bucket_id = 'media' and public.can_delete_media(name));

-- =====================================================================
--  المكساج النهائي جاهز (الكونترول) — مع ملف صوتي أو تسليم على فلاشة
--  إذا الحجز لسا ما انعلّم منجز، بينعلّم منجز كمان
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

  -- إنجاز التسجيل إذا ما كان منجز
  if b.status = 'scheduled' then
    update public.bookings set status = 'done', done_by = me.id, done_at = now() where id = p_booking;
    insert into public.notifications(user_id,booking_id,kind,title,body)
    select p.id, p_booking, 'done', 'تم إنجاز المهمة ✔ — ' || v_studio,
           public.ar_slot(b.start_at,b.end_at) || ' لصالح ' || b.entity || ' — بواسطة ' || me.full_name
    from public.profiles p where p.id <> me.id and p.role::text <> 'publisher';
  end if;

  v_old := case when b.audio_path is not null and b.audio_path is distinct from p_path then b.audio_path end;
  update public.bookings set
     mix_status = 'ready', mix_at = now(), mix_by = me.id, mix_note = nullif(trim(p_note),''),
     audio_path = p_path, audio_name = case when p_path is null then null else nullif(trim(p_name),'') end,
     audio_size = case when p_path is null then null else p_size end,
     received_at = null, received_by = null
   where id = p_booking;

  v_what := coalesce(b.title, b.entity) || coalesce(' — ' || b.episode, '');
  v_how  := case when p_path is not null then 'الملف الصوتي مرفوع بالتطبيق' else 'التسليم على فلاشة من الكونترول ' || me.full_name end;

  -- الناشرين: إشعار هام
  insert into public.notifications(user_id,booking_id,kind,title,body,is_important)
  select p.id, p_booking, 'mix', 'المادة جاهزة للنشر 🎧',
         v_what || ' | ' || public.ar_slot(b.start_at,b.end_at) || ' | ' || v_how
         || coalesce(' | ' || nullif(trim(p_note),''), ''), true
  from public.profiles p where p.role::text = 'publisher' and p.id <> me.id;

  -- منسق الحجز: للعلم
  if b.created_by <> me.id then
    insert into public.notifications(user_id,booking_id,kind,title,body)
    values (b.created_by, p_booking, 'mix', 'المكساج النهائي جاهز — ' || me.full_name, v_what || ' | ' || v_how);
  end if;

  return v_old;   -- الملف القديم (إذا انستبدل) ليحذفه التطبيق من المخزن
end $$;

-- =====================================================================
--  الناشر: تم استلام المادة — بيرجّع مسار الملف ليحذفه التطبيق من المخزن
-- =====================================================================
create or replace function public.mark_received(p_booking uuid)
returns text language plpgsql security definer set search_path = public as $$
declare me public.profiles; b public.bookings;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if not (me.role::text = 'publisher' or me.is_admin) then
    raise exception 'الاستلام من مهام الناشر' using errcode = '42501';
  end if;
  if b.mix_status is distinct from 'ready' then raise exception 'المادة ليست جاهزة بعد أو استُلمت مسبقاً'; end if;
  update public.bookings set mix_status = 'received', received_at = now(), received_by = me.id,
         audio_path = null where id = p_booking;

  insert into public.notifications(user_id,booking_id,kind,title,body)
  select u, p_booking, 'received', 'استلم الناشر المادة ✔ — ' || me.full_name,
         coalesce(b.title, b.entity) || coalesce(' — ' || b.episode, '') || ' | ' || public.ar_slot(b.start_at,b.end_at)
  from (select b.control_id u union select b.created_by union select b.mix_by) x
  where u is not null and u <> me.id;

  return b.audio_path;
end $$;

grant execute on function public.mark_mix_ready(uuid,text,text,bigint,text) to authenticated;
grant execute on function public.mark_received(uuid) to authenticated;
grant execute on function public.can_read_media(text) to authenticated;
grant execute on function public.can_write_media(text) to authenticated;
grant execute on function public.can_delete_media(text) to authenticated;

select 'تم تحديث v3 ✔' as result;
