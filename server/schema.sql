-- =====================================================================
--  تطبيق حجز استديوهات إذاعة الجيش العربي السوري — قاعدة بيانات Supabase
--  شغّل هذا الملف كاملاً مرة واحدة من: Supabase Dashboard → SQL Editor
-- =====================================================================

create extension if not exists btree_gist;
create extension if not exists pg_cron;

-- ---------- الأنواع ----------
do $$ begin
  create type public.user_role as enum ('control_coordinator','coordinator','presenter');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.readiness as enum ('pending','ready','not_ready');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.booking_status as enum ('scheduled','done','cancelled');
exception when duplicate_object then null; end $$;

-- ---------- الحسابات ----------
-- control_coordinator = كنترول ومنسق | coordinator = منسق | presenter = مقدم
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  full_name   text not null default '',
  role        public.user_role not null default 'presenter',
  is_admin    boolean not null default false,
  created_at  timestamptz not null default now()
);

-- ---------- الاستديوهات ----------
create table if not exists public.studios (
  id    smallint primary key,
  name  text not null,
  color text
);
insert into public.studios(id,name,color) values
  (1,'الاستديو الأول','#054F43'),
  (2,'الاستديو الثاني','#198F7D')
on conflict (id) do nothing;

-- ---------- الحجوزات ----------
create table if not exists public.bookings (
  id             uuid primary key default gen_random_uuid(),
  studio_id      smallint not null references public.studios(id),
  start_at       timestamptz not null,
  end_at         timestamptz not null,
  entity         text not null,              -- الجهة المستفيدة
  title          text,                       -- اسم البرنامج / المادة (اختياري)
  notes          text,
  created_by     uuid not null references public.profiles(id),
  control_id     uuid references public.profiles(id),
  control_status public.readiness not null default 'pending',   -- هيئة الحجز: مستعد للتسجيل أو لا
  status         public.booking_status not null default 'scheduled',
  done_by        uuid references public.profiles(id),
  done_at        timestamptz,
  created_at     timestamptz not null default now(),
  constraint valid_range check (end_at > start_at),
  -- يمنع حجزين متداخلين لنفس الاستديو
  constraint no_overlap exclude using gist (
    studio_id with =, tstzrange(start_at, end_at, '[)') with &&
  ) where (status <> 'cancelled')
);
create index if not exists bookings_start_idx on public.bookings(start_at);

create table if not exists public.booking_presenters (
  booking_id   uuid not null references public.bookings(id) on delete cascade,
  presenter_id uuid not null references public.profiles(id) on delete cascade,
  status       public.readiness not null default 'pending',
  note         text,
  updated_at   timestamptz not null default now(),
  primary key (booking_id, presenter_id)
);

-- ---------- الإشعارات ----------
create table if not exists public.notifications (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  booking_id   uuid references public.bookings(id) on delete cascade,
  kind         text not null,   -- assignment | occupancy | readiness | done | cancelled | reminder
  title        text not null,
  body         text not null,
  is_important boolean not null default false,
  read_at      timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications(user_id, created_at desc);

-- =====================================================================
--  إنشاء الملف الشخصي تلقائياً عند تسجيل حساب جديد (بصفة مقدم)
-- =====================================================================
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, full_name)
  values (new.id, coalesce(nullif(new.raw_user_meta_data->>'full_name',''), split_part(new.email,'@',1)))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- =====================================================================
--  دوال مساعدة
-- =====================================================================
create or replace function public.ar_slot(s timestamptz, e timestamptz)
returns text language sql stable as $$
  select (array['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'])
           [extract(dow from s at time zone 'Asia/Damascus')::int + 1]
      || ' ' || to_char(s at time zone 'Asia/Damascus', 'DD/MM/YYYY')
      || ' من ' || to_char(s at time zone 'Asia/Damascus', 'HH24:MI')
      || ' إلى ' || to_char(e at time zone 'Asia/Damascus', 'HH24:MI')
$$;

create or replace function public.my_profile()
returns public.profiles language sql stable security definer set search_path = public as $$
  select * from public.profiles where id = auth.uid()
$$;

-- =====================================================================
--  إنشاء حجز (للمنسق، والكنترول والمنسق)
-- =====================================================================
create or replace function public.create_booking(
  p_studio smallint, p_start timestamptz, p_end timestamptz,
  p_entity text, p_title text, p_notes text,
  p_control uuid, p_presenters uuid[]
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  me         public.profiles;
  v_id       uuid;
  v_studio   text;
  v_slot     text;
  v_names    text;
  v_ctrl     text;
  v_pres     uuid[] := coalesce(p_presenters, '{}');
  v_pid      uuid;
begin
  me := public.my_profile();
  if me.id is null or me.role not in ('control_coordinator','coordinator') then
    raise exception 'ليس لديك صلاحية حجز الاستديو' using errcode = '42501';
  end if;
  if coalesce(trim(p_entity),'') = '' then
    raise exception 'يجب تحديد الجهة';
  end if;
  if p_control is not null and not exists
     (select 1 from public.profiles where id = p_control and role = 'control_coordinator') then
    raise exception 'الكنترول المحدد غير صالح';
  end if;

  insert into public.bookings(studio_id,start_at,end_at,entity,title,notes,created_by,control_id)
  values (p_studio, p_start, p_end, trim(p_entity), nullif(trim(p_title),''), nullif(trim(p_notes),''), me.id, p_control)
  returning id into v_id;

  insert into public.booking_presenters(booking_id, presenter_id)
  select distinct v_id, x from unnest(v_pres) x
  on conflict do nothing;

  select name into v_studio from public.studios where id = p_studio;
  v_slot := public.ar_slot(p_start, p_end);
  select string_agg(full_name, '، ') into v_names from public.profiles where id = any(v_pres);
  select full_name into v_ctrl from public.profiles where id = p_control;

  -- الكنترول المكلّف (إشعار هام)
  if p_control is not null and p_control <> me.id then
    insert into public.notifications(user_id,booking_id,kind,title,body,is_important)
    values (p_control, v_id, 'assignment', 'مهمة كنترول — ' || v_studio,
            v_slot || ' لصالح ' || trim(p_entity) || coalesce(' | المذيعون: ' || v_names, ''), true);
  end if;

  -- المذيعون (إشعار هام)
  insert into public.notifications(user_id,booking_id,kind,title,body,is_important)
  select distinct x, v_id, 'assignment', 'موعد تسجيل جديد — ' || v_studio,
         v_slot || ' لصالح ' || trim(p_entity) || coalesce(' | الكنترول: ' || v_ctrl, '')
         || ' — يرجى تأكيد الاستعداد', true
  from unnest(v_pres) x where x <> me.id;

  -- بقية الحسابات: إشعار بإشغال الاستديو
  insert into public.notifications(user_id,booking_id,kind,title,body)
  select p.id, v_id, 'occupancy', 'إشغال ' || v_studio,
         v_slot || ' لصالح ' || trim(p_entity)
  from public.profiles p
  where p.id <> me.id
    and p.id is distinct from p_control
    and not (p.id = any(v_pres));

  return v_id;
end $$;

-- =====================================================================
--  إعطاء الاستعداد (للمذيع المكلّف أو الكنترول المكلّف)
-- =====================================================================
create or replace function public.set_readiness(p_booking uuid, p_ready boolean, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  me     public.profiles;
  b      public.bookings;
  v_ok   boolean := false;
  v_txt  text;
  v_st   public.readiness;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if b.status <> 'scheduled' then raise exception 'لا يمكن تعديل حجز منجز أو ملغى'; end if;

  v_st  := case when p_ready then 'ready' else 'not_ready' end;
  v_txt := case when p_ready then 'مستعد للتسجيل' else 'غير مستعد' end;

  -- الكنترول: إن كان مكلّفاً، أو لا يوجد كنترول ويريد استلام الحجز
  if b.control_id = me.id
     or (b.control_id is null and me.role = 'control_coordinator') then
    update public.bookings set control_id = me.id, control_status = v_st where id = p_booking;
    v_ok := true;
  end if;

  if exists (select 1 from public.booking_presenters where booking_id = p_booking and presenter_id = me.id) then
    update public.booking_presenters
       set status = v_st, note = nullif(trim(p_note),''), updated_at = now()
     where booking_id = p_booking and presenter_id = me.id;
    v_ok := true;
  end if;

  if not v_ok then raise exception 'لست مكلّفاً بهذا الحجز' using errcode = '42501'; end if;

  insert into public.notifications(user_id,booking_id,kind,title,body)
  select u, p_booking, 'readiness', me.full_name || ': ' || v_txt,
         public.ar_slot(b.start_at,b.end_at) || ' — ' || b.entity || coalesce(' | ' || nullif(trim(p_note),''), '')
  from (
    select b.created_by as u
    union select coalesce(b.control_id, me.id)
    union select presenter_id from public.booking_presenters where booking_id = p_booking
  ) x
  where u is not null and u <> me.id;
end $$;

-- =====================================================================
--  إنجاز المهمة (يظهر لكل المستخدمين)
-- =====================================================================
create or replace function public.mark_done(p_booking uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  me public.profiles;
  b  public.bookings;
  v_studio text;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if b.status <> 'scheduled' then raise exception 'الحجز ليس قيد التنفيذ'; end if;
  if not (b.created_by = me.id or b.control_id = me.id or me.role = 'control_coordinator' or me.is_admin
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

-- =====================================================================
--  إلغاء حجز (منشئ الحجز، الكنترول والمنسق، أو المدير)
-- =====================================================================
create or replace function public.cancel_booking(p_booking uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  me public.profiles;
  b  public.bookings;
  v_studio text;
begin
  me := public.my_profile();
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'الحجز غير موجود'; end if;
  if b.status <> 'scheduled' then raise exception 'الحجز ليس قيد التنفيذ'; end if;
  if not (b.created_by = me.id or me.role = 'control_coordinator' or me.is_admin) then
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

-- =====================================================================
--  إدارة الصلاحيات (للمدير فقط)
-- =====================================================================
create or replace function public.admin_set_role(p_user uuid, p_role public.user_role)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not coalesce((public.my_profile()).is_admin, false) then
    raise exception 'هذه العملية للمدير فقط' using errcode = '42501';
  end if;
  update public.profiles set role = p_role where id = p_user;
end $$;

-- =====================================================================
--  تذكير يوم الحجز — كل يوم الساعة 7:00 صباحاً بتوقيت دمشق (04:00 UTC)
-- =====================================================================
create or replace function public.send_daily_reminders()
returns void language sql security definer set search_path = public as $$
  insert into public.notifications(user_id,booking_id,kind,title,body,is_important)
  select x.u, b.id, 'reminder', 'تذكير: لديك تسجيل اليوم — ' || s.name,
         public.ar_slot(b.start_at,b.end_at) || ' لصالح ' || b.entity, true
  from public.bookings b
  join public.studios s on s.id = b.studio_id
  cross join lateral (
    select b.control_id as u
    union select b.created_by
    union select bp.presenter_id from public.booking_presenters bp where bp.booking_id = b.id
  ) x
  where b.status = 'scheduled'
    and x.u is not null
    and (b.start_at at time zone 'Asia/Damascus')::date = (now() at time zone 'Asia/Damascus')::date;
$$;

select cron.unschedule('daily-booking-reminder')
where exists (select 1 from cron.job where jobname = 'daily-booking-reminder');
select cron.schedule('daily-booking-reminder', '0 4 * * *', $$select public.send_daily_reminders()$$);

-- =====================================================================
--  الصلاحيات (RLS) — القراءة للجميع، والكتابة عبر الدوال أعلاه فقط
-- =====================================================================
alter table public.profiles           enable row level security;
alter table public.studios            enable row level security;
alter table public.bookings           enable row level security;
alter table public.booking_presenters enable row level security;
alter table public.notifications      enable row level security;

drop policy if exists "profiles read"  on public.profiles;
drop policy if exists "profiles self"  on public.profiles;
drop policy if exists "studios read"   on public.studios;
drop policy if exists "bookings read"  on public.bookings;
drop policy if exists "bp read"        on public.booking_presenters;
drop policy if exists "notif read"     on public.notifications;
drop policy if exists "notif update"   on public.notifications;
drop policy if exists "notif delete"   on public.notifications;

create policy "profiles read" on public.profiles for select to authenticated using (true);
create policy "profiles self" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
create policy "studios read"  on public.studios for select to authenticated using (true);
create policy "bookings read" on public.bookings for select to authenticated using (true);
create policy "bp read"       on public.booking_presenters for select to authenticated using (true);
create policy "notif read"    on public.notifications for select to authenticated using (user_id = auth.uid());
create policy "notif update"  on public.notifications for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "notif delete"  on public.notifications for delete to authenticated using (user_id = auth.uid());

-- مشاريع Supabase الجديدة ما بتعطي صلاحيات تلقائية على الجداول
grant usage on schema public to anon, authenticated;
grant select on public.profiles, public.studios, public.bookings, public.booking_presenters, public.notifications to authenticated;
grant delete on public.notifications to authenticated;

-- المستخدم يعدّل اسمه فقط (لا يستطيع تغيير صلاحيته)
revoke update on public.profiles from authenticated, anon;
grant  update (full_name) on public.profiles to authenticated;
revoke update on public.notifications from authenticated, anon;
grant  update (read_at) on public.notifications to authenticated;
revoke insert, update, delete on public.bookings, public.booking_presenters, public.studios from authenticated, anon;

revoke execute on function public.send_daily_reminders() from public, anon, authenticated;
grant  execute on function public.create_booking(smallint,timestamptz,timestamptz,text,text,text,uuid,uuid[]) to authenticated;
grant  execute on function public.set_readiness(uuid,boolean,text) to authenticated;
grant  execute on function public.mark_done(uuid) to authenticated;
grant  execute on function public.cancel_booking(uuid) to authenticated;
grant  execute on function public.admin_set_role(uuid,public.user_role) to authenticated;

-- =====================================================================
--  التحديث اللحظي (Realtime)
-- =====================================================================
do $$ begin
  alter publication supabase_realtime add table public.bookings;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.booking_presenters;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.notifications;
exception when duplicate_object then null; end $$;

-- =====================================================================
--  بعد إنشاء حسابك الأول من التطبيق، اجعله مديراً (غيّر البريد):
--  update public.profiles set is_admin = true, role = 'control_coordinator'
--  where id = (select id from auth.users where email = 'admin@example.com');
-- =====================================================================
