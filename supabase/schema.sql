-- =========================================================================
-- SQL Mastery: optional live group progress (Supabase / any PostgreSQL 13+)
-- Run once in the Supabase SQL editor. Then put the project URL and the
-- "anon public" key in assets/js/config.js.
--
-- The table is locked (row level security, no policies). Visitors can only
-- call the three functions below:
--   sqlm_save(code, name, group, bits, solved)  create/update your row
--   sqlm_load(code)                             read your own row
--   sqlm_group(group)                           everyone in a group
-- Your public id is derived from your private access code, and a hash of the
-- code is stored, so nobody can overwrite someone else's row.
-- =========================================================================

create table if not exists public.sqlm_progress (
  id          text primary key,
  key_hash    text not null,
  name        text not null default '' check (length(name) <= 40),
  grp         text not null default '' check (length(grp) <= 40),
  bits        text not null default '' check (length(bits) <= 200),
  solved      int  not null default 0 check (solved between 0 and 1000),
  updated_at  timestamptz not null default now()
);
create index if not exists sqlm_progress_grp on public.sqlm_progress (grp) where grp <> '';

alter table public.sqlm_progress enable row level security;   -- no policies = no direct access
revoke all on public.sqlm_progress from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on public.sqlm_progress from anon, authenticated';
  end if;
end $$;

-- public id = first 8 hex chars of sha256(code), same as the website computes
create or replace function public.sqlm_id(p_code text) returns text
language sql immutable as $$
  select upper(substr(encode(sha256(convert_to(upper(trim(p_code)), 'UTF8')), 'hex'), 1, 8))
$$;

create or replace function public.sqlm_key(p_code text) returns text
language sql immutable as $$
  select encode(sha256(convert_to(upper(trim(p_code)) || ':sqlm-key', 'UTF8')), 'hex')
$$;

create or replace function public.sqlm_save(p_code text, p_name text, p_grp text, p_bits text, p_solved int)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_id  text := sqlm_id(p_code);
  v_key text := sqlm_key(p_code);
begin
  if upper(trim(p_code)) !~ '^SQLM(-[0-9A-Z]{4}){3}$' then
    raise exception 'invalid access code';
  end if;
  insert into sqlm_progress as p (id, key_hash, name, grp, bits, solved, updated_at)
  values (v_id, v_key, left(coalesce(trim(p_name), ''), 40), lower(left(coalesce(trim(p_grp), ''), 40)),
          left(coalesce(p_bits, ''), 200), greatest(0, least(coalesce(p_solved, 0), 1000)), now())
  on conflict (id) do update
     set name = excluded.name, grp = excluded.grp, bits = excluded.bits,
         solved = excluded.solved, updated_at = now()
   where p.key_hash = excluded.key_hash;
  if not found then
    raise exception 'access code does not match this id';
  end if;
  return v_id;
end $$;

create or replace function public.sqlm_load(p_code text)
returns table (id text, name text, grp text, bits text, solved int, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.grp, p.bits, p.solved, p.updated_at
  from sqlm_progress p
  where p.id = sqlm_id(p_code) and p.key_hash = sqlm_key(p_code)
$$;

create or replace function public.sqlm_group(p_grp text)
returns table (id text, name text, bits text, solved int, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.bits, p.solved, p.updated_at
  from sqlm_progress p
  where p.grp = lower(trim(p_grp)) and p.grp <> ''
  order by p.solved desc, p.updated_at
  limit 200
$$;

revoke all on function public.sqlm_save(text, text, text, text, int) from public;
revoke all on function public.sqlm_load(text) from public;
revoke all on function public.sqlm_group(text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'grant execute on function public.sqlm_save(text, text, text, text, int) to anon, authenticated';
    execute 'grant execute on function public.sqlm_load(text) to anon, authenticated';
    execute 'grant execute on function public.sqlm_group(text) to anon, authenticated';
  end if;
end $$;
