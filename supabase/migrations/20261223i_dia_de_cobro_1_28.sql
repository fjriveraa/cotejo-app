-- Auditoría M06: el día de cobro mensual es del 1 al 28, igual que la pantalla.
-- Así todos los meses (también febrero) tienen esa fecha y no hay vencimientos
-- que se corran solos. Hoy ningún grupo usa un día mayor a 28.
alter table public.payment_groups drop constraint if exists payment_groups_due_day_check;
do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'public.payment_groups'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%due_day%' loop
    execute format('alter table public.payment_groups drop constraint %I', c);
  end loop;
end $$;
alter table public.payment_groups add constraint payment_groups_due_day_check check (due_day is null or (due_day >= 1 and due_day <= 28));
