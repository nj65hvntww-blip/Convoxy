-- CONVOXY starter schema for Supabase.
-- Run the whole file once in Supabase Dashboard -> SQL Editor.
-- This uses Supabase Auth for password hashing/session management; passwords are never stored in profiles.

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- Profiles
-- -----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique
    check (username ~ '^[a-z0-9_]{3,24}$'),
  avatar_url text,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
grant select on public.profiles to authenticated;
grant update (avatar_url, last_seen_at) on public.profiles to authenticated;

drop policy if exists "Signed-in users can view profiles" on public.profiles;
create policy "Signed-in users can view profiles"
  on public.profiles for select to authenticated
  using (true);

drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- Create a profile automatically whenever Supabase Auth creates an account.
-- The trigger function is isolated in a non-exposed schema and has a fixed search_path.
create schema if not exists private;
create or replace function private.convoxy_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_username text;
begin
  v_username := lower(coalesce(new.raw_user_meta_data ->> 'username', ''));
  if v_username !~ '^[a-z0-9_]{3,24}$' then
    raise exception 'Username must be 3-24 characters and use only letters, numbers, or underscores.';
  end if;

  insert into public.profiles (id, username, last_seen_at)
  values (new.id, v_username, now());

  return new;
end;
$function$;
revoke all on function private.convoxy_handle_new_user() from public, anon, authenticated;

drop trigger if exists convoxy_create_profile on auth.users;
create trigger convoxy_create_profile
after insert on auth.users
for each row execute function private.convoxy_handle_new_user();

-- -----------------------------------------------------------------------------
-- Friend requests and accepted friendships
-- -----------------------------------------------------------------------------
create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles(id) on delete cascade,
  addressee_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  constraint friendships_not_self check (requester_id <> addressee_id)
);

create unique index if not exists friendships_unique_pair
  on public.friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id));
create index if not exists friendships_requester_idx on public.friendships(requester_id, status);
create index if not exists friendships_addressee_idx on public.friendships(addressee_id, status);

alter table public.friendships enable row level security;
grant select, insert, delete on public.friendships to authenticated;
grant update (status) on public.friendships to authenticated;

drop policy if exists "Users can view their own friendships" on public.friendships;
create policy "Users can view their own friendships"
  on public.friendships for select to authenticated
  using ((select auth.uid()) = requester_id or (select auth.uid()) = addressee_id);

drop policy if exists "Users can send friend requests" on public.friendships;
create policy "Users can send friend requests"
  on public.friendships for insert to authenticated
  with check (
    (select auth.uid()) = requester_id
    and requester_id <> addressee_id
    and status = 'pending'
  );

drop policy if exists "Recipients can accept friend requests" on public.friendships;
create policy "Recipients can accept friend requests"
  on public.friendships for update to authenticated
  using ((select auth.uid()) = addressee_id and status = 'pending')
  with check ((select auth.uid()) = addressee_id and status = 'accepted');

drop policy if exists "Participants can remove friendships" on public.friendships;
create policy "Participants can remove friendships"
  on public.friendships for delete to authenticated
  using ((select auth.uid()) = requester_id or (select auth.uid()) = addressee_id);

-- -----------------------------------------------------------------------------
-- Direct messages
-- -----------------------------------------------------------------------------
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles(id) on delete cascade,
  receiver_id uuid not null references public.profiles(id) on delete cascade,
  content text not null check (char_length(content) between 1 and 4000),
  created_at timestamptz not null default now(),
  constraint messages_not_self check (sender_id <> receiver_id)
);

create index if not exists messages_conversation_idx
  on public.messages (sender_id, receiver_id, created_at desc);
create index if not exists messages_receiver_idx
  on public.messages (receiver_id, created_at desc);

alter table public.messages enable row level security;
grant select, insert on public.messages to authenticated;

drop policy if exists "Participants can read direct messages" on public.messages;
create policy "Participants can read direct messages"
  on public.messages for select to authenticated
  using ((select auth.uid()) = sender_id or (select auth.uid()) = receiver_id);

drop policy if exists "Users can message accepted friends" on public.messages;
create policy "Users can message accepted friends"
  on public.messages for insert to authenticated
  with check (
    (select auth.uid()) = sender_id
    and exists (
      select 1
      from public.friendships f
      where f.status = 'accepted'
        and (
          (f.requester_id = (select auth.uid()) and f.addressee_id = receiver_id)
          or
          (f.addressee_id = (select auth.uid()) and f.requester_id = receiver_id)
        )
    )
  );

-- -----------------------------------------------------------------------------
-- Private ephemeral WebRTC signalling channels.
-- SDP and ICE candidates are broadcast only to the two accepted friends and are
-- not inserted into a public application table. Disable public channel access
-- in Supabase Dashboard -> Realtime -> Settings for these policies to apply.
-- -----------------------------------------------------------------------------
drop policy if exists "CONVOXY friends can receive private call signals" on realtime.messages;
create policy "CONVOXY friends can receive private call signals"
  on realtime.messages for select to authenticated
  using (
    extension = 'broadcast'
    and realtime.topic() ~ '^convoxy:call:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (select auth.uid())::text in (
      split_part(realtime.topic(), ':', 3),
      split_part(realtime.topic(), ':', 4)
    )
    and exists (
      select 1
      from public.friendships f
      where f.status = 'accepted'
        and least(f.requester_id::text, f.addressee_id::text) = split_part(realtime.topic(), ':', 3)
        and greatest(f.requester_id::text, f.addressee_id::text) = split_part(realtime.topic(), ':', 4)
    )
  );

drop policy if exists "CONVOXY friends can send private call signals" on realtime.messages;
create policy "CONVOXY friends can send private call signals"
  on realtime.messages for insert to authenticated
  with check (
    extension = 'broadcast'
    and realtime.topic() ~ '^convoxy:call:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (select auth.uid())::text in (
      split_part(realtime.topic(), ':', 3),
      split_part(realtime.topic(), ':', 4)
    )
    and exists (
      select 1
      from public.friendships f
      where f.status = 'accepted'
        and least(f.requester_id::text, f.addressee_id::text) = split_part(realtime.topic(), ':', 3)
        and greatest(f.requester_id::text, f.addressee_id::text) = split_part(realtime.topic(), ':', 4)
    )
  );

-- -----------------------------------------------------------------------------
-- Avatar storage. Files are compressed by the web app to <= 24 MiB before upload.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 25000000, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Avatar owners can view own object" on storage.objects;
create policy "Avatar owners can view own object"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Avatar owners can upload" on storage.objects;
create policy "Avatar owners can upload"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Avatar owners can replace" on storage.objects;
create policy "Avatar owners can replace"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Avatar owners can delete" on storage.objects;
create policy "Avatar owners can delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- -----------------------------------------------------------------------------
-- Enable Supabase Realtime for tables used by the app (if the publication exists).
-- -----------------------------------------------------------------------------
do $publication$
declare
  v_table text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    execute 'create publication supabase_realtime';
  end if;
  foreach v_table in array array['profiles', 'friendships', 'messages'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end;
$publication$;
