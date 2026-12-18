-- 18-dic-2026 · Avisos al teléfono: las tablas tenían reglas (cada quien solo
-- sus filas) pero no el permiso base, así que activar las notificaciones
-- siempre fallaba con "permission denied" y nadie quedó registrado.
grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant select, insert, update, delete on public.push_device_tokens to authenticated;

-- Al actualizar un token, que no se pueda pasar a nombre de otra persona.
alter policy "update own device tokens" on public.push_device_tokens
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
