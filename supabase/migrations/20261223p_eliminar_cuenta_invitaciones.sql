-- Al eliminar la cuenta también se borran las invitaciones por correo dirigidas
-- a esa persona (pendientes o ya aceptadas): guardan su correo. Las que ella
-- envió a otras personas se conservan, sin su usuario (invited_by queda vacío).
do $$
declare
  v_def text := pg_get_functiondef('public.request_account_deletion()'::regprocedure);
  v_anchor text := '  update memberships set status = ''disabled'', disabled_at = coalesce(disabled_at, now())';
begin
  if (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 then
    raise exception 'ancla no encontrada una sola vez';
  end if;
  v_def := replace(v_def, v_anchor,
    '  -- Invitaciones por correo dirigidas a esta persona.' || chr(10) ||
    '  delete from email_invites where lower(email) = (select lower(email) from auth.users where id = v_uid);' || chr(10) || chr(10) ||
    v_anchor);
  execute v_def;
end $$;
