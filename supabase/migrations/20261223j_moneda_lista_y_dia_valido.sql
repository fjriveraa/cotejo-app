-- 1) La lista de grupos trae la moneda de cada grupo, para no mostrar "L" fija
--    en grupos o subgrupos en dólares.
drop function if exists public.list_payment_groups(uuid);
create function public.list_payment_groups(p_organization_id uuid)
 returns table(group_id uuid, name text, link_code text, period_type text, default_expected_amount numeric, member_count bigint, active boolean, created_at timestamp with time zone, currency text)
 language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_role text;
begin
  select role into v_role
  from memberships
  where organization_id = p_organization_id and user_id = auth.uid() and memberships.status = 'active';

  if v_role is null or v_role not in ('propietario', 'admin', 'contador', 'supervisor', 'auditor') then
    raise exception 'No autorizado';
  end if;

  return query
    select g.id, g.name, g.link_code, g.period_type, g.default_expected_amount,
      (select count(*) from payment_group_members m where m.group_id = g.id and m.active),
      g.active, g.created_at, coalesce(g.currency, 'HNL')
    from payment_groups g
    where g.organization_id = p_organization_id
    order by g.created_at desc;
end;
$function$;

-- 2) El día de cobro se valida del 1 al 28 con un mensaje claro.
create or replace function public.set_group_billing(p_group_id uuid, p_installments integer default null::integer, p_first_due_date date default null::date, p_due_day integer default null::integer)
 returns void
 language plpgsql security definer set search_path to 'public'
as $function$
declare v_type text;
begin
  if not cotejo_can_manage_group(p_group_id) then raise exception 'No autorizado'; end if;
  select period_type into v_type from payment_groups where id = p_group_id;
  if v_type = 'installments' and (p_installments is null or p_installments not between 2 and 60) then
    raise exception 'El número de cuotas va de 2 a 60';
  end if;
  if p_due_day is not null and p_due_day not between 1 and 28 then
    raise exception 'Día no válido: elige un día del 1 al 28, para que exista en todos los meses.';
  end if;
  update payment_groups set
    installments = case when v_type = 'installments' then p_installments else null end,
    first_due_date = case when v_type in ('installments', 'once') then p_first_due_date else null end,
    due_day = case when v_type = 'monthly' then p_due_day else null end
  where id = p_group_id;
end; $function$;
