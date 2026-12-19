-- Mis pagos: categoría de cada carpeta (19-dic-2026).
alter table public.outgoing_folders add column if not exists category text not null default 'otro'
  check (category in ('salud', 'vivienda', 'educacion', 'servicios', 'plazos', 'otro'));
