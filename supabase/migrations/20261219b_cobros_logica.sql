-- Cobros (grupos): corrige la lógica de "quién pagó" (19-dic-2026).
-- 1) El mes se calcula con la hora de Honduras, no con UTC.
-- 2) Quien paga puede elegir el mes; el administrador puede moverlo.
-- 3) Tres estados: pagó (confirmado y completo), en revisión, abonó (parcial), falta.
-- 4) Se suman los pagos del mes en vez de tomar solo el último.
-- 5) El enlace general reconoce a la misma persona (teléfono o nombre) en vez de duplicarla.
-- 6) Orden natural (Casa 1, 2 … 10) y moneda correcta en pagos manuales.
-- 7) Un comprobante repetido ya no entrega el seguimiento de otra persona.

create or replace function public.cotejo_period_now()
returns text language sql stable set search_path = public as $$
  select to_char(now() at time zone 'America/Tegucigalpa', 'YYYY-MM')
$$;

create or replace function public.cotejo_valid_period(p text)
returns boolean language sql immutable as $$
  select p ~ '^\d{4}-(0[1-9]|1[0-2])$'
$$;

-- Orden natural para nombres con número ("Casa 2" antes que "Casa 10").
create or replace function public.cotejo_natural_key(p text)
returns text language sql immutable as $$
  select regexp_replace(lower(coalesce(p, '')), '\d+', '', 'g') || '|' ||
         lpad(coalesce(substring(p from '\d+'), ''), 12, '0') || '|' || lower(coalesce(p, ''))
$$;

-- ---------- Lista de personas con su estado del mes ----------
drop function if exists public.list_payment_group_members(uuid, text);
create function public.list_payment_group_members(p_group_id uuid, p_period text)
returns table (
  member_id uuid, display_name text, identifier text, contact text, expected_amount numeric,
  member_code text, source text, active boolean, paid boolean, paid_amount numeric,
  entry_status text, entry_method text, submission_id uuid, submitted_at timestamptz,
  evidence_path text, paid_quantity integer,
  pay_state text, confirmed_amount numeric, review_amount numeric, paid_currency text, submissions_count integer
)
language plpgsql security definer set search_path = public as $$
declare
  v_org_id uuid; v_role text; v_period_type text; v_default numeric; v_period text;
begin
  select g.organization_id, g.period_type, g.default_expected_amount into v_org_id, v_period_type, v_default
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
      (st.state = 'paid') as paid,
      coalesce(agg.confirmed_sum, 0) + coalesce(agg.review_sum, 0),
      last.status, last.entry_method, last.id, last.created_at, last.evidence_path,
      coalesce(agg.qty, 1)::int,
      st.state, coalesce(agg.confirmed_sum, 0), coalesce(agg.review_sum, 0),
      coalesce(last.currency, 'HNL'), coalesce(agg.n, 0)::int
    from payment_group_members m
    left join lateral (
      select
        sum(gs.amount) filter (where gs.status = 'confirmed') as confirmed_sum,
        sum(gs.amount) filter (where gs.status = 'pending') as review_sum,
        sum(coalesce(gs.quantity, 1)) as qty,
        count(*) as n
      from guest_submissions gs
      where gs.group_member_id = m.id and gs.status in ('confirmed', 'pending')
        and ((v_period is null and gs.group_period is null) or gs.group_period = v_period)
    ) agg on true
    left join lateral (
      select gs.id, gs.status, gs.entry_method, gs.created_at, gs.evidence_path, gs.currency
      from guest_submissions gs
      where gs.group_member_id = m.id and gs.status in ('confirmed', 'pending')
        and ((v_period is null and gs.group_period is null) or gs.group_period = v_period)
      order by gs.created_at desc limit 1
    ) last on true
    cross join lateral (
      select case
        when coalesce(agg.confirmed_sum, 0) > 0
             and (coalesce(m.expected_amount, v_default) is null or coalesce(agg.qty, 1) > 1
                  or agg.confirmed_sum >= coalesce(m.expected_amount, v_default)) then 'paid'
        when coalesce(agg.review_sum, 0) > 0 then 'review'
        when coalesce(agg.confirmed_sum, 0) > 0 then 'partial'
        else 'missing' end as state
    ) st
    where m.group_id = p_group_id
    order by cotejo_natural_key(m.display_name);
end;
$$;
revoke all on function public.list_payment_group_members(uuid, text) from public, anon;
grant execute on function public.list_payment_group_members(uuid, text) to authenticated;

-- ---------- Resumen por mes: solo cuenta pagos confirmados y completos ----------
drop function if exists public.list_payment_group_periods(uuid);
create function public.list_payment_group_periods(p_group_id uuid)
returns table (period text, paid_count integer, total_count integer, review_count integer)
language plpgsql security definer set search_path = public as $$
declare
  v_org_id uuid; v_role text; v_period_type text; v_created_at timestamptz; v_default numeric; v_total int;
begin
  select g.organization_id, g.period_type, g.created_at, g.default_expected_amount
  into v_org_id, v_period_type, v_created_at, v_default from payment_groups g where g.id = p_group_id;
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
    sums as (
      select gs.group_member_id, gs.group_period,
        sum(gs.amount) filter (where gs.status = 'confirmed') as c,
        sum(gs.amount) filter (where gs.status = 'pending') as r,
        sum(coalesce(gs.quantity, 1)) as q
      from guest_submissions gs
      where gs.group_id = p_group_id and gs.status in ('confirmed', 'pending')
      group by 1, 2
    )
    select p.period,
      (select count(*)::int from sums s join payment_group_members m on m.id = s.group_member_id
        where s.group_period = p.period and coalesce(s.c, 0) > 0
          and (coalesce(m.expected_amount, v_default) is null or s.q > 1 or s.c >= coalesce(m.expected_amount, v_default))),
      v_total,
      (select count(*)::int from sums s join payment_group_members m on m.id = s.group_member_id
        where s.group_period = p.period and coalesce(s.r, 0) > 0
          and not (coalesce(s.c, 0) > 0 and (coalesce(m.expected_amount, v_default) is null or s.q > 1 or s.c >= coalesce(m.expected_amount, v_default))))
    from periods p
    order by p.period desc;
end;
$$;
revoke all on function public.list_payment_group_periods(uuid) from public, anon;
grant execute on function public.list_payment_group_periods(uuid) to authenticated;

-- ---------- Historial por persona (racha): mismo criterio y hora de Honduras ----------
create or replace function public.list_payment_group_member_history(p_group_id uuid, p_periods_limit integer default 6)
returns table (member_id uuid, display_name text, identifier text, history jsonb)
language plpgsql security definer set search_path = public as $$
declare
  v_org_id uuid; v_role text; v_period_type text; v_created_at timestamptz; v_default numeric; v_start date; v_now date;
begin
  select g.organization_id, g.period_type, g.created_at, g.default_expected_amount
  into v_org_id, v_period_type, v_created_at, v_default from payment_groups g where g.id = p_group_id;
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
        'paid', case
          when date_trunc('month', m.created_at at time zone 'America/Tegucigalpa') > p.period_start then null
          else coalesce((
            select sum(gs.amount) filter (where gs.status = 'confirmed') > 0
              and (coalesce(m.expected_amount, v_default) is null or sum(coalesce(gs.quantity, 1)) > 1
                   or sum(gs.amount) filter (where gs.status = 'confirmed') >= coalesce(m.expected_amount, v_default))
            from guest_submissions gs
            where gs.group_member_id = m.id and gs.group_period = p.period and gs.status in ('confirmed', 'pending')
          ), false) end,
        'review', exists (select 1 from guest_submissions gs where gs.group_member_id = m.id and gs.group_period = p.period and gs.status = 'pending')
      ) order by p.period asc) as history
    from payment_group_members m
    cross join periods p
    where m.group_id = p_group_id
    group by m.id, m.display_name, m.identifier
    order by cotejo_natural_key(m.display_name);
end;
$$;

-- ---------- Pago registrado a mano: moneda y mes válidos ----------
drop function if exists public.register_manual_group_payment(uuid, uuid, numeric, text, date, text, text);
create function public.register_manual_group_payment(
  p_group_id uuid, p_member_id uuid, p_amount numeric, p_period text, p_transaction_date date,
  p_notes text, p_evidence_path text, p_currency text default 'HNL'
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org_id uuid; v_period_type text; v_period text; v_role text; v_membership_id uuid; v_member_group_id uuid; v_id uuid;
begin
  select g.organization_id, g.period_type into v_org_id, v_period_type from payment_groups g where g.id = p_group_id;
  if v_org_id is null then raise exception 'Grupo no encontrado'; end if;

  select m.role, m.id into v_role, v_membership_id from memberships m
  where m.organization_id = v_org_id and m.user_id = auth.uid() and m.status = 'active';
  if v_role is null or v_role not in ('propietario', 'admin', 'contador', 'supervisor') then
    raise exception 'No autorizado';
  end if;

  select pm.group_id into v_member_group_id from payment_group_members pm where pm.id = p_member_id;
  if v_member_group_id is null or v_member_group_id <> p_group_id then
    raise exception 'Esa persona no pertenece a este grupo';
  end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Ingresa un monto válido'; end if;
  if coalesce(p_currency, 'HNL') not in ('HNL', 'USD') then raise exception 'Moneda no válida'; end if;

  v_period := case when v_period_type <> 'monthly' then null
                   when p_period is not null and cotejo_valid_period(p_period) then p_period
                   else cotejo_period_now() end;

  insert into guest_submissions (
    organization_id, group_id, group_member_id, group_period, entry_method, registered_by,
    amount, currency, transaction_date, notes, evidence_path, status, reviewed_at, reviewed_by
  ) values (
    v_org_id, p_group_id, p_member_id, v_period, 'manual', v_membership_id,
    p_amount, coalesce(p_currency, 'HNL'), p_transaction_date, nullif(trim(p_notes), ''), p_evidence_path, 'confirmed', now(), auth.uid()
  ) returning id into v_id;

  return jsonb_build_object('submission_id', v_id);
end;
$$;
revoke all on function public.register_manual_group_payment(uuid, uuid, numeric, text, date, text, text, text) from public, anon;
grant execute on function public.register_manual_group_payment(uuid, uuid, numeric, text, date, text, text, text) to authenticated;

-- ---------- El administrador mueve un pago a otro mes ----------
create or replace function public.set_guest_submission_period(p_submission_id uuid, p_period text)
returns void language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_type text;
begin
  select gs.organization_id, g.period_type into v_org, v_type
  from guest_submissions gs join payment_groups g on g.id = gs.group_id
  where gs.id = p_submission_id;
  if v_org is null then raise exception 'Pago no encontrado'; end if;
  if v_type <> 'monthly' then raise exception 'Este cobro no es mensual'; end if;
  if not cotejo_valid_period(p_period) then raise exception 'Mes no válido'; end if;
  if not exists (select 1 from memberships m where m.organization_id = v_org and m.user_id = auth.uid()
                 and m.status = 'active' and m.role in ('propietario', 'admin', 'contador', 'supervisor')) then
    raise exception 'No autorizado';
  end if;
  update guest_submissions set group_period = p_period where id = p_submission_id;
end;
$$;
revoke all on function public.set_guest_submission_period(uuid, text) from public, anon;
grant execute on function public.set_guest_submission_period(uuid, text) to authenticated;

-- ---------- Meses que le faltan a una persona (para sugerir en su enlace) ----------
create or replace function public.member_unpaid_periods(p_link_code text, p_member_code text)
returns table (period text) language plpgsql stable security definer set search_path = public as $$
declare v_group record; v_member record; v_now date;
begin
  select g.id, g.period_type, g.created_at, g.default_expected_amount into v_group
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
    where coalesce((
      select sum(gs.amount) from guest_submissions gs
      where gs.group_member_id = v_member.id and gs.group_period = to_char(gm, 'YYYY-MM') and gs.status in ('confirmed', 'pending')
    ), 0) < coalesce(v_member.expected_amount, v_group.default_expected_amount, 0.01)
    order by 1;
end;
$$;
grant execute on function public.member_unpaid_periods(text, text) to anon, authenticated;

-- ---------- Envío del comprobante por enlace ----------
drop function if exists public.submit_guest_payment(uuid, text, text, numeric, text, text, date, text, text, text, text, text, text, boolean, text, text, text, numeric, text, text, date, jsonb, uuid, uuid, integer);
create function public.submit_guest_payment(
  p_organization_id uuid, p_submitter_name text, p_submitter_contact text, p_amount numeric, p_currency text,
  p_reference_raw text, p_transaction_date date, p_origin_bank text, p_origin_account_holder text,
  p_origin_account_number text, p_notes text, p_evidence_path text, p_file_hash text, p_is_in_person boolean,
  p_perceptual_hash text, p_detected_bank text, p_detected_account_last4 text, p_ai_amount numeric,
  p_ai_currency text, p_ai_reference_raw text, p_ai_transaction_date date, p_ai_confidence jsonb,
  p_group_id uuid, p_group_member_id uuid, p_quantity integer, p_group_period text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id uuid; v_token uuid; v_existing_token uuid; v_existing_member uuid; v_existing_contact text;
  v_duplicate_reference boolean; v_hash_elsewhere boolean; v_similar_elsewhere boolean; v_phash bigint;
  v_ip text; v_recent_count int; v_group_period_type text; v_group_created timestamptz; v_group_period text;
  v_member_id uuid; v_qty integer := 1; v_now text; v_contact_digits text;
begin
  if not exists (select 1 from organizations where id = p_organization_id and status = 'active') then
    raise exception 'Empresa no encontrada';
  end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Ingresa un monto válido'; end if;
  if p_currency not in ('HNL', 'USD') then raise exception 'Moneda no válida'; end if;

  if p_group_id is not null then
    select g.period_type, g.created_at into v_group_period_type, v_group_created
    from payment_groups g where g.id = p_group_id and g.organization_id = p_organization_id and g.active;
    if v_group_period_type is null then raise exception 'Grupo no válido'; end if;

    select case when q.allow_quantity then greatest(1, least(coalesce(p_quantity, 1), q.quantity_max)) else 1 end
      into v_qty from public.group_quantity_settings(p_group_id) q;

    -- Mes que se paga: el que elige la persona (hasta 12 meses atrás o 2 adelante), si no, el actual.
    v_now := cotejo_period_now();
    v_group_period := case
      when v_group_period_type <> 'monthly' then null
      when p_group_period is not null and cotejo_valid_period(p_group_period)
           and to_date(p_group_period || '-01', 'YYYY-MM-DD') between to_date(v_now || '-01', 'YYYY-MM-DD') - interval '12 months'
                                                               and to_date(v_now || '-01', 'YYYY-MM-DD') + interval '2 months'
        then p_group_period
      else v_now end;

    if p_group_member_id is not null then
      select pm.id into v_member_id from payment_group_members pm
      where pm.id = p_group_member_id and pm.group_id = p_group_id and pm.active;
      if v_member_id is null then raise exception 'Enlace no válido'; end if;
    end if;
  end if;

  -- Repetido por referencia + monto ya confirmado: solo se devuelve el seguimiento si es de la misma persona.
  if nullif(trim(p_reference_raw), '') is not null then
    select gs.tracking_token, gs.group_member_id, gs.submitter_contact into v_existing_token, v_existing_member, v_existing_contact
    from guest_submissions gs
    where gs.organization_id = p_organization_id and gs.status = 'confirmed'
      and lower(trim(gs.reference_raw)) = lower(trim(p_reference_raw)) and gs.amount = p_amount
    order by gs.created_at desc limit 1;
    if v_existing_token is not null then
      return jsonb_build_object('duplicate', true, 'tracking_token',
        case when (v_member_id is not null and v_existing_member = v_member_id)
                  or (nullif(trim(p_submitter_contact), '') is not null and v_existing_contact = trim(p_submitter_contact))
             then v_existing_token end);
    end if;
  end if;

  begin
    v_ip := split_part(coalesce((current_setting('request.headers', true)::json ->> 'x-forwarded-for'), ''), ',', 1);
  exception when others then v_ip := null;
  end;
  if v_ip is not null and v_ip <> '' then
    select count(*) into v_recent_count from guest_rate_events
    where scope = 'submit' and ip = v_ip and organization_id = p_organization_id and created_at > now() - interval '1 hour';
    if v_recent_count >= 20 then
      raise exception 'Se detectaron demasiados envíos seguidos. Espera unos minutos e intenta de nuevo.';
    end if;
    insert into guest_rate_events (scope, ip, organization_id) values ('submit', v_ip, p_organization_id);
  end if;

  begin v_phash := nullif(p_perceptual_hash, '')::bigint;
  exception when others then v_phash := null;
  end;

  if p_file_hash is not null then
    select gs.tracking_token, gs.group_member_id, gs.submitter_contact into v_existing_token, v_existing_member, v_existing_contact
    from guest_submissions gs where gs.organization_id = p_organization_id and gs.file_hash = p_file_hash limit 1;
    if v_existing_token is not null then
      return jsonb_build_object('duplicate', true, 'tracking_token',
        case when (v_member_id is not null and v_existing_member = v_member_id)
                  or (nullif(trim(p_submitter_contact), '') is not null and v_existing_contact = trim(p_submitter_contact))
             then v_existing_token end);
    end if;
    v_hash_elsewhere := exists (select 1 from guest_submissions where file_hash = p_file_hash and organization_id <> p_organization_id);
  else
    v_hash_elsewhere := false;
  end if;

  if v_phash is not null then
    v_similar_elsewhere := exists (
      select 1 from guest_submissions where perceptual_hash is not null and organization_id <> p_organization_id
        and bit_count((perceptual_hash # v_phash)::bit(64)) <= 3);
  else
    v_similar_elsewhere := false;
  end if;

  -- Enlace general: reconoce a la misma persona por teléfono (últimos 8 dígitos) o por nombre.
  if p_group_id is not null and v_member_id is null then
    v_contact_digits := right(regexp_replace(coalesce(p_submitter_contact, ''), '\D', '', 'g'), 8);
    if length(v_contact_digits) = 8 then
      select pm.id into v_member_id from payment_group_members pm
      where pm.group_id = p_group_id and pm.active
        and right(regexp_replace(coalesce(pm.contact, ''), '\D', '', 'g'), 8) = v_contact_digits
      order by pm.created_at limit 1;
    end if;
    if v_member_id is null and nullif(trim(p_submitter_name), '') is not null then
      select pm.id into v_member_id from payment_group_members pm
      where pm.group_id = p_group_id and pm.active
        and lower(regexp_replace(trim(pm.display_name), '\s+', ' ', 'g')) = lower(regexp_replace(trim(p_submitter_name), '\s+', ' ', 'g'))
      order by pm.created_at limit 1;
    end if;
    if v_member_id is null then
      insert into payment_group_members (group_id, display_name, contact, source)
      values (p_group_id, coalesce(nullif(trim(p_submitter_name), ''), 'Sin nombre'), nullif(trim(p_submitter_contact), ''), 'auto')
      returning id into v_member_id;
    end if;
  end if;

  v_duplicate_reference := p_reference_raw is not null and exists (
    select 1 from guest_submissions where organization_id = p_organization_id
      and reference_raw = p_reference_raw and status not in ('not_confirmed', 'discarded'));

  insert into guest_submissions (
    organization_id, submitter_name, submitter_contact, amount, currency,
    reference_raw, transaction_date, origin_bank, origin_account_holder,
    origin_account_number, notes, evidence_path, file_hash, is_in_person,
    hash_seen_elsewhere, perceptual_hash, similar_hash_elsewhere,
    detected_bank, detected_account_last4, ai_amount, ai_currency,
    ai_reference_raw, ai_transaction_date, ai_confidence,
    group_id, group_member_id, group_period, quantity
  ) values (
    p_organization_id, nullif(trim(p_submitter_name), ''), nullif(trim(p_submitter_contact), ''), p_amount, p_currency,
    nullif(trim(p_reference_raw), ''), p_transaction_date, nullif(trim(p_origin_bank), ''), nullif(trim(p_origin_account_holder), ''),
    nullif(trim(p_origin_account_number), ''), nullif(trim(p_notes), ''), p_evidence_path, p_file_hash, coalesce(p_is_in_person, false),
    coalesce(v_hash_elsewhere, false), v_phash, coalesce(v_similar_elsewhere, false),
    nullif(trim(p_detected_bank), ''), nullif(trim(p_detected_account_last4), ''), p_ai_amount, p_ai_currency,
    nullif(trim(p_ai_reference_raw), ''), p_ai_transaction_date, p_ai_confidence,
    p_group_id, v_member_id, v_group_period, v_qty
  ) returning id, tracking_token into v_id, v_token;

  return jsonb_build_object('duplicate', false, 'submission_id', v_id, 'tracking_token', v_token, 'duplicate_reference', v_duplicate_reference);
end;
$$;
revoke all on function public.submit_guest_payment(uuid, text, text, numeric, text, text, date, text, text, text, text, text, text, boolean, text, text, text, numeric, text, text, date, jsonb, uuid, uuid, integer, text) from public;
grant execute on function public.submit_guest_payment(uuid, text, text, numeric, text, text, date, text, text, text, text, text, text, boolean, text, text, text, numeric, text, text, date, jsonb, uuid, uuid, integer, text) to anon, authenticated;
