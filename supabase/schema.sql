-- ============================================================
-- Forja Studio — Supabase Schema & RLS Policies
-- Execute este arquivo no SQL Editor do seu projeto Supabase.
-- ============================================================

-- Extensão para UUID
create extension if not exists "pgcrypto";

-- 1. Tabela de perfis (vinculada ao auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now()
);

-- Cria perfil automaticamente ao cadastrar novo usuário
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 2. Tabela de projetos DAW
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Sem título',
  bpm integer not null default 128 check (bpm between 40 and 240),
  time_signature jsonb not null default '{"numerator": 4, "denominator": 4}'::jsonb,
  swing numeric(4, 3) not null default 0.000 check (swing >= 0 and swing <= 0.65),
  state_json jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_projects_user_updated
  on public.projects (user_id, updated_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_projects_updated_at on public.projects;
create trigger trg_projects_updated_at
  before update on public.projects
  for each row execute function public.set_updated_at();

-- 3. Tabela de assets de áudio (uploads, gerações Gemini/Lyria e exportações)
create table if not exists public.audio_assets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  source text not null check (source in ('upload', 'gemini_ai', 'export')),
  storage_path text not null,
  mime_type text not null default 'audio/mpeg',
  duration_sec numeric(10, 2),
  bpm integer,
  prompt_used text,
  created_at timestamptz not null default now()
);

create index if not exists idx_audio_assets_user_created
  on public.audio_assets (user_id, created_at desc);

-- ============================================================
-- Row Level Security (RLS)
-- ============================================================
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.audio_assets enable row level security;

-- Profiles
create policy "profiles_select_own"
  on public.profiles for select
  using (auth.uid() = id);

create policy "profiles_update_own"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

create policy "profiles_insert_own"
  on public.profiles for insert
  with check (auth.uid() = id);

-- Projects
create policy "projects_select_own"
  on public.projects for select
  using (auth.uid() = user_id);

create policy "projects_insert_own"
  on public.projects for insert
  with check (auth.uid() = user_id);

create policy "projects_update_own"
  on public.projects for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "projects_delete_own"
  on public.projects for delete
  using (auth.uid() = user_id);

-- Audio Assets
create policy "audio_assets_select_own"
  on public.audio_assets for select
  using (auth.uid() = user_id);

create policy "audio_assets_insert_own"
  on public.audio_assets for insert
  with check (auth.uid() = user_id);

create policy "audio_assets_update_own"
  on public.audio_assets for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "audio_assets_delete_own"
  on public.audio_assets for delete
  using (auth.uid() = user_id);

-- ============================================================
-- Storage Bucket privado: studio-audio
-- Prefixos obrigatórios: {user_id}/{arquivo}
-- ============================================================
insert into storage.buckets (id, name, public)
values ('studio-audio', 'studio-audio', false)
on conflict (id) do nothing;

create policy "studio_audio_select_own"
  on storage.objects for select
  using (
    bucket_id = 'studio-audio'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "studio_audio_insert_own"
  on storage.objects for insert
  with check (
    bucket_id = 'studio-audio'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "studio_audio_update_own"
  on storage.objects for update
  using (
    bucket_id = 'studio-audio'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "studio_audio_delete_own"
  on storage.objects for delete
  using (
    bucket_id = 'studio-audio'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
