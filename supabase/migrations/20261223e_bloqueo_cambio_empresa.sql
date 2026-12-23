-- PENDIENTE: no aplicado aún, falta el sí de Fernando.
-- Un usuario no puede cambiar la empresa de un pago directamente (la app nunca
-- lo hace). Así nadie que esté en dos empresas puede llevar un pago, con su
-- archivo, a la otra. Las funciones internas y la administración (que corren
-- como el dueño de la base o service_role) sí pueden moverlo.
create or replace function cotejo_lock_row_org() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.organization_id is distinct from old.organization_id and current_user in ('authenticated', 'anon') then
    raise exception 'No se puede cambiar la empresa de este registro.';
  end if;
  return new;
end $$;

drop trigger if exists trg_lock_row_org on guest_submissions;
create trigger trg_lock_row_org before update of organization_id on guest_submissions
  for each row execute function cotejo_lock_row_org();
drop trigger if exists trg_lock_row_org on payment_records;
create trigger trg_lock_row_org before update of organization_id on payment_records
  for each row execute function cotejo_lock_row_org();
drop trigger if exists trg_lock_row_org on outgoing_payments;
create trigger trg_lock_row_org before update of organization_id on outgoing_payments
  for each row execute function cotejo_lock_row_org();
drop trigger if exists trg_lock_row_org on outgoing_folders;
create trigger trg_lock_row_org before update of organization_id on outgoing_folders
  for each row execute function cotejo_lock_row_org();
