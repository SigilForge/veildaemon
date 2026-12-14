-- RLS lets an Operator insert and update their own seat row, with no limit on columns. With the
-- public anon key that allowed seating yourself without the join code, or undoing remove-seat.
-- Joins now go through api/cell (service role). A signed-in user who is not the Cell's Handler
-- may only change their own seat while it is 'joined' (sync, or leave).
--
-- Deploy the API that writes joins with the service role BEFORE applying this migration.
-- apply-after-api

create or replace function public.guard_session_operator_state()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new; -- service role and migrations
  end if;

  if tg_op = 'UPDATE' and new.session_id is distinct from old.session_id then
    raise exception 'A seat cannot move between Cells.' using errcode = '42501';
  end if;

  if public.is_session_handler(new.session_id, false) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    raise exception 'Seats are created by joining with a Cell Code.' using errcode = '42501';
  end if;

  if old.seat_status <> 'joined'
    or new.seat_status not in ('joined', 'left')
    or new.owner_user_id is distinct from old.owner_user_id
    or new.operator_profile_id is distinct from old.operator_profile_id
    or new.removed_by is distinct from old.removed_by
    or new.removed_reason is distinct from old.removed_reason
  then
    raise exception 'This seat change is not allowed.' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists session_operator_state_guard on public.session_operator_state;
create trigger session_operator_state_guard
  before insert or update on public.session_operator_state
  for each row execute function public.guard_session_operator_state();
