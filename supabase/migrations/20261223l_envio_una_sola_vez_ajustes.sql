-- Ajustes a 20261223k (revisión de seguridad):
-- 1) Un comprobante descartado ya no ocupa su archivo: al unir un pago enlazado
--    (link_pull_submission) la copia descartada cede la foto al pago que queda.
drop index if exists public.guest_submissions_evidence_once;
create unique index guest_submissions_evidence_once
  on public.guest_submissions (evidence_path) where evidence_path is not null and status <> 'discarded';

-- 2) El número de seguimiento solo se devuelve a quien manda el mismo archivo
--    (misma ruta y misma huella del archivo), no a quien solo conoce la ruta.
do $mig$
declare d text;
  old_q text := $a$    where gs.organization_id = p_organization_id and gs.evidence_path = p_evidence_path limit 1;$a$;
  new_q text := $b$    where gs.organization_id = p_organization_id and gs.evidence_path = p_evidence_path
      and gs.status <> 'discarded' and gs.file_hash is not distinct from p_file_hash limit 1;$b$;
begin
  d := pg_get_functiondef('public.submit_guest_payment'::regproc);
  if (length(d) - length(replace(d, old_q, ''))) / length(old_q) <> 1 then raise exception 'submit_guest_payment cambió: revisar'; end if;
  execute replace(d, old_q, new_q);
end $mig$;

do $mig$
declare d text;
  old_q text := $a$    where gs.organization_id = v_org_id and gs.evidence_path = p_evidence_path limit 1;$a$;
  new_q text := $b$    where gs.organization_id = v_org_id and gs.evidence_path = p_evidence_path and gs.status <> 'discarded' limit 1;$b$;
begin
  d := pg_get_functiondef('public.register_manual_group_payment'::regproc);
  if (length(d) - length(replace(d, old_q, ''))) / length(old_q) <> 1 then raise exception 'register_manual_group_payment cambió: revisar'; end if;
  execute replace(d, old_q, new_q);
end $mig$;
