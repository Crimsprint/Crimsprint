-- Session 2. The class screens need to know whether the signed-in account is in the class pilot.
-- Answers only for the caller: no parameters, no IDs, nothing about other accounts. Adds one function;
-- no existing function or table changes.
begin;

create function public.get_class_pilot_status() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  return exists (select 1 from class_private.class_pilot where profile_id = u);
end $$;

revoke execute on function public.get_class_pilot_status() from public, anon, authenticated;
grant execute on function public.get_class_pilot_status() to authenticated;
commit;
