-- Cualquier señal de comprobante (foto, huella o referencia) deja el pago
-- por confirmar; solo lo que no trae nada (efectivo) se confirma al instante.
do $$
declare
  v_def text := pg_get_functiondef('public.register_manual_group_payment(uuid, uuid, numeric, text, date, text, text, text, text, text, text, text, text, text, text, text)'::regprocedure);
  v_old text := 'v_pending boolean := p_evidence_path is not null;';
  v_new text := 'v_pending boolean := p_evidence_path is not null or nullif(trim(coalesce(p_file_hash, '''')), '''') is not null or nullif(trim(coalesce(p_reference_raw, '''')), '''') is not null;';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'ancla no encontrada una sola vez';
  end if;
  execute replace(v_def, v_old, v_new);
end $$;
