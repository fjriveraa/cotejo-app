-- 20-dic-2026 · Cobros en cuotas, correo de cada persona y recordatorios.
--
-- * payment_groups.period_type admite 'installments' (en cuotas): N pagos del
--   monto por persona. Lo pagado se suma sin periodo (group_period null), igual
--   que un cobro único, y "Pago X de N" = total / monto de cada cuota.
-- * first_due_date: vence la cuota 1 (las demás, cada mes) o el cobro único.
--   due_day: día del mes en que vence un cobro mensual.
-- * payment_group_members: correo, baja de recordatorios y token de baja.
-- * Recordatorios por correo: ajustes por grupo, registro de envíos y una
--   tarea diaria (9:00 a. m. Honduras) que llama a la función
--   send-group-reminders.

-- ---------- Columnas ----------
alter table public.payment_groups drop constraint if exists payment_groups_period_type_check;
alter table public.payment_groups add constraint payment_groups_period_type_check
  check (period_type in ('monthly', 'once', 'installments'));
alter table public.payment_groups
  add column if not exists installments integer check (installments between 2 and 60),
  add column if not exists first_due_date date,
  add column if not exists due_day integer check (due_day between 1 and 31);

alter table public.payment_group_members
  add column if not exists email text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  add column if not exists reminders_opt_out boolean not null default false,
  add column if not exists unsub_token uuid not null default gen_random_uuid();

create table if not exists public.payment_group_reminders (
  group_id uuid primary key references public.payment_groups(id) on delete cascade,
  enabled boolean not null default false,
  timing text not null default 'before3' check (timing in ('before3', 'due', 'after2', 'weekly')),
  updated_at timestamptz not null default now()
);
alter table public.payment_group_reminders enable row level security;

create table if not exists public.payment_group_reminder_log (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.payment_group_members(id) on delete cascade,
  group_id uuid not null references public.payment_groups(id) on delete cascade,
  due_key text not null,
  sent_on date not null,
  channel text not null default 'email',
  created_at timestamptz not null default now(),
  unique (member_id, due_key, sent_on)
);
create index if not exists payment_group_reminder_log_member_idx on public.payment_group_reminder_log (member_id, sent_on desc);
create index if not exists payment_group_reminder_log_group_idx on public.payment_group_reminder_log (group_id);
alter table public.payment_group_reminder_log enable row level security;
-- Sin políticas: solo las funciones de abajo (security definer) las leen y escriben.

-- ---------- Permisos ----------
create or replace function public.cotejo_can_manage_group(p_group_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from payment_groups g join memberships m on m.organization_id = g.organization_id
    where g.id = p_group_id and m.user_id = auth.uid() and m.status = 'active'
      and m.role in ('propietario', 'admin', 'contador', 'supervisor')
  )
$$;
revoke all on function public.cotejo_can_manage_group(uuid) from public, anon;
grant execute on function public.cotejo_can_manage_group(uuid) to authenticated;

-- ---------- Crear grupo: admite 'installments' (misma firma y valores por defecto) ----------
create or replace function public.create_payment_group(p_organization_id uuid, p_name text, p_period_type text default 'monthly'::text, p_default_expected_amount numeric default null::numeric)
returns table(group_id uuid, link_code text)
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_role text;
  v_id uuid;
  v_code text;
  v_attempts int := 0;
begin
  select role into v_role
  from memberships
  where organization_id = p_organization_id and user_id = auth.uid() and memberships.status = 'active';

  if v_role is null or v_role not in ('propietario', 'admin', 'contador', 'supervisor') then
    raise exception 'No autorizado';
  end if;

  if coalesce(trim(p_name), '') = '' then
    raise exception 'El grupo necesita un nombre';
  end if;

  if p_period_type not in ('monthly', 'once', 'installments') then
    raise exception 'Tipo de periodo no válido';
  end if;

  loop
    v_attempts := v_attempts + 1;
    v_code := generate_short_link_code();
    begin
      insert into payment_groups (organization_id, name, link_code, period_type, default_expected_amount, created_by)
      values (p_organization_id, trim(p_name), v_code, p_period_type, p_default_expected_amount,
        (select id from memberships where organization_id = p_organization_id and user_id = auth.uid() and memberships.status = 'active' limit 1))
      returning id into v_id;
      exit;
    exception when unique_violation then
      if v_attempts >= 5 then
        raise exception 'No se pudo generar un enlace único, intenta de nuevo';
      end if;
    end;
  end loop;

  return query select v_id, v_code;
end;
$function$;

-- ---------- Cuotas, fechas y recordatorios del grupo ----------
create or replace function public.get_group_billing(p_group_id uuid)
returns table(installments integer, first_due_date date, due_day integer, reminders_enabled boolean, reminders_timing text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (
    select 1 from payment_groups g join memberships m on m.organization_id = g.organization_id
    where g.id = p_group_id and m.user_id = auth.uid() and m.status = 'active'
      and m.role in ('propietario', 'admin', 'contador', 'supervisor', 'auditor')
  ) then raise exception 'No autorizado'; end if;
  return query
    select g.installments, g.first_due_date, g.due_day, coalesce(r.enabled, false), coalesce(r.timing, 'before3')
    from payment_groups g left join payment_group_reminders r on r.group_id = g.id
    where g.id = p_group_id;
end; $$;

create or replace function public.set_group_billing(p_group_id uuid, p_installments integer default null, p_first_due_date date default null, p_due_day integer default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_type text;
begin
  if not cotejo_can_manage_group(p_group_id) then raise exception 'No autorizado'; end if;
  select period_type into v_type from payment_groups where id = p_group_id;
  if v_type = 'installments' and (p_installments is null or p_installments not between 2 and 60) then
    raise exception 'El número de cuotas va de 2 a 60';
  end if;
  if p_due_day is not null and p_due_day not between 1 and 31 then raise exception 'Día no válido'; end if;
  update payment_groups set
    installments = case when v_type = 'installments' then p_installments else null end,
    first_due_date = case when v_type in ('installments', 'once') then p_first_due_date else null end,
    due_day = case when v_type = 'monthly' then p_due_day else null end
  where id = p_group_id;
end; $$;

create or replace function public.set_group_reminders(p_group_id uuid, p_enabled boolean, p_timing text default 'before3')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not cotejo_can_manage_group(p_group_id) then raise exception 'No autorizado'; end if;
  if coalesce(p_timing, 'before3') not in ('before3', 'due', 'after2', 'weekly') then raise exception 'Opción no válida'; end if;
  insert into payment_group_reminders (group_id, enabled, timing, updated_at)
  values (p_group_id, coalesce(p_enabled, false), coalesce(p_timing, 'before3'), now())
  on conflict (group_id) do update set enabled = excluded.enabled, timing = excluded.timing, updated_at = now();
end; $$;

-- ---------- Personas: correo y edición ----------
create or replace function public.list_group_member_contacts(p_group_id uuid)
returns table(member_id uuid, email text, reminders_opt_out boolean, last_reminder date)
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (
    select 1 from payment_groups g join memberships m on m.organization_id = g.organization_id
    where g.id = p_group_id and m.user_id = auth.uid() and m.status = 'active'
      and m.role in ('propietario', 'admin', 'contador', 'supervisor', 'auditor')
  ) then raise exception 'No autorizado'; end if;
  return query
    select pm.id, pm.email, pm.reminders_opt_out,
      (select max(l.sent_on) from payment_group_reminder_log l where l.member_id = pm.id)
    from payment_group_members pm where pm.group_id = p_group_id;
end; $$;

create or replace function public.update_payment_group_member(
  p_member_id uuid, p_display_name text, p_identifier text default null, p_contact text default null,
  p_email text default null, p_expected_amount numeric default null, p_reminders_opt_out boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare v_group uuid; v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
begin
  select group_id into v_group from payment_group_members where id = p_member_id;
  if v_group is null then raise exception 'Persona no encontrada'; end if;
  if not cotejo_can_manage_group(v_group) then raise exception 'No autorizado'; end if;
  if coalesce(trim(p_display_name), '') = '' then raise exception 'Escribe el nombre'; end if;
  if v_email is not null and v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Ese correo no parece válido'; end if;
  if p_expected_amount is not null and p_expected_amount < 0 then raise exception 'Monto no válido'; end if;
  update payment_group_members set
    display_name = left(trim(p_display_name), 120),
    identifier = nullif(left(trim(coalesce(p_identifier, '')), 60), ''),
    contact = nullif(left(trim(coalesce(p_contact, '')), 40), ''),
    email = v_email,
    expected_amount = p_expected_amount,
    reminders_opt_out = coalesce(p_reminders_opt_out, false)
  where id = p_member_id;
end; $$;

-- ---------- Enlace público de la persona ----------
-- Lo que ve quien paga desde su enlace: en qué cuota va y si ya dejó su correo.
create or replace function public.member_link_status(p_link_code text, p_member_code text)
returns table(installments integer, installment_amount numeric, paid_count integer, next_due date, has_email boolean)
language plpgsql stable security definer set search_path = public as $$
declare v_g record; v_m record; v_total numeric; v_paid int;
begin
  select g.id, g.period_type, g.installments, g.first_due_date, g.default_expected_amount into v_g
  from payment_groups g where g.link_code = p_link_code and g.active;
  if v_g.id is null or p_member_code is null then return; end if;
  select pm.id, pm.expected_amount, pm.email into v_m
  from payment_group_members pm where pm.member_code = p_member_code and pm.group_id = v_g.id and pm.active;
  if v_m.id is null then return; end if;

  if v_g.period_type = 'installments' and v_g.installments is not null and coalesce(v_m.expected_amount, v_g.default_expected_amount) > 0 then
    select coalesce(sum(gs.amount), 0) into v_total from guest_submissions gs
    where gs.group_member_id = v_m.id and gs.group_period is null and gs.status in ('confirmed', 'pending');
    v_paid := least(v_g.installments, floor(v_total / coalesce(v_m.expected_amount, v_g.default_expected_amount) + 0.000001)::int);
    return query select v_g.installments, coalesce(v_m.expected_amount, v_g.default_expected_amount), v_paid,
      case when v_g.first_due_date is null or v_paid >= v_g.installments then null
           else (v_g.first_due_date + make_interval(months => v_paid))::date end,
      v_m.email is not null;
  else
    return query select null::int, null::numeric, null::int, null::date, v_m.email is not null;
  end if;
end; $$;

-- Quien paga deja su correo para avisos. Solo si la persona aún no tiene uno:
-- así nadie con el enlace puede cambiar un correo ya guardado.
create or replace function public.set_member_email_from_link(p_link_code text, p_member_code text, p_email text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_email text := nullif(lower(trim(coalesce(p_email, ''))), ''); v_id uuid;
begin
  if v_email is null or v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 160 then
    raise exception 'Ese correo no parece válido';
  end if;
  update payment_group_members pm set email = v_email
  from payment_groups g
  where g.link_code = p_link_code and g.active and pm.group_id = g.id
    and pm.member_code = p_member_code and pm.active and pm.email is null
  returning pm.id into v_id;
  return v_id is not null;
end; $$;

-- ---------- A quién toca recordarle hoy ----------
create or replace function public.group_reminders_due(p_today date default (now() at time zone 'America/Tegucigalpa')::date)
returns table(
  member_id uuid, group_id uuid, email text, display_name text, group_name text, org_name text,
  kind text, amount numeric, installment_no integer, installments integer, due_date date, due_key text,
  link_code text, member_code text, unsub_token uuid, sends_before integer)
language sql stable security definer set search_path = public as $$
  with base as (
    select pm.id as member_id, g.id as group_id, pm.email, pm.display_name, g.name as group_name, o.name as org_name,
      g.period_type, g.installments, g.first_due_date, g.due_day, r.timing, g.link_code, pm.member_code, pm.unsub_token,
      coalesce(pm.expected_amount, g.default_expected_amount) as exp, pm.created_at
    from payment_group_reminders r
    join payment_groups g on g.id = r.group_id and g.active
    join organizations o on o.id = g.organization_id and o.status = 'active'
    join payment_group_members pm on pm.group_id = g.id and pm.active and pm.email is not null and not pm.reminders_opt_out
    where r.enabled
  ),
  calc as (
    -- Mensual: la cuota del mes en curso.
    select b.*, 'monthly'::text as kind, to_char(p_today, 'YYYY-MM') as due_key, null::int as installment_no,
      make_date(extract(year from p_today)::int, extract(month from p_today)::int,
        least(b.due_day, extract(day from (date_trunc('month', p_today) + interval '1 month - 1 day'))::int)) as due_date,
      b.exp as amount,
      (select coalesce(sum(gs.amount), 0) from guest_submissions gs
        where gs.group_member_id = b.member_id and gs.group_period = to_char(p_today, 'YYYY-MM')
          and gs.status in ('confirmed', 'pending'))::numeric as paid
    from base b where b.period_type = 'monthly' and b.due_day is not null
    union all
    -- En cuotas: la siguiente cuota que falta.
    select b.*, 'installments', 'C' || (t.done + 1), t.done + 1,
      (b.first_due_date + make_interval(months => t.done))::date, b.exp, 0::numeric
    from base b
    cross join lateral (
      select floor(coalesce(sum(gs.amount), 0) / b.exp + 0.000001)::int as done from guest_submissions gs
      where gs.group_member_id = b.member_id and gs.group_period is null and gs.status in ('confirmed', 'pending')
    ) t
    where b.period_type = 'installments' and b.first_due_date is not null and b.exp > 0 and b.installments is not null
      and t.done < b.installments
    union all
    -- Cobro único con fecha límite.
    select b.*, 'once', 'U', null, b.first_due_date, b.exp,
      (select coalesce(sum(gs.amount), 0) from guest_submissions gs
        where gs.group_member_id = b.member_id and gs.group_period is null and gs.status in ('confirmed', 'pending'))::numeric
    from base b where b.period_type = 'once' and b.first_due_date is not null
  )
  select c.member_id, c.group_id, c.email, c.display_name, c.group_name, c.org_name, c.kind, c.amount,
    c.installment_no, c.installments, c.due_date, c.due_key, c.link_code, c.member_code, c.unsub_token,
    (select count(*)::int from payment_group_reminder_log l where l.member_id = c.member_id and l.due_key = c.due_key)
  from calc c
  where (c.kind = 'installments' or (c.amount is null and c.paid = 0) or (c.amount is not null and c.paid < c.amount))
    and c.created_at::date <= c.due_date
    and case c.timing
          when 'before3' then p_today = c.due_date - 3
          when 'due' then p_today = c.due_date
          when 'after2' then p_today = c.due_date + 2
          when 'weekly' then p_today >= c.due_date - 3 and p_today <= c.due_date + 60 and (p_today - (c.due_date - 3)) % 7 = 0
          else false
        end
    -- Nunca más de uno cada 3 días por persona.
    and not exists (select 1 from payment_group_reminder_log l where l.member_id = c.member_id and l.sent_on > p_today - 3)
  limit 500
$$;
revoke all on function public.group_reminders_due(date) from public, anon, authenticated;

create or replace function public.log_group_reminder(p_member_id uuid, p_group_id uuid, p_due_key text, p_sent_on date)
returns void language sql security definer set search_path = public as $$
  insert into payment_group_reminder_log (member_id, group_id, due_key, sent_on) values (p_member_id, p_group_id, p_due_key, p_sent_on)
  on conflict do nothing
$$;
revoke all on function public.log_group_reminder(uuid, uuid, text, date) from public, anon, authenticated;

create or replace function public.unsubscribe_group_reminders(p_token uuid)
returns text language sql security definer set search_path = public as $$
  update payment_group_members set reminders_opt_out = true where unsub_token = p_token returning display_name
$$;
revoke all on function public.unsubscribe_group_reminders(uuid) from public, anon, authenticated;

-- ---------- Tarea diaria ----------
create or replace function public.request_group_reminders()
returns void language plpgsql security definer set search_path = public as $$
declare v_secret text := public.internal_webhook_secret();
begin
  if v_secret is null then return; end if;
  perform net.http_post(
    url := 'https://leprvnyswebmuohvvabd.supabase.co/functions/v1/send-group-reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
exception when others then null;
end; $$;
revoke all on function public.request_group_reminders() from public, anon, authenticated;

select cron.unschedule('group-reminders') where exists (select 1 from cron.job where jobname = 'group-reminders');
select cron.schedule('group-reminders', '0 15 * * *', 'select public.request_group_reminders()');

-- ---------- Accesos ----------
revoke all on function public.get_group_billing(uuid) from public, anon;
revoke all on function public.set_group_billing(uuid, integer, date, integer) from public, anon;
revoke all on function public.set_group_reminders(uuid, boolean, text) from public, anon;
revoke all on function public.list_group_member_contacts(uuid) from public, anon;
revoke all on function public.update_payment_group_member(uuid, text, text, text, text, numeric, boolean) from public, anon;
grant execute on function public.get_group_billing(uuid) to authenticated;
grant execute on function public.set_group_billing(uuid, integer, date, integer) to authenticated;
grant execute on function public.set_group_reminders(uuid, boolean, text) to authenticated;
grant execute on function public.list_group_member_contacts(uuid) to authenticated;
grant execute on function public.update_payment_group_member(uuid, text, text, text, text, numeric, boolean) to authenticated;
grant execute on function public.member_link_status(text, text) to anon, authenticated;
grant execute on function public.set_member_email_from_link(text, text, text) to anon, authenticated;

-- La función send-group-reminders usa el rol de servicio.
grant execute on function public.group_reminders_due(date) to service_role;
grant execute on function public.log_group_reminder(uuid, uuid, text, date) to service_role;
grant execute on function public.unsubscribe_group_reminders(uuid) to service_role;
