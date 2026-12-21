-- Comprobante ya visto: al registrar o revisar un comprobante, Cotejo lo busca
-- en TODO el historial (no solo en lo pendiente) para frenar comprobantes
-- repetidos o reusados (una venta de hoy pagada con un comprobante viejo).
-- También avisa si el mismo comprobante se usó en OTRA cuenta de Cotejo, sin
-- revelar cuál ni sus datos: solo si coinciden o no el nombre y el monto, para
-- decir "revisa en tu banca antes de confirmar".

-- Referencia normalizada: sin espacios, guiones ni mayúsculas.
create or replace function public.norm_ref(p text)
returns text language sql immutable parallel safe as $$
  select nullif(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]', '', 'g'), '')
$$;

-- Nombre normalizado: minúsculas, sin tildes ni signos, espacios simples.
create or replace function public.norm_person(p text)
returns text language sql immutable parallel safe as $$
  select nullif(btrim(regexp_replace(
    translate(lower(coalesce(p, '')), 'áéíóúüñàèìòù', 'aeiouunaeiou'),
    '[^a-z0-9]+', ' ', 'g')), '')
$$;

alter table public.payment_records add column if not exists file_hash text;

create index if not exists payment_records_norm_ref_idx on public.payment_records (public.norm_ref(reference_raw));
create index if not exists payment_records_file_hash_idx on public.payment_records (file_hash) where file_hash is not null;
create index if not exists guest_submissions_norm_ref_idx on public.guest_submissions (public.norm_ref(reference_raw));
create index if not exists guest_submissions_file_hash_idx on public.guest_submissions (file_hash) where file_hash is not null;

-- Núcleo: busca coincidencias de un comprobante por su referencia o por la
-- huella exacta de la imagen. En la misma cuenta la referencia cuenta desde 5
-- caracteres; contra otras cuentas se pide al menos 8, para que dos
-- referencias cortas de bancos distintos no se confundan.
create or replace function public.receipt_matches(
  p_org uuid, p_reference text, p_bank text, p_amount numeric, p_date date,
  p_holder text, p_file_hash text, p_exclude_record uuid, p_exclude_guest uuid
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_ref text := public.norm_ref(p_reference);
  v_holder text := public.norm_person(p_holder);
  v_same jsonb;
  v_other_count int := 0;
  v_other_name_diff boolean := false;
  v_other_amount_diff boolean := false;
  v_days int;
begin
  if v_ref is not null and length(v_ref) < 5 then v_ref := null; end if;

  with cands as (
    select 'equipo'::text as source, r.id, r.organization_id, r.created_at, r.amount, r.transaction_date,
           r.origin_account_holder as holder, r.verification_status as status, r.reference_raw,
           (p_file_hash is not null and r.file_hash = p_file_hash) as by_hash
    from payment_records r
    where (r.id is distinct from p_exclude_record)
      and coalesce(r.verification_status, '') not in ('voided')
      and ((v_ref is not null and public.norm_ref(r.reference_raw) = v_ref)
           or (p_file_hash is not null and r.file_hash = p_file_hash))
    union all
    select 'enlace', g.id, g.organization_id, g.created_at, g.amount, g.transaction_date,
           coalesce(g.origin_account_holder, g.submitter_name), g.status, g.reference_raw,
           (p_file_hash is not null and g.file_hash = p_file_hash)
    from guest_submissions g
    where (g.id is distinct from p_exclude_guest)
      and ((v_ref is not null and public.norm_ref(g.reference_raw) = v_ref)
           or (p_file_hash is not null and g.file_hash = p_file_hash))
  ), ok as (
    select * from cands c
    where c.organization_id = p_org
       or c.by_hash
       or (v_ref is not null and length(v_ref) >= 8)
  )
  select
    coalesce((select jsonb_agg(x order by x->>'created_at' desc) from (
      select jsonb_build_object('source', source, 'id', id, 'created_at', created_at, 'amount', amount,
        'transaction_date', transaction_date, 'holder', holder, 'status', status, 'reference', reference_raw) x
      from ok where organization_id = p_org order by created_at desc limit 3) s), '[]'::jsonb),
    (select count(*) from ok where organization_id <> p_org),
    coalesce((select bool_or(v_holder is not null and public.norm_person(holder) is not null
                             and public.norm_person(holder) <> v_holder) from ok where organization_id <> p_org), false),
    coalesce((select bool_or(p_amount is not null and amount is not null and abs(amount - p_amount) > 0.009)
              from ok where organization_id <> p_org), false)
  into v_same, v_other_count, v_other_name_diff, v_other_amount_diff;

  if p_date is not null then
    v_days := (now() at time zone 'America/Tegucigalpa')::date - p_date;
  end if;

  return jsonb_build_object(
    'same_org', v_same,
    'elsewhere', jsonb_build_object('count', v_other_count, 'name_differs', v_other_name_diff, 'amount_differs', v_other_amount_diff),
    'days_old', v_days
  );
end $$;
revoke all on function public.receipt_matches(uuid, text, text, numeric, date, text, text, uuid, uuid) from public, anon, authenticated;

-- Para Registrar: revisa un comprobante antes de guardarlo.
create or replace function public.check_receipt(
  p_org uuid, p_reference text, p_bank text, p_amount numeric, p_date date,
  p_holder text default null, p_file_hash text default null
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from memberships where user_id = auth.uid() and organization_id = p_org and status = 'active') then
    raise exception 'No tienes acceso a esta organización';
  end if;
  return public.receipt_matches(p_org, p_reference, p_bank, p_amount, p_date, p_holder, p_file_hash, null, null);
end $$;
revoke all on function public.check_receipt(uuid, text, text, numeric, date, text, text) from public, anon;
grant execute on function public.check_receipt(uuid, text, text, numeric, date, text, text) to authenticated;

-- Para Revisar: revisa varios comprobantes ya guardados de una vez.
create or replace function public.check_payment_records(p_org uuid, p_ids uuid[])
returns table (id uuid, result jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from memberships m where m.user_id = auth.uid() and m.organization_id = p_org and m.status = 'active') then
    raise exception 'No tienes acceso a esta organización';
  end if;
  return query
    select r.id, public.receipt_matches(p_org, r.reference_raw, coalesce(r.bank, r.origin_bank), r.amount, r.transaction_date,
                                        r.origin_account_holder, r.file_hash, r.id, null)
    from payment_records r
    where r.organization_id = p_org and r.id = any(p_ids[1:100]);
end $$;
revoke all on function public.check_payment_records(uuid, uuid[]) from public, anon;
grant execute on function public.check_payment_records(uuid, uuid[]) to authenticated;
