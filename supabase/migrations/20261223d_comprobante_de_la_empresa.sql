-- El archivo de un comprobante debe ser de la misma empresa (auditoría fase 1).
-- Los archivos se suben a "<empresa>/<id>.<ext>". El servidor ahora rechaza
-- un comprobante cuyo archivo es de otra empresa, aunque el navegador lo permita.
-- Solo al crear o al cambiar el archivo: mover un pago de empresa (admin) sigue igual.
create or replace function cotejo_check_evidence_org() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.evidence_path is not null and split_part(new.evidence_path, '/', 1) <> new.organization_id::text then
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
