-- Un comprobante con foto guardado en un grupo (desde Registrar o desde el
-- grupo) queda POR REVISAR, igual que los que llegan por el enlace: se coteja
-- en el banco antes de darlo por pagado. Solo lo registrado a mano sin
-- comprobante (efectivo) se confirma al instante.
-- Además se guardan los datos del comprobante (referencia, banco y titular de
-- origen, huella del archivo y la cuenta donde cayó), para ordenarlo por banco
-- y detectar repetidos.
drop function if exists public.register_manual_group_payment(uuid, uuid, numeric, text, date, text, text, text, text);

create function public.register_manual_group_payment(
  p_group_id uuid, p_member_id uuid, p_amount numeric, p_period text default null,
  p_transaction_date date default null, p_notes text default null,
  p_evidence_path text default null, p_currency text default 'HNL', p_payer_name text default null,
  p_reference_raw text default null, p_origin_bank text default null, p_origin_account_holder text default null,
  p_origin_account_number text default null, p_file_hash text default null,
  p_detected_bank text default null, p_detected_account_last4 text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_org_id uuid; v_period_type text; v_period text; v_role text; v_membership_id uuid; v_member_group_id uuid; v_id uuid;
  v_member_id uuid := p_member_id; v_name text := left(nullif(regexp_replace(trim(coalesce(p_payer_name, '')), '\s+', ' ', 'g'), ''), 120);
  -- Cualquier señal de comprobante (foto, huella o referencia) lo deja por revisar.
  v_pending boolean := p_evidence_path is not null or nullif(trim(coalesce(p_file_hash, '')), '') is not null or nullif(trim(coalesce(p_reference_raw, '')), '') is not null;
  v_hash text := case when p_file_hash ~ '^[0-9a-f]{64}$' then p_file_hash end;
begin
  select g.organization_id, g.period_type into v_org_id, v_period_type from payment_groups g where g.id = p_group_id;
  if v_org_id is null then raise exception 'Grupo no encontrado'; end if;

  select m.role, m.id into v_role, v_membership_id from memberships m
  where m.organization_id = v_org_id and m.user_id = auth.uid() and m.status = 'active';
  if v_role is null or v_role not in ('propietario', 'admin', 'contador', 'supervisor') then
    raise exception 'No autorizado';
  end if;

  if p_amount is null or p_amount <= 0 then raise exception 'Ingresa un monto válido'; end if;
  if coalesce(p_currency, 'HNL') not in ('HNL', 'USD') then raise exception 'Moneda no válida'; end if;
  if p_evidence_path is not null and split_part(p_evidence_path, '/', 1) <> v_org_id::text then
    raise exception 'El comprobante no pertenece a esta empresa';
  end if;

  if v_member_id is not null then
    select pm.group_id into v_member_group_id from payment_group_members pm where pm.id = v_member_id;
    if v_member_group_id is null or v_member_group_id <> p_group_id then
      raise exception 'Esa persona no pertenece a este grupo';
    end if;
  elsif v_name is null then
    raise exception 'Escribe el nombre de quien pagó.';
  end if;

  if p_evidence_path is not null then
    perform pg_advisory_xact_lock(hashtext('cotejo_submit:' || p_evidence_path));
    select gs.id into v_id from guest_submissions gs
    where gs.organization_id = v_org_id and gs.evidence_path = p_evidence_path and gs.status <> 'discarded' limit 1;
    if v_id is not null then return jsonb_build_object('submission_id', v_id, 'already_received', true); end if;
  end if;

  if v_member_id is null then
    perform pg_advisory_xact_lock(hashtext('cotejo_member:' || p_group_id::text || ':' || lower(v_name)));
    select pm.id into v_member_id from payment_group_members pm
    where pm.group_id = p_group_id and pm.active
      and lower(regexp_replace(trim(pm.display_name), '\s+', ' ', 'g')) = lower(v_name)
    order by pm.created_at limit 1;
    if v_member_id is null then
      insert into payment_group_members (group_id, display_name, source)
      values (p_group_id, v_name, 'manual') returning id into v_member_id;
    end if;
  end if;

  v_period := case when v_period_type <> 'monthly' then null
                   when p_period is not null and cotejo_valid_period(p_period) then p_period
                   else cotejo_period_now() end;

  insert into guest_submissions (
    organization_id, group_id, group_member_id, group_period, entry_method, registered_by, submitter_name,
    amount, currency, transaction_date, notes, evidence_path, status, reviewed_at, reviewed_by,
    reference_raw, origin_bank, origin_account_holder, origin_account_number, file_hash,
    hash_seen_elsewhere, detected_bank, detected_account_last4
  ) values (
    v_org_id, p_group_id, v_member_id, v_period, 'manual', v_membership_id,
    (select display_name from payment_group_members where id = v_member_id),
    p_amount, coalesce(p_currency, 'HNL'), p_transaction_date, nullif(trim(p_notes), ''), p_evidence_path,
    case when v_pending then 'pending' else 'confirmed' end,
    case when v_pending then null else now() end,
    case when v_pending then null else auth.uid() end,
    left(nullif(trim(p_reference_raw), ''), 120), left(nullif(trim(p_origin_bank), ''), 120),
    left(nullif(trim(p_origin_account_holder), ''), 160), left(nullif(trim(p_origin_account_number), ''), 40), v_hash,
    v_hash is not null and exists (
      select 1 from guest_submissions g2 where g2.file_hash = v_hash and g2.status <> 'discarded'
      union all
      select 1 from payment_records pr where pr.file_hash = v_hash),
    left(nullif(trim(p_detected_bank), ''), 120), left(nullif(trim(p_detected_account_last4), ''), 4)
  ) returning id into v_id;

  return jsonb_build_object('submission_id', v_id, 'member_id', v_member_id, 'pending', v_pending);
end;
$function$;

revoke all on function public.register_manual_group_payment(uuid, uuid, numeric, text, date, text, text, text, text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.register_manual_group_payment(uuid, uuid, numeric, text, date, text, text, text, text, text, text, text, text, text, text, text) to authenticated;
