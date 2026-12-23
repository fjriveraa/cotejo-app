-- Recordatorios en el cambio de mes (auditoría A04).
-- Antes la fecha de vencimiento mensual se calculaba solo con el mes de hoy:
-- un cobro del día 1 con "3 días antes" nunca avisaba el 29 del mes anterior,
-- y uno del 28 de febrero con "2 días después" no avisaba el 2 de marzo.
-- Ahora se revisan el mes anterior (2 meses atrás para "semanal"), el actual y
-- el siguiente; cada uno con su propio pago del mes. Una persona recibe a lo
-- más un recordatorio por día: el del vencimiento más antiguo pendiente.
create or replace function public.group_reminders_due(p_today date default ((now() at time zone 'America/Tegucigalpa'))::date)
 returns table(member_id uuid, group_id uuid, email text, display_name text, group_name text, org_name text, kind text, amount numeric, installment_no integer, installments integer, due_date date, due_key text, link_code text, member_code text, unsub_token uuid, sends_before integer, currency text)
 language sql stable security definer set search_path to 'public'
as $function$
  with base as (
    select pm.id as member_id, g.id as group_id, pm.email, pm.display_name, g.name as group_name, o.name as org_name,
      g.period_type, g.installments, g.first_due_date, g.due_day, r.timing, g.link_code, pm.member_code, pm.unsub_token,
      coalesce(pm.expected_amount, g.default_expected_amount) as exp, pm.created_at, g.currency as cur
    from payment_group_reminders r
    join payment_groups g on g.id = r.group_id and g.active
    join organizations o on o.id = g.organization_id and o.status = 'active'
    join payment_group_members pm on pm.group_id = g.id and pm.active and pm.email is not null and not pm.reminders_opt_out
    where r.enabled
  ),
  months as (
    select (date_trunc('month', p_today) + make_interval(months => k))::date as m1 from generate_series(-2, 1) k
  ),
  calc as (
    select b.member_id, b.group_id, b.email, b.display_name, b.group_name, b.org_name, b.timing, b.link_code,
      b.member_code, b.unsub_token, b.created_at, b.installments, b.cur,
      'monthly'::text as kind, to_char(mo.m1, 'YYYY-MM') as due_key, null::int as installment_no,
      make_date(extract(year from mo.m1)::int, extract(month from mo.m1)::int,
        least(b.due_day, extract(day from (mo.m1 + interval '1 month - 1 day'))::int)) as due_date,
      b.exp as amount,
      (select t.confirmed + t.review from cotejo_member_totals(b.member_id, to_char(mo.m1, 'YYYY-MM'), b.cur, false) t) as paid
    from base b cross join months mo
    where b.period_type = 'monthly' and b.due_day is not null
    union all
    select b.member_id, b.group_id, b.email, b.display_name, b.group_name, b.org_name, b.timing, b.link_code,
      b.member_code, b.unsub_token, b.created_at, b.installments, b.cur,
      'installments', 'C' || (d.done + 1), d.done + 1,
      (b.first_due_date + make_interval(months => d.done))::date, b.exp, 0::numeric
    from base b
    cross join lateral cotejo_member_totals(b.member_id, null, b.cur, false) t
    cross join lateral (select floor((t.confirmed + t.review) / b.exp + 0.000001)::int as done) d
    where b.period_type = 'installments' and b.first_due_date is not null and b.exp > 0 and b.installments is not null
      and d.done < b.installments
    union all
    select b.member_id, b.group_id, b.email, b.display_name, b.group_name, b.org_name, b.timing, b.link_code,
      b.member_code, b.unsub_token, b.created_at, b.installments, b.cur,
      'once', 'U', null, b.first_due_date, b.exp,
      (select t.confirmed + t.review from cotejo_member_totals(b.member_id, null, b.cur, false) t)
    from base b where b.period_type = 'once' and b.first_due_date is not null
  ),
  due as (
    select distinct on (c.member_id) c.*
    from calc c
    where (c.kind = 'installments' or (c.amount is null and c.paid = 0) or (c.amount is not null and c.paid < c.amount - 0.005))
      and c.created_at::date <= c.due_date
      and case c.timing
            when 'before3' then p_today = c.due_date - 3
            when 'due' then p_today = c.due_date
            when 'after2' then p_today = c.due_date + 2
            when 'weekly' then p_today >= c.due_date - 3 and p_today <= c.due_date + 60 and (p_today - (c.due_date - 3)) % 7 = 0
            else false
          end
      and not exists (select 1 from payment_group_reminder_log l where l.member_id = c.member_id and l.sent_on > p_today - 3)
    order by c.member_id, c.due_date
  )
  select c.member_id, c.group_id, c.email, c.display_name, c.group_name, c.org_name, c.kind, c.amount,
    c.installment_no, c.installments, c.due_date, c.due_key, c.link_code, c.member_code, c.unsub_token,
    (select count(*)::int from payment_group_reminder_log l where l.member_id = c.member_id and l.due_key = c.due_key),
    c.cur
  from due c
  limit 500
$function$;

revoke execute on function public.group_reminders_due(date) from public, anon, authenticated;
grant execute on function public.group_reminders_due(date) to service_role;
