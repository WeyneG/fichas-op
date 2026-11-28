-- =====================================================================
--  Fichas · Ordem Paranormal — ESCUDO DO MESTRE
--  Rode este arquivo no SQL Editor do Supabase DEPOIS do schema.sql e do
--  rodadas.sql. Pode rodar de novo sem problema. Usa o mesmo PIN de mestre.
--
--  master_items → coisas só do mestre: bestiário, pistas e roteiro
--                 (sem policy = ninguém lê direto; só pelas funções)
--  tv_show      → pista que o mestre está mostrando na TV agora (pública)
-- =====================================================================

create table if not exists public.master_items (
  kind       text not null check (kind in ('bestiario', 'pista', 'roteiro')),
  id         text not null check (id ~ '^[a-z0-9-]{1,40}$'),
  sort       integer not null default 0,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (kind, id)
);

create table if not exists public.tv_show (
  id         integer primary key check (id = 1),
  data       jsonb not null default '{"on":false}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into public.tv_show (id) values (1) on conflict (id) do nothing;

-- Pistas que o mestre mandou pra ficha de cada jogador (só o dono e o mestre leem)
create table if not exists public.character_inbox (
  slug       text not null references public.characters(slug) on delete cascade,
  id         text not null check (id ~ '^[a-z0-9-]{1,40}$'),
  data       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (slug, id)
);

alter table public.character_inbox enable row level security;
alter table public.master_items enable row level security;
alter table public.tv_show      enable row level security;

drop policy if exists "tv publica" on public.tv_show;
create policy "tv publica" on public.tv_show for select to anon, authenticated using (true);
grant select on public.tv_show to anon, authenticated;
-- master_items: sem policy = fechada.

create or replace function public.master_items_list(p_pin text, p_kind text)
returns jsonb
language plpgsql stable security definer
set search_path = public, extensions
as $$
begin
  if not public._is_master(p_pin) then raise exception 'pin_invalido'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'sort', sort, 'data', data) order by sort, id)
                   from master_items where kind = p_kind), '[]'::jsonb);
end $$;

create or replace function public.master_item_save(p_pin text, p_kind text, p_id text, p_sort integer, p_data jsonb)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if not public._is_master(p_pin) then raise exception 'pin_invalido'; end if;
  if pg_column_size(p_data) > 3000000 then raise exception 'muito_grande'; end if;
  insert into master_items (kind, id, sort, data, updated_at)
    values (p_kind, p_id, coalesce(p_sort, 0), coalesce(p_data, '{}'::jsonb), now())
  on conflict (kind, id) do update set sort = excluded.sort, data = excluded.data, updated_at = now();
end $$;

create or replace function public.master_item_del(p_pin text, p_kind text, p_id text)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if not public._is_master(p_pin) then raise exception 'pin_invalido'; end if;
  delete from master_items where kind = p_kind and id = p_id;
end $$;

create or replace function public.tv_show_set(p_pin text, p_data jsonb)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if not public._is_master(p_pin) then raise exception 'pin_invalido'; end if;
  if pg_column_size(p_data) > 3000000 then raise exception 'muito_grande'; end if;
  update tv_show set data = coalesce(p_data, '{"on":false}'::jsonb), updated_at = now() where id = 1;
end $$;

create or replace function public.inbox_list(p_slug text, p_pin text)
returns jsonb
language plpgsql stable security definer
set search_path = public, extensions
as $$
begin
  if public._role(p_slug, p_pin) is null then raise exception 'pin_invalido'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'data', data, 'at', created_at) order by created_at desc)
                   from character_inbox where slug = p_slug), '[]'::jsonb);
end $$;

create or replace function public.inbox_add(p_pin text, p_slug text, p_id text, p_data jsonb)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if not public._is_master(p_pin) then raise exception 'pin_invalido'; end if;
  if pg_column_size(p_data) > 1500000 then raise exception 'muito_grande'; end if;
  insert into character_inbox (slug, id, data) values (p_slug, p_id, coalesce(p_data, '{}'::jsonb))
  on conflict (slug, id) do update set data = excluded.data;
end $$;

create or replace function public.inbox_del(p_slug text, p_pin text, p_id text)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if public._role(p_slug, p_pin) is null then raise exception 'pin_invalido'; end if;
  delete from character_inbox where slug = p_slug and id = p_id;
end $$;

grant execute on function
  public.inbox_list(text, text),
  public.inbox_add(text, text, text, jsonb),
  public.inbox_del(text, text, text),
  public.master_items_list(text, text),
  public.master_item_save(text, text, text, integer, jsonb),
  public.master_item_del(text, text, text),
  public.tv_show_set(text, jsonb)
to anon, authenticated;

-- Tempo real (TV mostrar/esconder pista)
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tv_show') then
    alter publication supabase_realtime add table public.tv_show;
  end if;
end $$;
