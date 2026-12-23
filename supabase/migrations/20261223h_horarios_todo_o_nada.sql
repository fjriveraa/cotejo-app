-- Auditoría M04: asignar horario, día libre, vacaciones o quitar turno a
-- varios días en una sola operación. Si un día falla, no se guarda ninguno
-- (antes se guardaban los días anteriores al error).
-- SECURITY INVOKER: cada función de un día sigue revisando los permisos.
create or replace function public.set_attendance_days(
  p_organization_id uuid, p_membership_id uuid, p_dates date[], p_action text,
  p_branch_id uuid default null, p_start_time time default null, p_end_time time default null,
  p_lunch_start time default null, p_value boolean default null
) returns int
language plpgsql security invoker set search_path = public as $$
declare d date; n int := 0;
begin
  if p_dates is null or array_length(p_dates, 1) is null then return 0; end if;
  if array_length(p_dates, 1) > 31 then raise exception 'Demasiados días a la vez.'; end if;
  foreach d in array p_dates loop
    case p_action
      when 'schedule' then perform set_attendance_schedule(p_organization_id, p_membership_id, d, p_branch_id, p_start_time, p_end_time, p_lunch_start);
      when 'day_off' then perform set_attendance_day_off(p_organization_id, p_membership_id, d, coalesce(p_value, true));
      when 'vacation' then perform set_attendance_vacation(p_organization_id, p_membership_id, d, coalesce(p_value, true));
      when 'clear' then perform clear_attendance_schedule(p_organization_id, p_membership_id, d);
      else raise exception 'Acción no válida.';
    end case;
    n := n + 1;
  end loop;
  return n;
end $$;

revoke execute on function public.set_attendance_days(uuid, uuid, date[], text, uuid, time, time, time, boolean) from public, anon;
grant execute on function public.set_attendance_days(uuid, uuid, date[], text, uuid, time, time, time, boolean) to authenticated;
