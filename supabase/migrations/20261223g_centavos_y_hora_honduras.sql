-- Auditoría M01 y M02.
-- M01: el total del plan en cuotas se guarda tal como se escribió. Antes solo
-- se guardaba el monto de cada pago redondeado (L 1,000 / 6 = 166.67) y el
-- total quedaba en L 1,000.02: pagando exactamente L 1,000 faltaban dos centavos.
alter table public.outgoing_folders
  add column if not exists plan_total numeric(14,2) check (plan_total is null or plan_total >= 0);

-- M02: los reportes filtran por la fecha de Honduras, no la de UTC
-- (desde las 6 p. m. ya contaba como el día siguiente: 31 dic → 1 ene).
create or replace function public.list_payment_records_for_export(p_organization_id uuid, p_from date default null::date, p_to date default null::date)
 returns table(public_id text, amount numeric, currency text, bank text, account_last4 text, reference_raw text, transaction_date date, origin_bank text, origin_account_holder text, origin_account_number text, destination_account_holder text, verification_status text, customer_waiting boolean, notes text, not_found_reason text, reversal_reason text, self_confirmed boolean, created_by_email text, created_at timestamp with time zone, verified_at timestamp with time zone)
 language plpgsql security definer set search_path to 'public'
as $function$
declare v_role text;
begin
  select role into v_role from memberships where organization_id = p_organization_id and user_id = auth.uid() and status = 'active';
  if v_role is null or v_role not in ('propietario', 'admin', 'contador', 'supervisor', 'auditor') then raise exception 'No autorizado'; end if;
  return query
  select p.public_id, p.amount, p.currency, p.bank, p.account_last4, p.reference_raw, p.transaction_date, p.origin_bank,
    p.origin_account_holder, p.origin_account_number, p.destination_account_holder, p.verification_status, p.customer_waiting,
    p.notes, p.not_found_reason, p.reversal_reason, p.self_confirmed, u.email::text, p.created_at, p.verified_at
  from payment_records p join memberships m on m.id = p.created_by join auth.users u on u.id = m.user_id
  where p.organization_id = p_organization_id
    and (p_from is null or (p.created_at at time zone 'America/Tegucigalpa')::date >= p_from)
    and (p_to is null or (p.created_at at time zone 'America/Tegucigalpa')::date <= p_to)
  order by p.created_at asc;
end;
$function$;

create or replace function public.list_guest_submissions_for_export(p_organization_id uuid, p_from date default null::date, p_to date default null::date)
 returns table(submitter_name text, submitter_contact text, amount numeric, currency text, reference_raw text, transaction_date date, origin_bank text, origin_account_holder text, origin_account_number text, notes text, status text, is_in_person boolean, hash_seen_elsewhere boolean, similar_hash_elsewhere boolean, forensics_score numeric, forensics_label text, review_notes text, created_at timestamp with time zone)
 language plpgsql security definer set search_path to 'public'
as $function$
declare v_role text;
begin
  select role into v_role from memberships where organization_id = p_organization_id and user_id = auth.uid() and memberships.status = 'active';
  if v_role is null or v_role not in ('propietario', 'admin', 'contador', 'supervisor', 'auditor') then raise exception 'No autorizado'; end if;
  return query
  select g.submitter_name, g.submitter_contact, g.amount, g.currency, g.reference_raw, g.transaction_date, g.origin_bank,
    g.origin_account_holder, g.origin_account_number, g.notes, g.status, g.is_in_person, g.hash_seen_elsewhere,
    g.similar_hash_elsewhere, g.forensics_score, g.forensics_label, g.review_notes, g.created_at
  from guest_submissions g
  where g.status <> 'discarded' and g.organization_id = p_organization_id
    and (p_from is null or (g.created_at at time zone 'America/Tegucigalpa')::date >= p_from)
    and (p_to is null or (g.created_at at time zone 'America/Tegucigalpa')::date <= p_to)
  order by g.created_at asc;
end;
$function$;
