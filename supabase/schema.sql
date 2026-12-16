-- Run this once in your Supabase SQL Editor (https://supabase.com/dashboard -> SQL Editor)

create table if not exists public.tb_users (
  id text primary key,
  email text not null,
  name text not null,
  avatar_url text,
  provider text not null default 'google',
  created_at bigint not null
);

create table if not exists public.tb_rooms (
  code text primary key,
  owner_id text references public.tb_users(id) on delete set null,
  title text not null default 'Untitled Lesson',
  file_name text,
  storage_path text,
  file_version integer not null default 0,
  total_pages integer not null default 0,
  current_page integer not null default 1,
  strokes_json jsonb not null default '{}'::jsonb,
  canvas_settings_json jsonb not null default '{"pattern":"grid","spacing":32,"boardColor":"auto","docScale":0.85,"layoutMode":"continuous"}'::jsonb,
  created_at bigint not null,
  updated_at bigint not null
);

create index if not exists idx_tb_rooms_owner_updated
  on public.tb_rooms(owner_id, updated_at desc);

create table if not exists public.tb_library_items (
  id text primary key,
  owner_id text not null references public.tb_users(id) on delete cascade,
  name text not null,
  kind text not null,
  mime_type text not null,
  size_bytes integer not null,
  total_pages integer not null default 1,
  storage_path text not null,
  created_at bigint not null
);

create index if not exists idx_tb_library_owner_created
  on public.tb_library_items(owner_id, created_at desc);

-- Create private storage bucket for PDFs, converted PPTX, and images
insert into storage.buckets (id, name, public)
values ('teachboard-files', 'teachboard-files', false)
on conflict (id) do nothing;

-- Server uses service-role key (bypasses RLS). Anon/authenticated get nothing.
alter table public.tb_users enable row level security;
alter table public.tb_rooms enable row level security;
alter table public.tb_library_items enable row level security;
revoke all on public.tb_users, public.tb_rooms, public.tb_library_items from anon, authenticated;
