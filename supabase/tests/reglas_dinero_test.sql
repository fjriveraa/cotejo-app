-- Pruebas de las reglas de dinero (migración 20261223a).
-- Corre todo dentro de una transacción y la deshace al final: no deja datos.
-- Uso: pegar en el editor SQL de Supabase (o psql) y ejecutar. Si algo falla,
-- lanza un error con el caso que falló.
begin;

do $$
declare
  v_org uuid := '25e826fc-dc88-4e67-acf5-43b564e39647';  -- org de prueba
  v_user uuid; g uuid; g2 uuid; m1 uuid; m2 uuid; m3 uuid; r record; cnt int;
begin
  -- 1. Regla única de estado
  assert cotejo_settle_state(1000, 200, 0) = 'partial', 'L100+L100 sobre L1,000 no es pagado';
  assert cotejo_settle_state(1000, 100, 900) = 'review', 'L100 confirmado + L900 en revisión no es pagado';
  assert cotejo_settle_state(1000, 1000, 0) = 'paid', 'L1,000 confirmado cubre L1,000';
  assert cotejo_settle_state(1000, 999.996, 0) = 'paid', 'tolerancia de medio centavo';
  assert cotejo_settle_state(1000, 999.99, 0) = 'partial', 'falta un centavo';
  assert cotejo_settle_state(null, 50, 0) = 'paid', 'sin monto definido, algo confirmado';
  assert cotejo_settle_state(1000, 0, 0) = 'missing', 'nada';

  select user_id into v_user from memberships where organization_id = v_org and role = 'propietario' and status = 'active' limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);

  insert into payment_groups (organization_id, name, link_code, period_type, default_expected_amount, currency)
  values (v_org, 'PRUEBA reglas', 'test-' || substr(md5(random()::text), 1, 10), 'once', 1000, 'HNL') returning id into g;
  insert into payment_group_members (group_id, display_name, member_code) values (g, 'A dos abonos', 'ta' || substr(md5(random()::text), 1, 8)) returning id into m1;
  insert into payment_group_members (group_id, display_name, member_code) values (g, 'B en revisión', 'tb' || substr(md5(random()::text), 1, 8)) returning id into m2;
  insert into payment_group_members (group_id, display_name, member_code) values (g, 'C monedas', 'tc' || substr(md5(random()::text), 1, 8)) returning id into m3;

  insert into guest_submissions (organization_id, group_id, group_member_id, amount, currency, status) values
    (v_org, g, m1, 100, 'HNL', 'confirmed'), (v_org, g, m1, 100, 'HNL', 'confirmed'),
    (v_org, g, m2, 100, 'HNL', 'confirmed'), (v_org, g, m2, 900, 'HNL', 'pending'),
    (v_org, g, m3, 400, 'HNL', 'confirmed'), (v_org, g, m3, 25, 'USD', 'confirmed');

  -- 2. Pagos parciales
  select * into r from list_payment_group_members(g) where member_id = m1;
  assert r.pay_state = 'partial' and r.confirmed_amount = 200 and r.submissions_count = 2, 'A: dos abonos de L100 = parcial';
  select * into r from list_payment_group_members(g) where member_id = m2;
  assert r.pay_state = 'review' and r.confirmed_amount = 100 and r.review_amount = 900, 'B: L100 + L900 en revisión = en revisión';

  -- 3. Monedas mezcladas: L400 + US$25 quedan separados
  select * into r from list_payment_group_members(g) where member_id = m3;
  assert r.confirmed_amount = 400 and r.currency = 'HNL', 'C: solo suma lempiras';
  assert (r.other_currency->>'USD')::numeric = 25, 'C: US$25 aparte';
  assert r.pay_state = 'partial', 'C: L400 no cubre L1,000';

  -- 4. La moneda del grupo no cambia si ya hay pagos
  begin
    update payment_groups set currency = 'USD' where id = g;
    raise exception 'debía fallar';
  exception when others then
    assert sqlerrm like '%no se puede cambiar%', 'bloqueo de moneda: ' || sqlerrm;
  end;

  -- 5. Grupo en dólares: un pago en lempiras no lo completa
  insert into payment_groups (organization_id, name, link_code, period_type, default_expected_amount, currency)
  values (v_org, 'PRUEBA usd', 'test-' || substr(md5(random()::text), 1, 10), 'once', 1000, 'USD') returning id into g2;
  insert into payment_group_members (group_id, display_name, member_code) values (g2, 'D', 'td' || substr(md5(random()::text), 1, 8)) returning id into m1;
  insert into guest_submissions (organization_id, group_id, group_member_id, amount, currency, status) values (v_org, g2, m1, 1000, 'HNL', 'confirmed');
  select * into r from list_payment_group_members(g2) where member_id = m1;
  assert r.pay_state = 'missing' and r.confirmed_amount = 0 and (r.other_currency->>'HNL')::numeric = 1000, 'D: L1,000 no paga US$1,000';

  raise notice 'reglas de dinero: todas las pruebas pasaron';
end $$;

rollback;
