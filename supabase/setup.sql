-- EMERALD 帳號與雲端備份。在 Supabase 的 SQL Editor 整份貼上執行一次，重複執行也不會動到資料。
-- 每個人只能讀寫自己的資料；沒登入的人什麼都讀不到。

create table if not exists public.states (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  rev integer not null default 1,
  data jsonb not null check (octet_length(data::text) < 3000000),
  updated_at timestamptz not null default now()
);

create table if not exists public.photos (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id text not null check (id ~ '^\d{4}-\d\d_(gold|silver|rose)_[0-9a-z]{4,40}$'),
  img text not null check (img like 'data:image/jpeg;base64,%' and octet_length(img) < 700000),
  primary key (user_id, id)
);

alter table public.states enable row level security;
alter table public.photos enable row level security;

revoke all on public.states, public.photos from anon, authenticated;
grant select, insert, update, delete on public.states to authenticated;
grant select, insert, delete on public.photos to authenticated;

drop policy if exists "own state" on public.states;
create policy "own state" on public.states for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "own photos" on public.photos;
create policy "own photos" on public.photos for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 刪除自己的帳號；上面兩張表的資料會跟著刪掉
create or replace function public.delete_account() returns void
language sql security definer set search_path = '' as $$
  delete from auth.users where id = (select auth.uid());
$$;
revoke all on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;
