-- "Mis pagos": carpetas de pagos que la cuenta HACE (a la doctora, la renta,
-- un producto a plazos), con sus comprobantes y un enlace para enviarlos.
-- Solo agrega tablas nuevas; no toca nada de lo existente.

create table if not exists public.outgoing_folders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references public.memberships(id) on delete set null,
  name text not null check (length(trim(name)) between 1 and 120),
  payee_name text check (payee_name is null or length(payee_name) <= 120),
  payee_phone text check (payee_phone is null or length(payee_phone) <= 30),
  -- cuotas: N pagos fijos (3 de 4) · mensual: un pago por mes · libre: sin número fijo
  mode text not null default 'cuotas' check (mode in ('cuotas', 'mensual', 'libre')),
  installments int check (installments is null or installments between 1 and 360),
  installment_amount numeric(14,2) check (installment_amount is null or installment_amount >= 0),
  currency text not null default 'HNL' check (currency in ('HNL', 'USD')),
  share_token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.outgoing_payments (
  id uuid primary key default gen_random_uuid(),
  folder_id uuid not null references public.outgoing_folders(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references public.memberships(id) on delete set null,
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'HNL' check (currency in ('HNL', 'USD')),
  paid_on date not null default (now() at time zone 'America/Tegucigalpa')::date,
  reference text check (reference is null or length(reference) <= 120),
  note text check (note is null or length(note) <= 500),
  evidence_path text,
  extraction jsonb,
  created_at timestamptz not null default now()
);

create index if not exists outgoing_folders_org_idx on public.outgoing_folders (organization_id, archived, created_at desc);
create index if not exists outgoing_payments_folder_idx on public.outgoing_payments (folder_id, paid_on desc);
create index if not exists outgoing_payments_org_idx on public.outgoing_payments (organization_id);

-- Un pago siempre pertenece a la misma cuenta que su carpeta.
create or replace function public.outgoing_payment_same_org()
returns trigger language plpgsql set search_path = public as $$
begin
  if not exists (select 1 from public.outgoing_folders f where f.id = new.folder_id and f.organization_id = new.organization_id) then
    raise exception 'La carpeta no pertenece a esta cuenta';
  end if;
  return new;
end $$;

drop trigger if exists outgoing_payment_same_org on public.outgoing_payments;
create trigger outgoing_payment_same_org before insert or update on public.outgoing_payments
  for each row execute function public.outgoing_payment_same_org();

alter table public.outgoing_folders enable row level security;
alter table public.outgoing_payments enable row level security;

-- Miembros activos de la cuenta: ver, crear, editar y borrar lo suyo.
create policy "Ver mis carpetas de pagos" on public.outgoing_folders for select
  using (organization_id in (select m.organization_id from public.memberships m where m.user_id = (select auth.uid()) and m.status = 'active'));
create policy "Crear carpetas de pagos" on public.outgoing_folders for insert
  with check (organization_id in (select m.organization_id from public.memberships m where m.user_id = (select auth.uid()) and m.status = 'active'));
create policy "Editar carpetas de pagos" on public.outgoing_folders for update
  using (organization_id in (select m.organization_id from public.memberships m where m.user_id = (select auth.uid()) and m.status = 'active'))
  with check (organization_id in (select m.organization_id from public.memberships m where m.user_id = (select auth.uid()) and m.status = 'active'));
create policy "Borrar carpetas de pagos" on public.outgoing_folders for delete
  using (organization_id in (select m.organization_id from public.memberships m where m.user_id = (select auth.uid()) and m.status = 'active' and m.role in ('propietario', 'admin')));

create policy "Ver mis pagos hechos" on public.outgoing_payments for select
  using (organization_id in (select m.organization_id from public.memberships m where m.user_id = (select auth.uid()) and m.status = 'active'));
create policy "Registrar pagos hechos" on public.outgoing_payments for insert
  with check (organization_id in (select m.organization_id from public.memberships m where m.user_id = (select auth.uid()) and m.status = 'active'));
create policy "Editar pagos hechos" on public.outgoing_payments for update
  using (organization_id in (select m.organization_id from public.memberships m where m.user_id = (select auth.uid()) and m.status = 'active'))
  with check (organization_id in (select m.organization_id from public.memberships m where m.user_id = (select auth.uid()) and m.status = 'active'));
create policy "Borrar pagos hechos" on public.outgoing_payments for delete
  using (organization_id in (select m.organization_id from public.memberships m where m.user_id = (select auth.uid()) and m.status = 'active'));

grant select, insert, update, delete on public.outgoing_folders, public.outgoing_payments to authenticated;
