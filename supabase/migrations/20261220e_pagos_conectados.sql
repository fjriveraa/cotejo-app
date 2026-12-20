-- Pagos conectados (20-dic-2026)
-- Una carpeta de "Mis pagos" (quien paga) se conecta con una persona de un
-- cobro (quien recibe). Desde ahí cada pago es UN registro con dos vistas:
-- lo que sube quien paga llega a Revisar de quien cobra, y lo que registra
-- quien cobra aparece en la carpeta de quien paga. Si ambos suben el mismo
-- pago (mismo monto y misma fecha o referencia), se unen en vez de duplicarse.

-- ---------- Tabla de conexiones ----------
create table if not exists public.payment_links (
  id uuid primary key default gen_random_uuid(),
  folder_id uuid not null references public.outgoing_folders(id) on delete cascade,
  payer_org_id uuid not null references public.organizations(id) on delete cascade,
  group_id uuid not null references public.payment_groups(id) on delete cascade,
  member_id uuid not null references public.payment_group_members(id) on delete cascade,
  payee_org_id uuid not null references public.organizations(id) on delete cascade,
  connected_by uuid references auth.users(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  disconnected_at timestamptz,
  check (payer_org_id <> payee_org_id)
);
create unique index if not exists payment_links_folder_active on public.payment_links (folder_id) where active;
create unique index if not exists payment_links_member_active on public.payment_links (member_id) where active;
create index if not exists payment_links_group_idx on public.payment_links (group_id) where active;
alter table public.payment_links enable row level security;
-- Sin políticas: se lee y escribe solo por las funciones de abajo.

-- ---------- Columnas de enlace entre los dos registros ----------
alter table public.outgoing_payments
  add column if not exists guest_submission_id uuid references public.guest_submissions(id) on delete set null,
  add column if not exists origin text not null default 'own',
  add column if not exists link_status text;
alter table public.outgoing_payments drop constraint if exists outgoing_payments_origin_check;
alter table public.outgoing_payments add constraint outgoing_payments_origin_check check (origin in ('own', 'payee', 'both'));
alter table public.outgoing_payments drop constraint if exists outgoing_payments_link_status_check;
alter table public.outgoing_payments add constraint outgoing_payments_link_status_check
  check (link_status is null or link_status in ('pending', 'confirmed', 'not_confirmed', 'discarded'));
create index if not exists outgoing_payments_guest_idx on public.outgoing_payments (guest_submission_id) where guest_submission_id is not null;

alter table public.guest_submissions
  add column if not exists outgoing_payment_id uuid references public.outgoing_payments(id) on delete set null,
  add column if not exists link_origin text;
alter table public.guest_submissions drop constraint if exists guest_submissions_link_origin_check;
alter table public.guest_submissions add constraint guest_submissions_link_origin_check
  check (link_origin is null or link_origin in ('payer', 'payee', 'both'));
create index if not exists guest_submissions_outgoing_idx on public.guest_submissions (outgoing_payment_id) where outgoing_payment_id is not null;

-- ---------- Banderas de la sincronización (solo duran la transacción) ----------
create or replace function public.link_sync_active() returns boolean
language sql stable set search_path = public as $$
  select coalesce(current_setting('cotejo.link_sync', true), '') = '1'
$$;
create or replace function public.link_backfill_active() returns boolean
language sql stable set search_path = public as $$
  select coalesce(current_setting('cotejo.link_backfill', true), '') = '1'
$$;

-- Al conectar se copian los pagos anteriores: no se manda un aviso por cada uno.
drop trigger if exists trg_fanout_guest_submission_notification on public.guest_submissions;
create trigger trg_fanout_guest_submission_notification after insert on public.guest_submissions
  for each row when (not public.link_backfill_active())
  execute function public.fanout_guest_submission_notification();

-- Nadie puede escribir a mano los campos de enlace: solo la sincronización.
create or replace function public.protect_link_columns_out() returns trigger
language plpgsql set search_path = public as $$
begin
  if public.link_sync_active() then return new; end if;
  if tg_op = 'INSERT' then
    new.guest_submission_id := null; new.origin := 'own'; new.link_status := null;
  else
    if new.guest_submission_id is not null then new.guest_submission_id := old.guest_submission_id; end if;
    new.origin := old.origin; new.link_status := old.link_status;
  end if;
  return new;
end $$;
drop trigger if exists protect_link_columns_out on public.outgoing_payments;
create trigger protect_link_columns_out before insert or update on public.outgoing_payments
  for each row execute function public.protect_link_columns_out();

create or replace function public.protect_link_columns_guest() returns trigger
language plpgsql set search_path = public as $$
begin
  if public.link_sync_active() then return new; end if;
  if tg_op = 'INSERT' then
    new.outgoing_payment_id := null; new.link_origin := null;
  else
    if new.outgoing_payment_id is not null then new.outgoing_payment_id := old.outgoing_payment_id; end if;
    new.link_origin := old.link_origin;
  end if;
  return new;
end $$;
drop trigger if exists protect_link_columns_guest on public.guest_submissions;
create trigger protect_link_columns_guest before insert or update on public.guest_submissions
  for each row execute function public.protect_link_columns_guest();

-- ---------- Copia del comprobante (lo hace la función payment-link-evidence) ----------
create or replace function public.request_link_evidence(p_direction text, p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_secret text := public.internal_webhook_secret();
begin
  if v_secret is null then return; end if;
  perform net.http_post(
    url := 'https://leprvnyswebmuohvvabd.supabase.co/functions/v1/payment-link-evidence',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-secret', v_secret),
    body := jsonb_build_object('direction', p_direction, 'id', p_id),
    timeout_milliseconds := 30000
  );
exception when others then null;
end $$;

-- Últimos dígitos de una referencia, para comparar sin importar el formato.
create or replace function public.ref_tail(p text) returns text
language sql immutable set search_path = public as $$
  select case when length(regexp_replace(coalesce(p, ''), '\D', '', 'g')) >= 4
              then right(regexp_replace(p, '\D', '', 'g'), 6) end
$$;

-- ---------- Quien paga → quien cobra ----------
create or replace function public.link_push_payment(p_payment_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  p outgoing_payments%rowtype;
  l payment_links%rowtype;
  v_ptype text;
  v_payer text;
  v_match uuid;
  v_status text;
  v_new uuid;
  v_prev text;
begin
  select * into p from outgoing_payments where id = p_payment_id;
  if not found or p.guest_submission_id is not null then return; end if;
  select * into l from payment_links where folder_id = p.folder_id and active;
  if not found then return; end if;
  select period_type into v_ptype from payment_groups where id = l.group_id;
  select case when name = upper(name) then initcap(lower(name)) else name end into v_payer from organizations where id = l.payer_org_id;

  -- ¿Quien cobra ya lo registró? Mismo monto y moneda, y misma referencia o misma fecha.
  select g.id, g.status into v_match, v_status
    from guest_submissions g
   where g.group_member_id = l.member_id
     and g.outgoing_payment_id is null
     and g.status <> 'discarded'
     and g.amount = p.amount and g.currency = p.currency
     and (
       (ref_tail(g.reference_raw) is not null and ref_tail(g.reference_raw) = ref_tail(p.reference))
       or g.transaction_date = p.paid_on
       or (g.transaction_date is null and (g.created_at at time zone 'America/Tegucigalpa')::date between p.paid_on and p.paid_on + 3)
     )
   order by (ref_tail(g.reference_raw) = ref_tail(p.reference)) desc nulls last, g.created_at
   limit 1;

  v_prev := coalesce(current_setting('cotejo.link_sync', true), '');
  perform set_config('cotejo.link_sync', '1', true);
  if v_match is not null then
    update guest_submissions set outgoing_payment_id = p.id, link_origin = 'both' where id = v_match;
    update outgoing_payments set guest_submission_id = v_match, origin = 'both', link_status = v_status where id = p.id;
  else
    insert into guest_submissions (
      organization_id, group_id, group_member_id, group_period, submitter_name,
      amount, currency, reference_raw, transaction_date, notes, status, entry_method,
      outgoing_payment_id, link_origin
    ) values (
      l.payee_org_id, l.group_id, l.member_id,
      case when v_ptype = 'monthly' then to_char(p.paid_on, 'YYYY-MM') end,
      v_payer, p.amount, p.currency, p.reference, p.paid_on, p.note, 'pending',
      case when p.evidence_path is null then 'manual' else 'comprobante' end,
      p.id, 'payer'
    ) returning id into v_new;
    update outgoing_payments set guest_submission_id = v_new, link_status = 'pending' where id = p.id;
    if p.evidence_path is not null then perform request_link_evidence('to_payee', v_new); end if;
  end if;
  perform set_config('cotejo.link_sync', v_prev, true);
end $$;

-- ---------- Quien cobra → quien paga ----------
create or replace function public.link_pull_submission(p_submission_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  g guest_submissions%rowtype;
  l payment_links%rowtype;
  v_day date;
  v_match uuid;
  v_new uuid;
  v_prev text;
begin
  select * into g from guest_submissions where id = p_submission_id;
  if not found or g.outgoing_payment_id is not null or g.group_member_id is null or g.status = 'discarded' then return; end if;
  select * into l from payment_links where member_id = g.group_member_id and active;
  if not found then return; end if;
  v_day := coalesce(g.transaction_date, (g.created_at at time zone 'America/Tegucigalpa')::date);

  select p.id into v_match
    from outgoing_payments p
   where p.folder_id = l.folder_id
     and p.guest_submission_id is null
     and p.amount = g.amount and p.currency = g.currency
     and (
       (ref_tail(p.reference) is not null and ref_tail(p.reference) = ref_tail(g.reference_raw))
       or p.paid_on = v_day
       or (g.transaction_date is null and p.paid_on between v_day - 3 and v_day)
     )
   order by (ref_tail(p.reference) = ref_tail(g.reference_raw)) desc nulls last, p.created_at
   limit 1;

  v_prev := coalesce(current_setting('cotejo.link_sync', true), '');
  perform set_config('cotejo.link_sync', '1', true);
  if v_match is not null then
    update outgoing_payments set guest_submission_id = g.id, origin = 'both', link_status = g.status where id = v_match;
    update guest_submissions set outgoing_payment_id = v_match, link_origin = 'both' where id = g.id;
  else
    insert into outgoing_payments (
      folder_id, organization_id, amount, currency, paid_on, reference, guest_submission_id, origin, link_status
    ) values (
      l.folder_id, l.payer_org_id, g.amount, g.currency, v_day, g.reference_raw, g.id, 'payee', g.status
    ) returning id into v_new;
    update guest_submissions set outgoing_payment_id = v_new, link_origin = 'payee' where id = g.id;
    if g.evidence_path is not null then perform request_link_evidence('to_payer', v_new); end if;
  end if;
  perform set_config('cotejo.link_sync', v_prev, true);
end $$;

-- ---------- Disparadores ----------
create or replace function public.trg_link_out_ins() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.link_sync_active() then perform public.link_push_payment(new.id); end if;
  return null;
end $$;
drop trigger if exists trg_link_out_ins on public.outgoing_payments;
create trigger trg_link_out_ins after insert on public.outgoing_payments
  for each row execute function public.trg_link_out_ins();

-- Si quien paga corrige monto, fecha o referencia y aún no se revisó, se corrige del otro lado.
create or replace function public.trg_link_out_upd() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_prev text;
begin
  if public.link_sync_active() or new.guest_submission_id is null or new.origin <> 'own' then return null; end if;
  v_prev := coalesce(current_setting('cotejo.link_sync', true), '');
  perform set_config('cotejo.link_sync', '1', true);
  update guest_submissions g
     set amount = new.amount, transaction_date = new.paid_on, reference_raw = new.reference
   where g.id = new.guest_submission_id and g.outgoing_payment_id = new.id
     and g.link_origin = 'payer' and g.status = 'pending';
  perform set_config('cotejo.link_sync', v_prev, true);
  if new.evidence_path is not null and new.evidence_path is distinct from old.evidence_path then
    perform public.request_link_evidence('to_payee', new.guest_submission_id);
  end if;
  return null;
end $$;
drop trigger if exists trg_link_out_upd on public.outgoing_payments;
create trigger trg_link_out_upd after update of amount, paid_on, reference, evidence_path on public.outgoing_payments
  for each row execute function public.trg_link_out_upd();

-- Si quien paga quita un pago que aún nadie revisó, se descarta del otro lado.
create or replace function public.trg_link_out_del() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_prev text;
begin
  if old.guest_submission_id is null then return old; end if;
  v_prev := coalesce(current_setting('cotejo.link_sync', true), '');
  perform set_config('cotejo.link_sync', '1', true);
  update guest_submissions g
     set outgoing_payment_id = null,
         status = case when g.link_origin = 'payer' and g.status = 'pending' then 'discarded' else g.status end,
         review_notes = case when g.link_origin = 'payer' and g.status = 'pending' then 'Quien pagó lo quitó antes de que se revisara' else g.review_notes end,
         reviewed_at = case when g.link_origin = 'payer' and g.status = 'pending' then now() else g.reviewed_at end
   where g.id = old.guest_submission_id and g.outgoing_payment_id = old.id;
  perform set_config('cotejo.link_sync', v_prev, true);
  return old;
end $$;
drop trigger if exists trg_link_out_del on public.outgoing_payments;
create trigger trg_link_out_del before delete on public.outgoing_payments
  for each row execute function public.trg_link_out_del();

create or replace function public.trg_link_guest_ins() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.link_sync_active() and new.group_member_id is not null then
    perform public.link_pull_submission(new.id);
  end if;
  return null;
end $$;
drop trigger if exists trg_link_guest_ins on public.guest_submissions;
create trigger trg_link_guest_ins after insert on public.guest_submissions
  for each row execute function public.trg_link_guest_ins();

create or replace function public.trg_link_guest_del() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_prev text;
begin
  if old.outgoing_payment_id is null then return old; end if;
  v_prev := coalesce(current_setting('cotejo.link_sync', true), '');
  perform set_config('cotejo.link_sync', '1', true);
  update outgoing_payments set guest_submission_id = null, link_status = 'discarded'
   where id = old.outgoing_payment_id and guest_submission_id = old.id;
  perform set_config('cotejo.link_sync', v_prev, true);
  return old;
end $$;
drop trigger if exists trg_link_guest_del on public.guest_submissions;
create trigger trg_link_guest_del before delete on public.guest_submissions
  for each row execute function public.trg_link_guest_del();

-- Quien paga ve al instante si quien cobra confirmó, rechazó o descartó.
create or replace function public.trg_link_guest_status() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_prev text;
begin
  if new.outgoing_payment_id is null or new.status is not distinct from old.status then return null; end if;
  v_prev := coalesce(current_setting('cotejo.link_sync', true), '');
  perform set_config('cotejo.link_sync', '1', true);
  update outgoing_payments set link_status = new.status
   where id = new.outgoing_payment_id and guest_submission_id = new.id;
  perform set_config('cotejo.link_sync', v_prev, true);
  return null;
end $$;
drop trigger if exists trg_link_guest_status on public.guest_submissions;
create trigger trg_link_guest_status after update of status on public.guest_submissions
  for each row execute function public.trg_link_guest_status();

-- ---------- Funciones para la app ----------
create or replace function public.can_manage_org(p_org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships m where m.organization_id = p_org and m.user_id = auth.uid()
                 and m.status = 'active' and m.role in ('propietario', 'admin', 'contador', 'supervisor'))
$$;

-- Lo que ve quien cobra antes de conectar.
create or replace function public.outgoing_link_preview(p_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  f outgoing_folders%rowtype;
  l payment_links%rowtype;
  v_orgs jsonb;
begin
  if auth.uid() is null then raise exception 'Inicia sesión'; end if;
  select * into f from outgoing_folders where share_token = p_token and not archived;
  if not found then return null; end if;
  select * into l from payment_links where folder_id = f.id and active;
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name) order by o.name), '[]'::jsonb) into v_orgs
    from memberships m join organizations o on o.id = m.organization_id
   where m.user_id = auth.uid() and m.status = 'active'
     and m.role in ('propietario', 'admin', 'contador', 'supervisor')
     and o.id <> f.organization_id;
  return jsonb_build_object(
    'folder_name', f.name,
    'payer_name', (select name from organizations where id = f.organization_id),
    'mode', f.mode, 'installments', f.installments, 'installment_amount', f.installment_amount, 'currency', f.currency,
    'payments', (select count(*) from outgoing_payments where folder_id = f.id),
    'own_folder', exists (select 1 from memberships m where m.organization_id = f.organization_id and m.user_id = auth.uid() and m.status = 'active'),
    'linked', l.id is not null,
    'linked_to_me', l.id is not null and public.can_manage_org(l.payee_org_id),
    'linked_group_id', case when l.id is not null and public.can_manage_org(l.payee_org_id) then l.group_id end,
    'orgs', v_orgs
  );
end $$;

-- Cobros de una empresa, con sus personas, para elegir dónde conectar.
create or replace function public.link_targets(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.can_manage_org(p_org) then raise exception 'No autorizado'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', g.id, 'name', g.name, 'period_type', g.period_type,
      'members', coalesce((
        select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.display_name, 'identifier', m.identifier) order by m.display_name)
          from payment_group_members m
         where m.group_id = g.id and m.active
           and not exists (select 1 from payment_links pl where pl.member_id = m.id and pl.active)
      ), '[]'::jsonb)
    ) order by g.created_at desc)
    from payment_groups g
    where g.organization_id = p_org and g.active
      and not exists (select 1 from payment_groups c where c.parent_group_id = g.id)
  ), '[]'::jsonb);
end $$;

create or replace function public.connect_outgoing_folder(
  p_token text, p_org uuid,
  p_group_id uuid default null, p_new_group_name text default null,
  p_member_id uuid default null, p_new_member_name text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  f outgoing_folders%rowtype;
  v_group uuid := p_group_id;
  v_member uuid := p_member_id;
  v_link uuid;
  v_ptype text;
  r record;
begin
  if not public.can_manage_org(p_org) then raise exception 'No tienes permiso en esa empresa'; end if;
  select * into f from outgoing_folders where share_token = p_token and not archived for update;
  if not found then raise exception 'Enlace no disponible'; end if;
  if f.organization_id = p_org then raise exception 'Esta carpeta es de tu propia empresa'; end if;
  if exists (select 1 from payment_links where folder_id = f.id and active) then
    raise exception 'Esta carpeta ya está conectada';
  end if;

  if v_group is null then
    if coalesce(trim(p_new_group_name), '') = '' then raise exception 'Falta el nombre del cobro'; end if;
    v_ptype := case f.mode when 'cuotas' then 'installments' when 'mensual' then 'monthly' else 'once' end;
    if v_ptype = 'installments' and coalesce(f.installments, 0) < 2 then v_ptype := 'once'; end if;
    select c.group_id into v_group from public.create_payment_group(p_org, trim(p_new_group_name), v_ptype, f.installment_amount) c;
    if v_ptype = 'installments' then
      update payment_groups set installments = least(f.installments, 60) where id = v_group;
    end if;
  else
    if not exists (select 1 from payment_groups where id = v_group and organization_id = p_org and active) then
      raise exception 'Cobro no encontrado';
    end if;
  end if;

  if v_member is null then
    if coalesce(trim(p_new_member_name), '') = '' then raise exception 'Falta el nombre de la persona'; end if;
    insert into payment_group_members (group_id, display_name, source)
    values (v_group, left(trim(p_new_member_name), 120), 'manual') returning id into v_member;
  else
    if not exists (select 1 from payment_group_members where id = v_member and group_id = v_group and active) then
      raise exception 'Esa persona no está en este cobro';
    end if;
    if exists (select 1 from payment_links where member_id = v_member and active) then
      raise exception 'Esa persona ya está conectada con otra carpeta';
    end if;
  end if;

  insert into payment_links (folder_id, payer_org_id, group_id, member_id, payee_org_id, connected_by)
  values (f.id, f.organization_id, v_group, v_member, p_org, auth.uid()) returning id into v_link;

  -- Pagos anteriores: primero los de quien paga (se unen con los que ya tenía quien cobra),
  -- luego los que solo tenía quien cobra.
  perform set_config('cotejo.link_backfill', '1', true);
  for r in select id from outgoing_payments where folder_id = f.id and guest_submission_id is null order by paid_on, created_at loop
    perform public.link_push_payment(r.id);
  end loop;
  for r in select id from guest_submissions where group_member_id = v_member and outgoing_payment_id is null
             and status in ('pending', 'confirmed') order by created_at loop
    perform public.link_pull_submission(r.id);
  end loop;
  perform set_config('cotejo.link_backfill', '', true);

  return jsonb_build_object('link_id', v_link, 'group_id', v_group, 'member_id', v_member);
end $$;

create or replace function public.disconnect_payment_link(p_link_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare l payment_links%rowtype;
begin
  select * into l from payment_links where id = p_link_id and active;
  if not found then return; end if;
  if not (public.can_manage_org(l.payee_org_id) or exists (
    select 1 from memberships m where m.organization_id = l.payer_org_id and m.user_id = auth.uid() and m.status = 'active')) then
    raise exception 'No autorizado';
  end if;
  update payment_links set active = false, disconnected_at = now() where id = p_link_id;
end $$;

-- Para quien paga: con quién está conectada su carpeta.
create or replace function public.folder_link_info(p_folder_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare l payment_links%rowtype;
begin
  if not exists (select 1 from outgoing_folders f join memberships m on m.organization_id = f.organization_id
                  where f.id = p_folder_id and m.user_id = auth.uid() and m.status = 'active') then
    return null;
  end if;
  select * into l from payment_links where folder_id = p_folder_id and active;
  if not found then return null; end if;
  return jsonb_build_object('link_id', l.id, 'payee_name', (select name from organizations where id = l.payee_org_id), 'since', l.created_at);
end $$;

-- Para quien paga: carpetas conectadas (para marcarlas en la lista).
create or replace function public.org_linked_folders(p_org uuid)
returns table(folder_id uuid, payee_name text) language sql stable security definer set search_path = public as $$
  select l.folder_id, o.name from payment_links l join organizations o on o.id = l.payee_org_id
   where l.payer_org_id = p_org and l.active
     and exists (select 1 from memberships m where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active')
$$;

-- Para quien cobra: qué personas del cobro están conectadas y con quién.
create or replace function public.group_links(p_group_id uuid)
returns table(link_id uuid, member_id uuid, payer_name text) language sql stable security definer set search_path = public as $$
  select l.id, l.member_id, o.name from payment_links l join organizations o on o.id = l.payer_org_id
   where l.group_id = p_group_id and l.active and public.can_manage_org(l.payee_org_id)
$$;

-- ---------- Accesos ----------
revoke all on function public.link_push_payment(uuid), public.link_pull_submission(uuid),
  public.request_link_evidence(text, uuid) from public, anon, authenticated;
revoke all on function public.outgoing_link_preview(text), public.link_targets(uuid),
  public.connect_outgoing_folder(text, uuid, uuid, text, uuid, text), public.disconnect_payment_link(uuid),
  public.folder_link_info(uuid), public.org_linked_folders(uuid), public.group_links(uuid),
  public.can_manage_org(uuid) from public, anon;
grant execute on function public.outgoing_link_preview(text), public.link_targets(uuid),
  public.connect_outgoing_folder(text, uuid, uuid, text, uuid, text), public.disconnect_payment_link(uuid),
  public.folder_link_info(uuid), public.org_linked_folders(uuid), public.group_links(uuid),
  public.can_manage_org(uuid) to authenticated;

-- ---------- Unir también con copias automáticas (20-dic, ajuste) ----------
-- Si quien cobra registró un pago (y se copió a la carpeta) y luego quien paga
-- sube el mismo, la copia automática se reemplaza por el pago real: queda uno.
-- Lo mismo al revés con una copia que aún nadie revisó.
create or replace function public.link_push_payment(p_payment_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  p outgoing_payments%rowtype;
  l payment_links%rowtype;
  v_ptype text;
  v_payer text;
  v_match uuid;
  v_status text;
  v_copy uuid;
  v_copy_path text;
  v_new uuid;
  v_prev text;
begin
  select * into p from outgoing_payments where id = p_payment_id;
  if not found or p.guest_submission_id is not null then return; end if;
  select * into l from payment_links where folder_id = p.folder_id and active;
  if not found then return; end if;
  select period_type into v_ptype from payment_groups where id = l.group_id;
  select case when name = upper(name) then initcap(lower(name)) else name end into v_payer from organizations where id = l.payer_org_id;

  -- ¿Quien cobra ya lo registró? Mismo monto y moneda, y misma referencia o misma fecha.
  select g.id, g.status, c.id, c.evidence_path into v_match, v_status, v_copy, v_copy_path
    from guest_submissions g
    left join outgoing_payments c on c.id = g.outgoing_payment_id
   where g.group_member_id = l.member_id
     and g.status <> 'discarded'
     and (g.outgoing_payment_id is null or (c.origin = 'payee' and c.folder_id = p.folder_id and c.id <> p.id))
     and g.amount = p.amount and g.currency = p.currency
     and (
       (ref_tail(g.reference_raw) is not null and ref_tail(g.reference_raw) = ref_tail(p.reference))
       or g.transaction_date = p.paid_on
       or (g.transaction_date is null and (g.created_at at time zone 'America/Tegucigalpa')::date between p.paid_on and p.paid_on + 3)
     )
   order by (ref_tail(g.reference_raw) = ref_tail(p.reference)) desc nulls last, (g.outgoing_payment_id is null) desc, g.created_at
   limit 1;

  v_prev := coalesce(current_setting('cotejo.link_sync', true), '');
  perform set_config('cotejo.link_sync', '1', true);
  if v_match is not null then
    if v_copy is not null then
      -- La copia automática se va; si traía la imagen y el pago real no, se queda con ella.
      update outgoing_payments set guest_submission_id = null, evidence_path = null where id = v_copy;
      delete from outgoing_payments where id = v_copy;
      if p.evidence_path is null and v_copy_path is not null then
        update outgoing_payments set evidence_path = v_copy_path where id = p.id;
      end if;
    end if;
    update guest_submissions set outgoing_payment_id = p.id, link_origin = 'both' where id = v_match;
    update outgoing_payments set guest_submission_id = v_match, origin = 'both', link_status = v_status where id = p.id;
  else
    insert into guest_submissions (
      organization_id, group_id, group_member_id, group_period, submitter_name,
      amount, currency, reference_raw, transaction_date, notes, status, entry_method,
      outgoing_payment_id, link_origin
    ) values (
      l.payee_org_id, l.group_id, l.member_id,
      case when v_ptype = 'monthly' then to_char(p.paid_on, 'YYYY-MM') end,
      v_payer, p.amount, p.currency, p.reference, p.paid_on, p.note, 'pending',
      case when p.evidence_path is null then 'manual' else 'comprobante' end,
      p.id, 'payer'
    ) returning id into v_new;
    update outgoing_payments set guest_submission_id = v_new, link_status = 'pending' where id = p.id;
    if p.evidence_path is not null then perform request_link_evidence('to_payee', v_new); end if;
  end if;
  perform set_config('cotejo.link_sync', v_prev, true);
end $$;

create or replace function public.link_pull_submission(p_submission_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  g guest_submissions%rowtype;
  l payment_links%rowtype;
  v_day date;
  v_match uuid;
  v_copy uuid;
  v_copy_path text;
  v_new uuid;
  v_prev text;
  v_status text;
begin
  select * into g from guest_submissions where id = p_submission_id;
  if not found or g.outgoing_payment_id is not null or g.group_member_id is null or g.status = 'discarded' then return; end if;
  select * into l from payment_links where member_id = g.group_member_id and active;
  if not found then return; end if;
  v_day := coalesce(g.transaction_date, (g.created_at at time zone 'America/Tegucigalpa')::date);

  select p.id, c.id, c.evidence_path into v_match, v_copy, v_copy_path
    from outgoing_payments p
    left join guest_submissions c on c.id = p.guest_submission_id
   where p.folder_id = l.folder_id
     and (p.guest_submission_id is null
          or (c.link_origin = 'payer' and c.status = 'pending' and c.group_member_id = g.group_member_id and c.id <> g.id))
     and p.amount = g.amount and p.currency = g.currency
     and (
       (ref_tail(p.reference) is not null and ref_tail(p.reference) = ref_tail(g.reference_raw))
       or p.paid_on = v_day
       or (g.transaction_date is null and p.paid_on between v_day - 3 and v_day)
     )
   order by (ref_tail(p.reference) = ref_tail(g.reference_raw)) desc nulls last, (p.guest_submission_id is null) desc, p.created_at
   limit 1;

  v_prev := coalesce(current_setting('cotejo.link_sync', true), '');
  perform set_config('cotejo.link_sync', '1', true);
  if v_match is not null then
    if v_copy is not null then
      -- La copia que aún nadie revisó se descarta: queda el registro de quien cobra.
      update guest_submissions
         set outgoing_payment_id = null, status = 'discarded', reviewed_at = now(),
             review_notes = 'Se unió con el pago que registraste'
       where id = v_copy;
      if g.evidence_path is null and v_copy_path is not null then
        update guest_submissions set evidence_path = v_copy_path, entry_method = 'comprobante' where id = g.id;
      end if;
    end if;
    select status into v_status from guest_submissions where id = g.id;
    update outgoing_payments set guest_submission_id = g.id, origin = 'both', link_status = v_status where id = v_match;
    update guest_submissions set outgoing_payment_id = v_match, link_origin = 'both' where id = g.id;
  else
    insert into outgoing_payments (
      folder_id, organization_id, amount, currency, paid_on, reference, guest_submission_id, origin, link_status
    ) values (
      l.folder_id, l.payer_org_id, g.amount, g.currency, v_day, g.reference_raw, g.id, 'payee', g.status
    ) returning id into v_new;
    update guest_submissions set outgoing_payment_id = v_new, link_origin = 'payee' where id = g.id;
    if g.evidence_path is not null then perform request_link_evidence('to_payer', v_new); end if;
  end if;
  perform set_config('cotejo.link_sync', v_prev, true);
end $$;

revoke all on function public.link_push_payment(uuid), public.link_pull_submission(uuid) from public, anon, authenticated;

-- La revisión "el pago es de la misma cuenta que su carpeta" solo hace falta al
-- crear o mover un pago; así los ajustes de enlace no chocan al borrar carpetas.
drop trigger if exists outgoing_payment_same_org on public.outgoing_payments;
create trigger outgoing_payment_same_org before insert or update of folder_id, organization_id on public.outgoing_payments
  for each row execute function public.outgoing_payment_same_org();
