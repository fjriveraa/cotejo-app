-- Revisión de seguridad a 20261223l: si el comprobante guardado no tiene huella
-- del archivo, "is not distinct from" dejaba pasar a quien enviara sin huella.
-- Ahora el número de seguimiento solo se devuelve con una huella que coincide.
do $mig$
declare d text;
  old_q text := $a$and gs.file_hash is not distinct from p_file_hash limit 1;$a$;
  new_q text := $b$and p_file_hash is not null and gs.file_hash = p_file_hash limit 1;$b$;
begin
  d := pg_get_functiondef('public.submit_guest_payment'::regproc);
  if (length(d) - length(replace(d, old_q, ''))) / length(old_q) <> 1 then raise exception 'submit_guest_payment cambió: revisar'; end if;
  execute replace(d, old_q, new_q);
end $mig$;
