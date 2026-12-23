-- Ajuste a 20261223a (revisión de seguridad):
--  · Las unidades salen de la misma configuración que usa el formulario de pago
--    (group_quantity_settings: un subgrupo hereda la de su grupo principal).
--  · La obligación solo crece con unidades CONFIRMADAS: un comprobante en
--    revisión nunca cambia lo que se debe ni baja un estado "pagado".
-- El parámetro p_allow_qty queda por compatibilidad y ya no se usa.
create or replace function cotejo_member_totals(p_member uuid, p_period text, p_currency text, p_allow_qty boolean)
returns table(confirmed numeric, review numeric, receipts int, units int, other_currency jsonb)
language sql stable set search_path = public as $$
  with s as (
    select gs.amount, gs.status, coalesce(gs.currency, 'HNL') as cur, coalesce(gs.quantity, 1) as q
    from guest_submissions gs
    where gs.group_member_id = p_member and gs.status in ('confirmed', 'pending')
      and ((p_period is null and gs.group_period is null) or gs.group_period = p_period)
  ),
  qty as (
    select coalesce((select q.allow_quantity from payment_group_members m
                     cross join lateral group_quantity_settings(m.group_id) q where m.id = p_member), false) as allow
  )
  select
    coalesce(sum(amount) filter (where cur = p_currency and status = 'confirmed'), 0),
    coalesce(sum(amount) filter (where cur = p_currency and status = 'pending'), 0),
    count(*)::int,
    case when (select allow from qty)
         then greatest(coalesce(sum(q) filter (where cur = p_currency and status = 'confirmed'), 0), 1)::int
         else 1 end,
    (select jsonb_object_agg(cur, t) from (select cur, sum(amount) t from s where cur <> p_currency group by cur) o)
  from s
$$;
revoke all on function cotejo_member_totals(uuid, text, text, boolean) from public, anon, authenticated;
