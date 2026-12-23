-- Moneda de los grupos de cobro, parte 2 (23-dic-2026)
--  · Un subgrupo usa siempre la moneda de su grupo principal.
--  · El formulario de pago (payment_group_public_info) y los recordatorios
--    (group_reminders_due) devuelven la moneda para mostrarla.

-- ── Subgrupos heredan la moneda ────────────────────────────────────────────
-- "trg_a_…" corre antes que trg_lock_group_currency (orden alfabético).
create or replace function cotejo_inherit_group_currency() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.parent_group_id is not null then
    select p.currency into new.currency from payment_groups p where p.id = new.parent_group_id;
  end if;
  return new;
end $$;
drop trigger if exists trg_a_inherit_group_currency on payment_groups;
create trigger trg_a_inherit_group_currency before insert or update of parent_group_id, currency on payment_groups
  for each row execute function cotejo_inherit_group_currency();

-- El bloqueo también vigila el cambio de grupo principal: mover un grupo con
-- pagos debajo de un principal en otra moneda le cambiaría la moneda.
drop trigger if exists trg_lock_group_currency on payment_groups;
create trigger trg_lock_group_currency before update of currency, parent_group_id on payment_groups
  for each row execute function cotejo_lock_group_currency();

-- Al cambiar la moneda de un principal, sus subgrupos cambian con él. Si un
-- subgrupo ya tiene pagos, su bloqueo hace fallar todo el cambio.
create or replace function cotejo_propagate_group_currency() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.currency is distinct from old.currency then
    update payment_groups set currency = new.currency where parent_group_id = new.id and currency is distinct from new.currency;
  end if;
  return null;
end $$;
drop trigger if exists trg_propagate_group_currency on payment_groups;
create trigger trg_propagate_group_currency after update of currency on payment_groups
  for each row execute function cotejo_propagate_group_currency();

-- Alinea los subgrupos que ya existen (hoy todos están en HNL).
update payment_groups c set currency = p.currency
from payment_groups p where c.parent_group_id = p.id and c.currency is distinct from p.currency;

create or replace function set_payment_group_currency(p_group_id uuid, p_currency text) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_parent uuid;
begin
  if p_currency not in ('HNL', 'USD') then raise exception 'Moneda no válida'; end if;
  select organization_id, parent_group_id into v_org, v_parent from payment_groups where id = p_group_id;
  if v_org is null then raise exception 'Grupo no encontrado'; end if;
  if not exists (select 1 from memberships m where m.organization_id = v_org and m.user_id = auth.uid()
                 and m.status = 'active' and m.role in ('propietario', 'admin')) then
    raise exception 'No autorizado';
  end if;
  if v_parent is not null then
    raise exception 'Este subgrupo usa la moneda de su grupo principal. Cámbiala allí.';
  end if;
  update payment_groups set currency = p_currency where id = p_group_id;
end $$;

-- ── Formulario de pago: devuelve la moneda ─────────────────────────────────
drop function if exists payment_group_public_info(text);
create function payment_group_public_info(p_link_code text)
returns table(group_name text, organization_name text, image_paths text[], expected_amount numeric,
  allow_quantity boolean, quantity_label text, quantity_max integer, compact_layout boolean, currency text)
language sql stable security definer set search_path = public as $$
  select g.name, o.name, g.image_paths,
    case when (g.compact_layout or coalesce(pg.compact_layout, false)) then coalesce(g.default_expected_amount, pg.default_expected_amount) else g.default_expected_amount end,
    q.allow_quantity, q.quantity_label, q.quantity_max,
    (g.compact_layout or coalesce(pg.compact_layout, false)),
    g.currency
  from payment_groups g
  join organizations o on o.id = g.organization_id
  left join payment_groups pg on pg.id = g.parent_group_id
  cross join lateral public.group_quantity_settings(g.id) q
  where g.link_code = p_link_code and g.active and o.status = 'active';
$$;
grant execute on function payment_group_public_info(text) to anon, authenticated;

-- ── Recordatorios: devuelve la moneda ──────────────────────────────────────
drop function if exists group_reminders_due(date);
create function group_reminders_due(p_today date default ((now() at time zone 'America/Tegucigalpa'))::date)
returns table(member_id uuid, group_id uuid, email text, display_name text, group_name text, org_name text, kind text,
  amount numeric, installment_no integer, installments integer, due_date date, due_key text, link_code text,
  member_code text, unsub_token uuid, sends_before integer, currency text)
language sql stable security definer set search_path = public as $$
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
  calc as (
    select b.member_id, b.group_id, b.email, b.display_name, b.group_name, b.org_name, b.timing, b.link_code,
      b.member_code, b.unsub_token, b.created_at, b.installments, b.cur,
      'monthly'::text as kind, to_char(p_today, 'YYYY-MM') as due_key, null::int as installment_no,
      make_date(extract(year from p_today)::int, extract(month from p_today)::int,
        least(b.due_day, extract(day from (date_trunc('month', p_today) + interval '1 month - 1 day'))::int)) as due_date,
      b.exp as amount,
      (select t.confirmed + t.review from cotejo_member_totals(b.member_id, to_char(p_today, 'YYYY-MM'), b.cur, false) t) as paid
    from base b where b.period_type = 'monthly' and b.due_day is not null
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
  )
  select c.member_id, c.group_id, c.email, c.display_name, c.group_name, c.org_name, c.kind, c.amount,
    c.installment_no, c.installments, c.due_date, c.due_key, c.link_code, c.member_code, c.unsub_token,
    (select count(*)::int from payment_group_reminder_log l where l.member_id = c.member_id and l.due_key = c.due_key),
    c.cur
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
  limit 500
$$;
revoke all on function group_reminders_due(date) from public, anon, authenticated;
grant execute on function group_reminders_due(date) to service_role;
