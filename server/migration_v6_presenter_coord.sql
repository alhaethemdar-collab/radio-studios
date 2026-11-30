-- =====================================================================
--  تحديث v6 — صلاحية «مقدم + منسق»: بيحجز متل المنسق، وبينختار كمذيع بالحجوزات
-- =====================================================================
alter type public.user_role add value if not exists 'presenter_coordinator';

create or replace function public.role_can_book(r text) returns boolean language sql immutable as $$
  select r in ('control_coordinator','coordinator','guest_coordinator','news_coordinator','presenter_coordinator')
$$;

select 'تم تحديث v6 ✔' as result;
