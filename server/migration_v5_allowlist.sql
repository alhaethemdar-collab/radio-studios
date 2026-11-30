-- =====================================================================
--  تحديث v5 — قائمة المسموح لهم بالدخول (معرّفات تلغرام) + صلاحية كل واحد
--  اللي مو بالقائمة ما بيقدر يدخل. أول دخول بياخد الصلاحية من القائمة تلقائياً.
-- =====================================================================

create table if not exists public.tg_allowlist (
  username  text primary key,                 -- بدون @ وبحروف صغيرة
  full_name text,
  role      public.user_role not null default 'presenter',
  is_admin  boolean not null default false,
  added_by  uuid references public.profiles(id),
  added_at  timestamptz not null default now()
);
alter table public.tg_allowlist enable row level security;

create or replace function public.i_am_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;

drop policy if exists "allowlist admin" on public.tg_allowlist;
create policy "allowlist admin" on public.tg_allowlist for all to authenticated
  using (public.i_am_admin()) with check (public.i_am_admin());
grant select, insert, update, delete on public.tg_allowlist to authenticated;
grant all on public.tg_allowlist to service_role;
grant execute on function public.i_am_admin() to authenticated;

-- المدير بيقدر يشيل صلاحية المدير عن غيره أو يعطيها (مو عن حاله)
create or replace function public.admin_set_admin(p_user uuid, p_admin boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.i_am_admin() then raise exception 'هذه العملية للمدير فقط' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'ما بتقدر تغيّر صلاحية المدير لحسابك'; end if;
  update public.profiles set is_admin = p_admin where id = p_user;
end $$;
grant execute on function public.admin_set_admin(uuid, boolean) to authenticated;

select 'تم تحديث v5 ✔' as result;
