-- Mover un comprobante registrado (payment_records) a otra de mis empresas,
-- como COBRO (sigue siendo un pago recibido) o como PAGO HECHO (va a una
-- carpeta de Mis pagos). La imagen la copia el cliente antes (storage.copy)
-- y pasa la ruta nueva en p_evidence_path.
create or replace function public.move_payment_record(
  p_payment_id uuid,
  p_target_org uuid,
  p_kind text,                       -- 'cobro' | 'pago'
  p_folder_id uuid default null,     -- carpeta existente (pago)
  p_folder_name text default null,   -- o carpeta nueva (pago)
  p_payee_name text default null,
  p_evidence_path text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r payment_records%rowtype;
  v_src_role text;
  v_tgt_member uuid;
  v_folder uuid;
  v_new uuid;
  v_path text;
begin
  select * into r from payment_records where id = p_payment_id;
  if not found then raise exception 'Comprobante no encontrado'; end if;

  select role into v_src_role from memberships
   where user_id = auth.uid() and organization_id = r.organization_id and status = 'active';
  if v_src_role is null or v_src_role not in ('propietario','admin','contador') then
    raise exception 'No puedes mover este comprobante';
  end if;

  select id into v_tgt_member from memberships
   where user_id = auth.uid() and organization_id = p_target_org and status = 'active'
     and role in ('propietario','admin','contador');
  if v_tgt_member is null then raise exception 'No tienes permiso en la empresa destino'; end if;

  if p_kind not in ('cobro','pago') then raise exception 'Tipo inválido'; end if;
  if p_kind = 'cobro' and p_target_org = r.organization_id then
    raise exception 'El comprobante ya está en esa empresa';
  end if;

  -- La imagen debe quedar dentro de la carpeta de la empresa destino.
  v_path := coalesce(p_evidence_path, r.evidence_path);
  if p_evidence_path is not null and split_part(p_evidence_path, '/', 1) <> p_target_org::text then
    raise exception 'Ruta de imagen inválida';
  end if;

  if p_kind = 'pago' then
    if p_folder_id is not null then
      select id into v_folder from outgoing_folders where id = p_folder_id and organization_id = p_target_org;
      if v_folder is null then raise exception 'Carpeta no encontrada'; end if;
    else
      if coalesce(trim(p_folder_name), '') = '' then raise exception 'Falta el nombre de la carpeta'; end if;
      insert into outgoing_folders (organization_id, created_by, name, payee_name, mode, currency)
      values (p_target_org, v_tgt_member, trim(p_folder_name), nullif(trim(p_payee_name), ''), 'libre', coalesce(r.currency, 'HNL'))
      returning id into v_folder;
    end if;
    insert into outgoing_payments (folder_id, organization_id, created_by, amount, currency, paid_on, reference, note, evidence_path, extraction)
    values (v_folder, p_target_org, v_tgt_member, r.amount, coalesce(r.currency, 'HNL'),
            coalesce(r.transaction_date, (r.created_at at time zone 'America/Tegucigalpa')::date),
            r.reference_raw, r.notes, v_path, r.extraction)
    returning id into v_new;
  else
    insert into payment_records (organization_id, created_by, amount, currency, reference_raw, bank, account_last4,
      origin_bank, routing_reason, evidence_path, extraction, corrections, risk_flags, processing_status,
      verification_status, customer_waiting, notes, transaction_date, origin_account_holder,
      origin_account_number, destination_account_holder, verified_by, verified_at, self_confirmed)
    values (p_target_org, v_tgt_member, r.amount, r.currency, r.reference_raw, r.bank, r.account_last4,
      r.origin_bank, r.routing_reason, v_path, r.extraction, r.corrections, r.risk_flags, r.processing_status,
      case when r.verification_status = 'confirmed_manual' then 'confirmed_manual' else 'pending' end,
      false, r.notes, r.transaction_date, r.origin_account_holder,
      r.origin_account_number, r.destination_account_holder,
      case when r.verification_status = 'confirmed_manual' then v_tgt_member end,
      case when r.verification_status = 'confirmed_manual' then r.verified_at end,
      r.self_confirmed)
    returning id into v_new;
  end if;

  -- Quita el original (sus avisos primero). Si tiene historial de auditoría, se anula en vez de borrar.
  if exists (select 1 from audit_events where payment_id = r.id) or exists (select 1 from payment_records where duplicate_of = r.id) then
    update payment_records set verification_status = 'voided',
      notes = trim(both ' ' from coalesce(notes, '') || ' [Movido a otra empresa]')
     where id = r.id;
  else
    delete from notifications where payment_id = r.id;
    delete from payment_records where id = r.id;
  end if;

  return jsonb_build_object('kind', p_kind, 'id', v_new, 'folder_id', v_folder);
end $$;

revoke all on function public.move_payment_record(uuid, uuid, text, uuid, text, text, text) from public, anon;
grant execute on function public.move_payment_record(uuid, uuid, text, uuid, text, text, text) to authenticated;
