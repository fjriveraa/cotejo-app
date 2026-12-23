-- Reglas de dinero (auditoría P0, 23-dic-2026)
--  1. "Pagado" solo cuando lo CONFIRMADO cubre la obligación. El número de
--     comprobantes ya no cuenta (antes: L100 + L100 sobre L1,000 = Pagado).
--  2. Cada obligación tiene su moneda. Solo se suma lo que está en esa moneda;
--     lo demás se devuelve aparte (other_currency) y nunca se mezcla.
--  3. Confirmado, en revisión y comprobantes recibidos van por separado.
-- La misma regla vive en src/lib/settlement.js (settleState).

-- ── Moneda del grupo ───────────────────────────────────────────────────────
alter table payment_groups add column if not exists currency text not null default 'HNL';
do $$ begin
  alter table payment_groups add constraint payment_groups_currency_chk check (currency in ('HNL', 'USD'));
exception when duplicate_object then null; end $$;

-- La moneda de un grupo o carpeta con pagos ya no se cambia: cambiarla
-- reinterpretaría el historial.
create or replace function cotejo_lock_group_currency() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.currency is distinct from old.currency
     and exists (select 1 from guest_submissions gs where gs.group_id = new.id and gs.status in ('confirmed', 'pending')) then
    raise exception 'Este grupo ya tiene pagos: su moneda no se puede cambiar.';
  end if;
  return new;
end $$;
drop trigger if exists trg_lock_group_currency on payment_groups;
create trigger trg_lock_group_currency before update of currency on payment_groups
  for each row execute function cotejo_lock_group_currency();

create or replace function cotejo_lock_folder_currency() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.currency is distinct from old.currency
     and exists (select 1 from outgoing_payments p where p.folder_id = new.id) then
    raise exception 'Esta carpeta ya tiene pagos: su moneda no se puede cambiar.';
  end if;
  return new;
end $$;
drop trigger if exists trg_lock_folder_currency on outgoing_folders;
create trigger trg_lock_folder_currency before update of currency on outgoing_folders
  for each row execute function cotejo_lock_folder_currency();

create or replace function set_payment_group_currency(p_group_id uuid, p_currency text) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid;
begin
  if p_currency not in ('HNL', 'USD') then raise exception 'Moneda no válida'; end if;
  select organization_id into v_org from payment_groups where id = p_group_id;
  if v_org is null then raise exception 'Grupo no encontrado'; end if;
  if not exists (select 1 from memberships m where m.organization_id = v_org and m.user_id = auth.uid()
                 and m.status = 'active' and m.role in ('propietario', 'admin')) then
    raise exception 'No autorizado';
  end if;
  update payment_groups set currency = p_currency where id = p_group_id;
end $$;
revoke all on function set_payment_group_currency(uuid, text) from public, anon;
grant execute on function set_payment_group_currency(uuid, text) to authenticated;

-- ── Regla única de estado ──────────────────────────────────────────────────
create or replace function cotejo_settle_state(p_required numeric, p_confirmed numeric, p_review numeric)
returns text language sql immutable as $$
  select case
    when (p_required is null or p_required <= 0) and coalesce(p_confirmed, 0) > 0 then 'paid'
    when p_required > 0 and coalesce(p_confirmed, 0) >= p_required - 0.005 then 'paid'
    when coalesce(p_review, 0) > 0 then 'review'
    when coalesce(p_confirmed, 0) > 0 then 'partial'
    else 'missing' end
$$;

-- Totales de una persona en un periodo (null = cobro sin periodo), separados
-- por estado y por moneda. units: unidades declaradas, solo si el grupo las usa.
create or replace function cotejo_member_totals(p_member uuid, p_period text, p_currency text, p_allow_qty boolean)
returns table(confirmed numeric, review numeric, receipts int, units int, other_currency jsonb)
language sql stable set search_path = public as $$
  with s as (
    select gs.amount, gs.status, coalesce(gs.currency, 'HNL') as cur, coalesce(gs.quantity, 1) as q
    from guest_submissions gs
    where gs.group_member_id = p_member and gs.status in ('confirmed', 'pending')
      and ((p_period is null and gs.group_period is null) or gs.group_period = p_period)
  )
  select
    coalesce(sum(amount) filter (where cur = p_currency and status = 'confirmed'), 0),
    coalesce(sum(amount) filter (where cur = p_currency and status = 'pending'), 0),
    count(*)::int,
    case when p_allow_qty then greatest(coalesce(sum(q) filter (where cur = p_currency), 0), 1)::int else 1 end,
    (select jsonb_object_agg(cur, t) from (select cur, sum(amount) t from s where cur <> p_currency group by cur) o)
  from s
$$;
revoke all on function cotejo_member_totals(uuid, text, text, boolean) from public, anon, authenticated;

-- ── Lista de personas de un grupo ──────────────────────────────────────────
drop function if exists list_payment_group_members(uuid, text);
create function list_payment_group_members(p_group_id uuid, p_period text default null)
returns table(member_id uuid, display_name text, identifier text, contact text, expected_amount numeric,
  member_code text, source text, active boolean, paid boolean, paid_amount numeric, entry_status text,
  entry_method text, submission_id uuid, submitted_at timestamptz, evidence_path text, paid_quantity integer,
  pay_state text, confirmed_amount numeric, review_amount numeric, paid_currency text, submissions_count integer,
  currency text, required_amount numeric, other_currency jsonb)
language plpgsql security definer set search_path = public as $$
declare
  v_org_id uuid; v_role text; v_period_type text; v_default numeric; v_period text; v_cur text; v_qty boolean;
begin
  select g.organization_id, g.period_type, g.default_expected_amount, g.currency, g.allow_quantity
  into v_org_id, v_period_type, v_default, v_cur, v_qty
  from payment_groups g where g.id = p_group_id;
  if v_org_id is null then raise exception 'Grupo no encontrado'; end if;

  select m.role into v_role from memberships m
  where m.organization_id = v_org_id and m.user_id = auth.uid() and m.status = 'active';
  if v_role is null or v_role not in ('propietario', 'admin', 'contador', 'supervisor', 'auditor') then
    raise exception 'No autorizado';
  end if;

  v_period := case when p_period is not null then p_period
                   when v_period_type = 'monthly' then cotejo_period_now() else null end;

  return query
    select
      m.id, m.display_name, m.identifier, m.contact, m.expected_amount,
      m.member_code, m.source, m.active,
      (st.state = 'paid'),
      t.confirmed + t.review,
      last.status, last.entry_method, last.id, last.created_at, last.evidence_path,
      t.units,
      st.state, t.confirmed, t.review,
      v_cur, t.receipts,
      v_cur, req.amount, t.other_currency
    from payment_group_members m
    cross join lateral cotejo_member_totals(m.id, v_period, v_cur, coalesce(v_qty, false)) t
    cross join lateral (select coalesce(m.expected_amount, v_default) * t.units as amount) req
    cross join lateral (select cotejo_settle_state(req.amount, t.confirmed, t.review) as state) st
    left join lateral (
      select gs.id, gs.status, gs.entry_method, gs.created_at, gs.evidence_path
      from guest_submissions gs
      where gs.group_member_id = m.id and gs.status in ('confirmed', 'pending')
        and ((v_period is null and gs.group_period is null) or gs.group_period = v_period)
      order by gs.created_at desc limit 1
    ) last on true
    where m.group_id = p_group_id
    order by cotejo_natural_key(m.display_name);
end $$;
revoke all on function list_payment_group_members(uuid, text) from public, anon;
grant execute on function list_payment_group_members(uuid, text) to authenticated;

-- ── Historial por mes ──────────────────────────────────────────────────────
create or replace function list_payment_group_member_history(p_group_id uuid, p_periods_limit integer default 6)
returns table(member_id uuid, display_name text, identifier text, history jsonb)
language plpgsql security definer set search_path = public as $$
declare
  v_org_id uuid; v_role text; v_period_type text; v_created_at timestamptz; v_default numeric;
  v_start date; v_now date; v_cur text; v_qty boolean;
begin
  select g.organization_id, g.period_type, g.created_at, g.default_expected_amount, g.currency, g.allow_quantity
  into v_org_id, v_period_type, v_created_at, v_default, v_cur, v_qty from payment_groups g where g.id = p_group_id;
  if v_org_id is null then raise exception 'Grupo no encontrado'; end if;

  select m.role into v_role from memberships m
  where m.organization_id = v_org_id and m.user_id = auth.uid() and m.status = 'active';
  if v_role is null or v_role not in ('propietario', 'admin', 'contador', 'supervisor', 'auditor') then
    raise exception 'No autorizado';
  end if;
  if v_period_type <> 'monthly' then return; end if;

  v_now := date_trunc('month', now() at time zone 'America/Tegucigalpa')::date;
  v_start := greatest(v_now - ((p_periods_limit - 1) || ' months')::interval,
                      date_trunc('month', v_created_at at time zone 'America/Tegucigalpa'))::date;

  return query
    with periods as (
      select to_char(gm, 'YYYY-MM') as period, gm::date as period_start
      from generate_series(v_start::timestamp, v_now::timestamp, interval '1 month') gm
    )
    select m.id, m.display_name, m.identifier,
      jsonb_agg(jsonb_build_object(
        'period', p.period,
        'paid', case when date_trunc('month', m.created_at at time zone 'America/Tegucigalpa') > p.period_start then null
                     else cotejo_settle_state(coalesce(m.expected_amount, v_default) * t.units, t.confirmed, t.review) = 'paid' end,
        'review', t.review > 0
      ) order by p.period asc)
    from payment_group_members m
    cross join periods p
    cross join lateral cotejo_member_totals(m.id, p.period, v_cur, coalesce(v_qty, false)) t
    where m.group_id = p_group_id
    group by m.id, m.display_name, m.identifier
    order by cotejo_natural_key(m.display_name);
end $$;

-- ── Resumen por mes ────────────────────────────────────────────────────────
create or replace function list_payment_group_periods(p_group_id uuid)
returns table(period text, paid_count integer, total_count integer, review_count integer)
language plpgsql security definer set search_path = public as $$
declare
  v_org_id uuid; v_role text; v_period_type text; v_created_at timestamptz; v_default numeric; v_total int;
  v_cur text; v_qty boolean;
begin
  select g.organization_id, g.period_type, g.created_at, g.default_expected_amount, g.currency, g.allow_quantity
  into v_org_id, v_period_type, v_created_at, v_default, v_cur, v_qty from payment_groups g where g.id = p_group_id;
  if v_org_id is null then raise exception 'Grupo no encontrado'; end if;

  select m.role into v_role from memberships m
  where m.organization_id = v_org_id and m.user_id = auth.uid() and m.status = 'active';
  if v_role is null or v_role not in ('propietario', 'admin', 'contador', 'supervisor', 'auditor') then
    raise exception 'No autorizado';
  end if;
  if v_period_type <> 'monthly' then return; end if;

  select count(*) into v_total from payment_group_members m where m.group_id = p_group_id and m.active;

  return query
    with periods as (
      select to_char(gm, 'YYYY-MM') as period
      from generate_series(date_trunc('month', v_created_at at time zone 'America/Tegucigalpa'),
                           date_trunc('month', now() at time zone 'America/Tegucigalpa'), interval '1 month') gm
    ),
    st as (
      select p.period, cotejo_settle_state(coalesce(m.expected_amount, v_default) * t.units, t.confirmed, t.review) as state
      from periods p
      cross join payment_group_members m
      cross join lateral cotejo_member_totals(m.id, p.period, v_cur, coalesce(v_qty, false)) t
      where m.group_id = p_group_id and t.receipts > 0
    )
    select p.period,
      (select count(*)::int from st where st.period = p.period and st.state = 'paid'),
      v_total,
      (select count(*)::int from st where st.period = p.period and st.state = 'review')
    from periods p
    order by p.period desc;
end $$;

-- ── Lo que ve quien paga (enlace individual) ───────────────────────────────
-- Cuenta lo que ya tiene comprobante (confirmado + en revisión) en la moneda
-- del grupo, para no pedirle que pague dos veces la misma cuota.
create or replace function member_link_status(p_link_code text, p_member_code text)
returns table(installments integer, installment_amount numeric, paid_count integer, next_due date, has_email boolean)
language plpgsql stable security definer set search_path = public as $$
declare v_g record; v_m record; v_exp numeric; v_paid int; t record;
begin
  select g.id, g.period_type, g.installments, g.first_due_date, g.default_expected_amount, g.currency into v_g
  from payment_groups g where g.link_code = p_link_code and g.active;
  if v_g.id is null or p_member_code is null then return; end if;
  select pm.id, pm.expected_amount, pm.email into v_m
  from payment_group_members pm where pm.member_code = p_member_code and pm.group_id = v_g.id and pm.active;
  if v_m.id is null then return; end if;

  v_exp := coalesce(v_m.expected_amount, v_g.default_expected_amount);
  if v_g.period_type = 'installments' and v_g.installments is not null and v_exp > 0 then
    select * into t from cotejo_member_totals(v_m.id, null, v_g.currency, false);
    v_paid := least(v_g.installments, floor((t.confirmed + t.review) / v_exp + 0.000001)::int);
    return query select v_g.installments, v_exp, v_paid,
      case when v_g.first_due_date is null or v_paid >= v_g.installments then null
           else (v_g.first_due_date + make_interval(months => v_paid))::date end,
      v_m.email is not null;
  else
    return query select null::int, null::numeric, null::int, null::date, v_m.email is not null;
  end if;
end $$;

create or replace function member_unpaid_periods(p_link_code text, p_member_code text)
returns table(period text)
language plpgsql stable security definer set search_path = public as $$
declare v_group record; v_member record; v_now date;
begin
  select g.id, g.period_type, g.created_at, g.default_expected_amount, g.currency, g.allow_quantity into v_group
  from payment_groups g where g.link_code = p_link_code and g.active;
  if v_group.id is null or v_group.period_type <> 'monthly' or p_member_code is null then return; end if;

  select pm.id, pm.created_at, pm.expected_amount into v_member
  from payment_group_members pm where pm.member_code = p_member_code and pm.group_id = v_group.id and pm.active;
  if v_member.id is null then return; end if;

  v_now := date_trunc('month', now() at time zone 'America/Tegucigalpa')::date;
  return query
    select to_char(gm, 'YYYY-MM')
    from generate_series(greatest(date_trunc('month', v_member.created_at at time zone 'America/Tegucigalpa'), v_now - interval '5 months'),
                         v_now::timestamp, interval '1 month') gm
    cross join lateral cotejo_member_totals(v_member.id, to_char(gm, 'YYYY-MM'), v_group.currency, coalesce(v_group.allow_quantity, false)) t
    where t.confirmed + t.review < coalesce(v_member.expected_amount, v_group.default_expected_amount, 0.01) - 0.005
    order by 1;
end $$;

-- ── Recordatorios por correo ───────────────────────────────────────────────
-- Igual que antes, pero solo suma lo que está en la moneda del grupo.
create or replace function group_reminders_due(p_today date default ((now() at time zone 'America/Tegucigalpa'))::date)
returns table(member_id uuid, group_id uuid, email text, display_name text, group_name text, org_name text, kind text,
  amount numeric, installment_no integer, installments integer, due_date date, due_key text, link_code text,
  member_code text, unsub_token uuid, sends_before integer)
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
      b.member_code, b.unsub_token, b.created_at, b.installments,
      'monthly'::text as kind, to_char(p_today, 'YYYY-MM') as due_key, null::int as installment_no,
      make_date(extract(year from p_today)::int, extract(month from p_today)::int,
        least(b.due_day, extract(day from (date_trunc('month', p_today) + interval '1 month - 1 day'))::int)) as due_date,
      b.exp as amount,
      (select t.confirmed + t.review from cotejo_member_totals(b.member_id, to_char(p_today, 'YYYY-MM'), b.cur, false) t) as paid
    from base b where b.period_type = 'monthly' and b.due_day is not null
    union all
    select b.member_id, b.group_id, b.email, b.display_name, b.group_name, b.org_name, b.timing, b.link_code,
      b.member_code, b.unsub_token, b.created_at, b.installments,
      'installments', 'C' || (d.done + 1), d.done + 1,
      (b.first_due_date + make_interval(months => d.done))::date, b.exp, 0::numeric
    from base b
    cross join lateral cotejo_member_totals(b.member_id, null, b.cur, false) t
    cross join lateral (select floor((t.confirmed + t.review) / b.exp + 0.000001)::int as done) d
    where b.period_type = 'installments' and b.first_due_date is not null and b.exp > 0 and b.installments is not null
      and d.done < b.installments
    union all
    select b.member_id, b.group_id, b.email, b.display_name, b.group_name, b.org_name, b.timing, b.link_code,
      b.member_code, b.unsub_token, b.created_at, b.installments,
      'once', 'U', null, b.first_due_date, b.exp,
      (select t.confirmed + t.review from cotejo_member_totals(b.member_id, null, b.cur, false) t)
    from base b where b.period_type = 'once' and b.first_due_date is not null
  )
  select c.member_id, c.group_id, c.email, c.display_name, c.group_name, c.org_name, c.kind, c.amount,
    c.installment_no, c.installments, c.due_date, c.due_key, c.link_code, c.member_code, c.unsub_token,
    (select count(*)::int from payment_group_reminder_log l where l.member_id = c.member_id and l.due_key = c.due_key)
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

-- ── Subgrupos: el monto confirmado solo suma la moneda de cada subgrupo ────
create or replace function list_payment_group_children(p_group_id uuid)
returns table(group_id uuid, name text, option_label text, default_expected_amount numeric, link_code text,
  active boolean, confirmed_count bigint, pending_count bigint, confirmed_amount numeric)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.option_label, c.default_expected_amount, c.link_code, c.active,
    (select count(*) from guest_submissions s where s.group_id = c.id and s.status = 'confirmed'),
    (select count(*) from guest_submissions s where s.group_id = c.id and s.status = 'pending'),
    (select coalesce(sum(s.amount), 0) from guest_submissions s
      where s.group_id = c.id and s.status = 'confirmed' and coalesce(s.currency, 'HNL') = c.currency)
  from payment_groups p
  join payment_groups c on c.parent_group_id = p.id
  where p.id = p_group_id
    and exists (select 1 from memberships m where m.organization_id = p.organization_id
                and m.user_id = auth.uid() and m.status = 'active'
                and m.role in ('propietario','admin','contador','supervisor','auditor'))
  order by c.default_expected_amount nulls last, c.created_at;
$$;
