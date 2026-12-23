-- Envíos repetidos: si la conexión está lenta y alguien toca "Enviar" varias
-- veces, o reintenta después de un error, queda UN solo comprobante.
-- La foto subida tiene un nombre único: el mismo archivo no puede registrarse
-- dos veces en la misma tabla.

-- 1) Respaldo en la base: el mismo archivo no se guarda dos veces.
create unique index if not exists guest_submissions_evidence_once
  on public.guest_submissions (evidence_path) where evidence_path is not null;
create unique index if not exists payment_records_evidence_once
  on public.payment_records (evidence_path) where evidence_path is not null;
create unique index if not exists outgoing_payments_evidence_once
  on public.outgoing_payments (evidence_path) where evidence_path is not null;

-- 2) Enlace de cobro: el segundo envío del mismo archivo devuelve el primero
--    (mismo número de seguimiento) en vez de un error.
do $mig$
declare d text;
  anchor text := $a$  if p_amount is null or p_amount <= 0 then raise exception 'Ingresa un monto válido'; end if;$a$;
  extra text := $x$
  if p_evidence_path is not null then
    perform pg_advisory_xact_lock(hashtext('cotejo_submit:' || p_evidence_path));
    select gs.id, gs.tracking_token into v_id, v_token from guest_submissions gs
    where gs.organization_id = p_organization_id and gs.evidence_path = p_evidence_path limit 1;
    if v_id is not null then
      return jsonb_build_object('duplicate', false, 'submission_id', v_id, 'tracking_token', v_token, 'already_received', true);
    end if;
  end if;$x$;
begin
  d := pg_get_functiondef('public.submit_guest_payment'::regproc);
  if (length(d) - length(replace(d, anchor, ''))) / length(anchor) <> 1 then raise exception 'submit_guest_payment cambió: revisar'; end if;
  execute replace(d, anchor, anchor || extra);
end $mig$;

-- 3) Registro manual en un grupo: lo mismo.
do $mig$
declare d text;
  anchor text := $a$  if coalesce(p_currency, 'HNL') not in ('HNL', 'USD') then raise exception 'Moneda no válida'; end if;$a$;
  extra text := $x$
  if p_evidence_path is not null then
    perform pg_advisory_xact_lock(hashtext('cotejo_submit:' || p_evidence_path));
    select gs.id into v_id from guest_submissions gs
    where gs.organization_id = v_org_id and gs.evidence_path = p_evidence_path limit 1;
    if v_id is not null then return jsonb_build_object('submission_id', v_id, 'already_received', true); end if;
  end if;$x$;
begin
  d := pg_get_functiondef('public.register_manual_group_payment'::regproc);
  if (length(d) - length(replace(d, anchor, ''))) / length(anchor) <> 1 then raise exception 'register_manual_group_payment cambió: revisar'; end if;
  execute replace(d, anchor, anchor || extra);
end $mig$;
