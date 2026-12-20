-- Si los últimos 4 dígitos de la cuenta destino coinciden con UNA sola cuenta
-- activa de la empresa, el banco mostrado es el de esa cuenta (no el que adivina la IA).
create or replace function public.cotejo_bank_from_account(p_org uuid, p_last4 text)
returns text language sql stable security definer set search_path = public as $$
  select min(a.bank) from receiving_accounts a
  where a.organization_id = p_org and a.active and p_last4 is not null and a.last4 = p_last4
  having count(*) = 1
$$;
revoke all on function public.cotejo_bank_from_account(uuid, text) from public, anon, authenticated;

create or replace function public.trg_guest_bank_from_account()
returns trigger language plpgsql security definer set search_path = public as $$
declare v text;
begin
  v := cotejo_bank_from_account(new.organization_id, new.detected_account_last4);
  if v is not null then new.detected_bank := v; end if;
  return new;
end $$;

create or replace function public.trg_record_bank_from_account()
returns trigger language plpgsql security definer set search_path = public as $$
declare v text;
begin
  v := cotejo_bank_from_account(new.organization_id, new.account_last4);
  if v is not null then new.bank := v; end if;
  return new;
end $$;

drop trigger if exists guest_bank_from_account on public.guest_submissions;
create trigger guest_bank_from_account before insert or update of detected_account_last4, detected_bank
  on public.guest_submissions for each row execute function public.trg_guest_bank_from_account();

drop trigger if exists record_bank_from_account on public.payment_records;
create trigger record_bank_from_account before insert or update of account_last4, bank
  on public.payment_records for each row execute function public.trg_record_bank_from_account();

update public.guest_submissions g set detected_bank = detected_bank
where detected_account_last4 is not null
  and cotejo_bank_from_account(g.organization_id, g.detected_account_last4) is not null
  and coalesce(lower(g.detected_bank), '') <> lower(cotejo_bank_from_account(g.organization_id, g.detected_account_last4));

update public.payment_records p set bank = bank
where account_last4 is not null
  and cotejo_bank_from_account(p.organization_id, p.account_last4) is not null
  and coalesce(lower(p.bank), '') <> lower(cotejo_bank_from_account(p.organization_id, p.account_last4));
