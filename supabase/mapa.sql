-- =====================================================================
--  Fichas · Ordem Paranormal — MAPA (névoa, tokens e pontos de interesse)
--  Rode este arquivo no SQL Editor do Supabase DEPOIS do schema.sql e do
--  rodadas.sql. Pode rodar de novo sem problema. Usa o mesmo PIN de mestre.
--
--  map_state.pub   → o que os jogadores veem: só o mapa ativo, só as áreas
--                    reveladas e só os pontos de interesse visíveis
--  map_secret.doc  → tudo do mestre (todos os mapas, áreas com nome, notas)
--  map_images      → a imagem de cada mapa (separada pra não pesar o resto)
--  map_tokens      → posição de cada token; token escondido não chega
--                    no navegador dos jogadores (RLS)
-- =====================================================================

create table if not exists public.map_state (
  id         integer primary key check (id = 1),
  pub        jsonb not null default '{"active":null}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists public.map_secret (
  id  integer primary key check (id = 1),
  doc jsonb not null default '{"active":null,"maps":{}}'::jsonb
);
insert into public.map_state (id) values (1) on conflict (id) do nothing;
insert into public.map_secret (id) values (1) on conflict (id) do nothing;

create table if not exists public.map_images (
  id         text primary key check (id ~ '^[a-z0-9-]{1,40}$'),
  img        text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.map_tokens (
  map_id     text not null check (map_id ~ '^[a-z0-9-]{1,40}$'),
  id         text not null check (id ~ '^(pc|npc):[a-z0-9-]{1,48}$'),
  x          real not null default 0,
  y          real not null default 0,
  hidden     boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (map_id, id)
);

alter table public.map_state  enable row level security;
alter table public.map_secret enable row level security;
alter table public.map_images enable row level security;
alter table public.map_tokens enable row level security;

drop policy if exists "mapa publico" on public.map_state;
create policy "mapa publico" on public.map_state for select to anon, authenticated using (true);
drop policy if exists "imagens dos mapas" on public.map_images;
create policy "imagens dos mapas" on public.map_images for select to anon, authenticated using (true);
drop policy if exists "tokens visiveis" on public.map_tokens;
create policy "tokens visiveis" on public.map_tokens for select to anon, authenticated using (not hidden);
-- map_secret: sem policy = fechada.
grant select on public.map_state, public.map_images, public.map_tokens to anon, authenticated;

-- ---------------------------------------------------------------------
-- Funções do mestre
-- ---------------------------------------------------------------------
create or replace function public.map_master(p_pin text)
returns jsonb
language plpgsql stable security definer
set search_path = public, extensions
as $$
begin
  if not public._is_master(p_pin) then raise exception 'pin_invalido'; end if;
  return jsonb_build_object(
    'doc', coalesce((select doc from map_secret where id = 1), '{"active":null,"maps":{}}'::jsonb),
    'tokens', coalesce((select jsonb_agg(jsonb_build_object('map_id', map_id, 'id', id, 'x', x, 'y', y, 'hidden', hidden))
                        from map_tokens), '[]'::jsonb)
  );
end $$;

create or replace function public.map_save(p_pin text, p_doc jsonb, p_pub jsonb)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if not public._is_master(p_pin) then raise exception 'pin_invalido'; end if;
  if pg_column_size(p_doc) > 400000 or pg_column_size(p_pub) > 400000 then raise exception 'muito_grande'; end if;
  update map_secret set doc = coalesce(p_doc, '{"active":null,"maps":{}}'::jsonb) where id = 1;
  update map_state  set pub = coalesce(p_pub, '{"active":null}'::jsonb), updated_at = now() where id = 1;
end $$;

create or replace function public.map_image_save(p_pin text, p_id text, p_img text)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if not public._is_master(p_pin) then raise exception 'pin_invalido'; end if;
  if p_id is null or p_id !~ '^[a-z0-9-]{1,40}$' then raise exception 'slug_invalido'; end if;
  if p_img is null or length(p_img) > 6000000 or p_img !~ '^data:image/(jpeg|png|webp);base64,' then raise exception 'muito_grande'; end if;
  insert into map_images (id, img, updated_at) values (p_id, p_img, now())
  on conflict (id) do update set img = excluded.img, updated_at = now();
end $$;

-- apaga a imagem e os tokens de um mapa
create or replace function public.map_delete(p_pin text, p_id text)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if not public._is_master(p_pin) then raise exception 'pin_invalido'; end if;
  delete from map_images where id = p_id;
  delete from map_tokens where map_id = p_id;
end $$;

create or replace function public.map_token_set(p_pin text, p_map text, p_id text, p_x real, p_y real, p_hidden boolean)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if not public._is_master(p_pin) then raise exception 'pin_invalido'; end if;
  insert into map_tokens (map_id, id, x, y, hidden, updated_at)
    values (p_map, p_id, coalesce(p_x, 0), coalesce(p_y, 0), coalesce(p_hidden, false), now())
  on conflict (map_id, id) do update
    set x = excluded.x, y = excluded.y, hidden = excluded.hidden, updated_at = now();
end $$;

create or replace function public.map_token_del(p_pin text, p_map text, p_id text)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if not public._is_master(p_pin) then raise exception 'pin_invalido'; end if;
  delete from map_tokens where map_id = p_map and id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- Jogador move o PRÓPRIO token (com o PIN da ficha). Só se o token já
-- estiver no mapa e não estiver escondido.
-- ---------------------------------------------------------------------
create or replace function public.map_token_move(p_slug text, p_pin text, p_map text, p_x real, p_y real)
returns void
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if public._role(p_slug, p_pin) is null then raise exception 'pin_invalido'; end if;
  update map_tokens set x = p_x, y = p_y, updated_at = now()
   where map_id = p_map and id = 'pc:' || p_slug and not hidden;
end $$;

grant execute on function
  public.map_master(text),
  public.map_save(text, jsonb, jsonb),
  public.map_image_save(text, text, text),
  public.map_delete(text, text),
  public.map_token_set(text, text, text, real, real, boolean),
  public.map_token_del(text, text, text),
  public.map_token_move(text, text, text, real, real)
to anon, authenticated;

-- ---------------------------------------------------------------------
-- Tempo real
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['map_state', 'map_tokens'] loop
      if not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;
