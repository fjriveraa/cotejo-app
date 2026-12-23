-- Eliminar cuenta (Apple lo exige y la política de privacidad lo promete).
--
-- Antes fallaba: varias tablas no dejaban borrar el usuario (ON DELETE
-- RESTRICT / NO ACTION), así que delete-account deshabilitaba las membresías
-- pero el borrado del usuario terminaba en error.
--
-- Qué se borra (datos personales): el usuario y su correo de acceso, el perfil
-- (nombre y teléfono), la identificación y su foto, las fotos y ubicación de
-- las marcas de asistencia, los avisos al teléfono y las solicitudes.
-- Qué se conserva (registros de la empresa): pagos, comprobantes, horas
-- marcadas y la bitácora, sin datos de la persona: la membresía queda
-- deshabilitada y sin usuario.

-- 1) Las referencias al usuario se vacían en vez de impedir el borrado.
alter table public.memberships alter column user_id drop not null;
alter table public.memberships drop constraint memberships_user_id_fkey,
  add constraint memberships_user_id_fkey foreign key (user_id) references auth.users(id) on delete set null;

alter table public.guest_submissions drop constraint guest_submissions_reviewed_by_fkey,
  add constraint guest_submissions_reviewed_by_fkey foreign key (reviewed_by) references auth.users(id) on delete set null;

alter table public.organization_verifications drop constraint organization_verifications_reviewed_by_fkey,
  add constraint organization_verifications_reviewed_by_fkey foreign key (reviewed_by) references auth.users(id) on delete set null;

alter table public.email_invites alter column invited_by drop not null;
alter table public.email_invites drop constraint email_invites_invited_by_fkey,
  add constraint email_invites_invited_by_fkey foreign key (invited_by) references auth.users(id) on delete set null;

-- 2) La solicitud de borrado también quita los datos personales que no se
--    borran solos y devuelve los archivos que la función debe eliminar.
create or replace function public.request_account_deletion()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_blocking_count int;
  v_blocking_names text;
  v_id_docs text[];
  v_photos text[];
begin
  if v_uid is null then raise exception 'No autorizado'; end if;

  select count(*), string_agg(o.name, ', ')
  into v_blocking_count, v_blocking_names
  from memberships m
  join organizations o on o.id = m.organization_id
  where m.user_id = v_uid and m.status = 'active' and m.role = 'propietario'
    and not exists (
      select 1 from memberships m2
      where m2.organization_id = m.organization_id and m2.user_id <> v_uid
        and m2.role = 'propietario' and m2.status = 'active')
    and exists (
      select 1 from memberships m3
      where m3.organization_id = m.organization_id and m3.user_id <> v_uid
        and m3.status = 'active');

  if v_blocking_count > 0 then
    raise exception 'No puedes eliminar tu cuenta: eres la única persona propietaria en: %, y hay más personas que dependen de ti. Transfiere la propiedad o agrega otro propietario antes de continuar.', v_blocking_names;
  end if;

  -- Cuentas que se quedan sin ninguna persona activa: se ocultan del directorio
  -- (el historial de pagos se conserva).
  update organizations set is_public = false
  where id in (
    select m.organization_id from memberships m
    where m.user_id = v_uid and m.status = 'active'
      and not exists (select 1 from memberships m2
        where m2.organization_id = m.organization_id and m2.user_id <> v_uid and m2.status = 'active'));

  -- Identificación (número y foto).
  select array_agg(id_doc_path) filter (where id_doc_path is not null) into v_id_docs
  from user_identifications where user_id = v_uid;
  delete from user_identifications where user_id = v_uid;

  -- Fotos y ubicación de las marcas de asistencia; la hora marcada se conserva.
  select array_agg(p.photo_path) filter (where p.photo_path is not null) into v_photos
  from attendance_punches p join memberships m on m.id = p.membership_id
  where m.user_id = v_uid;
  update attendance_punches p set photo_path = null, geo = null
  from memberships m
  where m.id = p.membership_id and m.user_id = v_uid and (p.photo_path is not null or p.geo is not null);

  update memberships set status = 'disabled', disabled_at = coalesce(disabled_at, now())
  where user_id = v_uid and status <> 'disabled';

  return jsonb_build_object('status', 'memberships_disabled', 'user_id', v_uid,
    'id_docs', coalesce(to_jsonb(v_id_docs), '[]'::jsonb),
    'attendance_photos', coalesce(to_jsonb(v_photos), '[]'::jsonb));
end;
$function$;

revoke all on function public.request_account_deletion() from public, anon;
grant execute on function public.request_account_deletion() to authenticated;
