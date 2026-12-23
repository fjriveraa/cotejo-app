-- El archivo de un comprobante debe ser de la misma empresa (auditoría fase 1).
-- Los archivos se suben a "<empresa>/<nombre>.<ext>" o "<empresa>/out/<nombre>.<ext>".
-- El servidor rechaza un archivo de otra empresa o una ruta rara (segmentos
-- "..", barras invertidas, %), aunque el navegador lo permita.
-- Solo al crear o al cambiar el archivo: mover un pago de empresa (admin) y los
-- registros que ya existen siguen igual.
create or replace function cotejo_check_evidence_org() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.evidence_path is not null
     and new.evidence_path !~ ('^' || new.organization_id::text || '/(out/)?[A-Za-z0-9_-]+(\.[^/\\%]{1,40})?$') then
    raise exception 'El archivo del comprobante no corresponde a este destinatario. Vuelve a subir la foto.';
  end if;
  return new;
end $$;

drop trigger if exists trg_check_evidence_org on guest_submissions;
create trigger trg_check_evidence_org before insert or update of evidence_path on guest_submissions
  for each row execute function cotejo_check_evidence_org();

drop trigger if exists trg_check_evidence_org on payment_records;
create trigger trg_check_evidence_org before insert or update of evidence_path on payment_records
  for each row execute function cotejo_check_evidence_org();

drop trigger if exists trg_check_evidence_org on outgoing_payments;
create trigger trg_check_evidence_org before insert or update of evidence_path on outgoing_payments
  for each row execute function cotejo_check_evidence_org();
