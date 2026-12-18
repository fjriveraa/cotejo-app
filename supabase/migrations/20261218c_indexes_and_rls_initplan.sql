-- 18-dic-2026 · Fase 5 de la auditoría: rendimiento de la base.
-- 1) Índice en cada llave foránea de una sola columna que no lo tenía (51).
--    Acelera los filtros por empresa, grupo, persona y los borrados en cascada.
-- 2) En las reglas de acceso (RLS), auth.uid() pasa a (select auth.uid()):
--    Postgres lo calcula una vez por consulta en vez de una vez por fila.
--    Las reglas dicen exactamente lo mismo.

do $$
declare r record;
begin
  for r in
    select c.conrelid::regclass as tbl, a.attname as col
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and n.nspname = 'public' and array_length(c.conkey, 1) = 1
      and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])
  loop
    execute format('create index if not exists %I on %s (%I)',
      left('idx_' || replace(r.tbl::text, 'public.', '') || '_' || r.col, 63), r.tbl, r.col);
  end loop;
end $$;

do $$
declare
  r record; q text; w text; stmt text;
begin
  for r in select schemaname, tablename, policyname, qual, with_check from pg_policies where schemaname = 'public'
  loop
    q := r.qual; w := r.with_check;
    if q is not null then
      q := replace(q, '( SELECT auth.uid() AS uid)', '§U§');
      q := regexp_replace(q, 'auth\.(uid|jwt|role)\(\)', '(select auth.\1())', 'g');
      q := replace(q, '§U§', '( SELECT auth.uid() AS uid)');
    end if;
    if w is not null then
      w := replace(w, '( SELECT auth.uid() AS uid)', '§U§');
      w := regexp_replace(w, 'auth\.(uid|jwt|role)\(\)', '(select auth.\1())', 'g');
      w := replace(w, '§U§', '( SELECT auth.uid() AS uid)');
    end if;
    if q is distinct from r.qual or w is distinct from r.with_check then
      stmt := format('alter policy %I on %I.%I', r.policyname, r.schemaname, r.tablename);
      if q is distinct from r.qual then stmt := stmt || ' using (' || q || ')'; end if;
      if w is distinct from r.with_check then stmt := stmt || ' with check (' || w || ')'; end if;
      execute stmt;
    end if;
  end loop;
end $$;
