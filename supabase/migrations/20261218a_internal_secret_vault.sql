-- 18-dic-2026 · Auditoría de seguridad, fase 1.
-- La clave interna (x-internal-secret) ya no está escrita en el código:
-- se guardó en el baúl de Supabase con el nombre 'internal_webhook_secret'
-- (se cargó aparte, por SQL, para que el valor no quede en este archivo).

create or replace function public.internal_webhook_secret()
returns text language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'internal_webhook_secret' limit 1
$$;
revoke all on function public.internal_webhook_secret() from public, anon, authenticated;

create or replace function public.request_notification_email(p_notification_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_secret text := public.internal_webhook_secret();
begin
  if v_secret is null then return; end if;
  perform net.http_post(
    url := 'https://leprvnyswebmuohvvabd.supabase.co/functions/v1/send-notification-email',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-secret', v_secret),
    body := jsonb_build_object('notification_id', p_notification_id)
  );
exception when others then null;
end; $$;

create or replace function public.request_push_notification()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_secret text := public.internal_webhook_secret();
begin
  if v_secret is null then return new; end if;
  perform net.http_post(
    url := 'https://leprvnyswebmuohvvabd.supabase.co/functions/v1/send-push-notification',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-secret', v_secret),
    body := jsonb_build_object('notification_id', new.id)
  );
  return new;
exception when others then return new;
end; $$;

create or replace function public.request_shopify_delivery()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_secret text := public.internal_webhook_secret();
begin
  if v_secret is null then return new; end if;
  perform net.http_post(
    url := 'https://leprvnyswebmuohvvabd.supabase.co/functions/v1/shopify-delivery',
    headers := jsonb_build_object('Content-Type','application/json','x-internal-secret', v_secret),
    body := jsonb_build_object('delivery_id', new.id)
  );
  return new;
exception when others then return new;
end $$;

create or replace function public.request_shopify_sync()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_secret text := public.internal_webhook_secret();
begin
  if v_secret is null then return new; end if;
  perform net.http_post(
    url := 'https://leprvnyswebmuohvvabd.supabase.co/functions/v1/shopify-sync',
    headers := jsonb_build_object('Content-Type','application/json','x-internal-secret', v_secret),
    body := jsonb_build_object('submission_id', new.id)
  );
  return new;
exception when others then return new;
end; $$;

-- Solo la base las usa (disparadores y recordatorios); nadie de fuera.
revoke execute on function public.request_notification_email(uuid) from public, anon, authenticated;
revoke execute on function public.record_reference_pattern(text, text) from public, anon, authenticated;
revoke execute on function public.request_push_notification() from public, anon, authenticated;
revoke execute on function public.request_shopify_delivery() from public, anon, authenticated;
revoke execute on function public.request_shopify_sync() from public, anon, authenticated;
