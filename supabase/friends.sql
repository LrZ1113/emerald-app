-- EMERALD 用戶 ID、朋友與朋友動態。先執行過 setup.sql，再把這份整份貼到 SQL Editor 執行；重複執行不會動到資料。
-- 這些表都不能直接讀寫，只能透過下面的函式，而且每個函式只處理登入者自己的事。

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  handle text not null unique check (handle ~ '^[a-z0-9_]{4,20}$'),
  name text not null check (char_length(name) between 1 and 30),
  avatar text check (char_length(avatar) <= 500 and avatar ~ '^https://lh3\.googleusercontent\.com/[A-Za-z0-9_=/.-]+$'),
  created_at timestamptz not null default now()
);

-- 每一對朋友只有一列；asked 是送出邀請的人，ok 是對方已接受
create table if not exists private.friends (
  lo uuid not null references private.profiles (user_id) on delete cascade,
  hi uuid not null references private.profiles (user_id) on delete cascade,
  asked uuid not null,
  ok boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (lo, hi),
  check (lo < hi and asked in (lo, hi))
);
create index if not exists friends_hi on private.friends (hi);

-- 用來限制查詢 ID 的次數，只留一小時
create table if not exists private.tries (
  user_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default clock_timestamp()
);
create index if not exists tries_user on private.tries (user_id, at);

-- 使用者自己按下「分享給朋友」的內容，是另外存的一份圖，和備份用的 states、photos 無關
create table if not exists private.posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references private.profiles (user_id) on delete cascade,
  kind text not null check (kind in ('day', 'week', 'month', 'gold', 'silver', 'rose')),
  key text not null check (key ~ case when kind in ('day', 'week') then '^\d{4}-\d\d-\d\d$' else '^\d{4}-\d\d$' end),
  txt text not null default '' check (char_length(txt) <= 200),
  img text not null check (octet_length(img) <= 200000 and img ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$'),
  at timestamptz not null default clock_timestamp(),
  unique (user_id, kind, key)
);
create index if not exists posts_at on private.posts (user_id, at desc);

alter table private.posts enable row level security;
alter table private.profiles enable row level security;
alter table private.friends enable row level security;
alter table private.tries enable row level security;
revoke all on all tables in schema private from public, anon, authenticated;

-- 每人每小時最多 40 次；超過就回傳 false
create or replace function private.allow() returns boolean
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  perform pg_advisory_xact_lock(hashtextextended(me::text, 7));
  delete from private.tries where user_id = me and at < now() - interval '1 hour';
  if (select count(*) from private.tries where user_id = me) >= 40 then return false; end if;
  insert into private.tries (user_id) values (me);
  return true;
end $$;

create or replace function private.clean(h text) returns text
language sql immutable set search_path = '' as $$ select lower(ltrim(btrim(coalesce(h, '')), '@')) $$;

-- 我和某人的關係：none、self、friend、sent（我送出）、received（等我回答）
create or replace function private.rel(me uuid, other uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when me = other then 'self' else coalesce(
    (select case when f.ok then 'friend' when f.asked = me then 'sent' else 'received' end
     from private.friends f where f.lo = least(me, other) and f.hi = greatest(me, other)), 'none') end
$$;

-- 我的 ID；第一次呼叫時自動產生一個
create or replace function public.my_profile() returns json
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); m jsonb; p private.profiles; h text; a text;
begin
  if me is null then raise exception 'login required'; end if;
  select * into p from private.profiles where user_id = me;
  if not found then
    select raw_user_meta_data into m from auth.users where id = me;
    a := m ->> 'avatar_url';
    if a !~ '^https://lh3\.googleusercontent\.com/[A-Za-z0-9_=/.-]+$' or char_length(a) > 500 then a := null; end if;
    for i in 1..20 loop
      -- 不含容易看錯的 0 o 1 l i
      select string_agg(substr('abcdefghjkmnpqrstuvwxyz23456789', 1 + floor(random() * 31)::int, 1), '') into h from generate_series(1, 8);
      insert into private.profiles (user_id, handle, name, avatar)
      values (me, h, coalesce(nullif(left(btrim(regexp_replace(coalesce(m ->> 'full_name', m ->> 'name', ''), '[[:cntrl:]]', '', 'g')), 30), ''), 'EMERALD'), a)
      on conflict do nothing;
      select * into p from private.profiles where user_id = me;
      exit when found;
    end loop;
  end if;
  return json_build_object('id', p.handle, 'name', p.name, 'avatar', p.avatar);
end $$;

-- 改 ID 或顯示名稱；沒給的就不改
create or replace function public.set_profile(new_id text default null, new_name text default null) returns json
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); h text := private.clean(new_id); n text := btrim(regexp_replace(coalesce(new_name, ''), '[[:cntrl:]]', '', 'g'));
begin
  perform public.my_profile();
  if new_name is not null then
    if char_length(n) not between 1 and 30 then return json_build_object('error', 'bad_name'); end if;
  end if;
  if new_id is not null then
    if h !~ '^[a-z0-9_]{4,20}$' then return json_build_object('error', 'bad_id'); end if;
    if h ~ '(emerald|admin|official|support)' then return json_build_object('error', 'taken'); end if;
    if not private.allow() then return json_build_object('error', 'too_many'); end if;
    begin
      update private.profiles set handle = h where user_id = me;
    exception when unique_violation then return json_build_object('error', 'taken');
    end;
  end if;
  if new_name is not null then update private.profiles set name = n where user_id = me; end if;
  return public.my_profile();
end $$;

-- 用完整 ID 找人；不能模糊搜尋
create or replace function public.find_user(friend_id text) returns json
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); p private.profiles;
begin
  perform public.my_profile();
  if not private.allow() then return json_build_object('error', 'too_many'); end if;
  select * into p from private.profiles where handle = private.clean(friend_id);
  if not found then return json_build_object('error', 'not_found'); end if;
  return json_build_object('id', p.handle, 'name', p.name, 'avatar', p.avatar, 'state', private.rel(me, p.user_id));
end $$;

-- 送出邀請；對方已經邀請我時，直接成為朋友
create or replace function public.ask_friend(friend_id text) returns json
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); p private.profiles;
begin
  perform public.my_profile();
  if not private.allow() then return json_build_object('error', 'too_many'); end if;
  select * into p from private.profiles where handle = private.clean(friend_id);
  if not found then return json_build_object('error', 'not_found'); end if;
  if p.user_id = me then return json_build_object('error', 'self'); end if;
  if (select count(*) from private.friends where asked = me and not ok and me in (lo, hi)) >= 50 then return json_build_object('error', 'full'); end if;
  insert into private.friends as f (lo, hi, asked) values (least(me, p.user_id), greatest(me, p.user_id), me)
  on conflict (lo, hi) do update set ok = true where not f.ok and f.asked <> me;
  return json_build_object('id', p.handle, 'name', p.name, 'avatar', p.avatar, 'state', private.rel(me, p.user_id));
end $$;

-- 回答別人給我的邀請
create or replace function public.answer_friend(friend_id text, accept boolean) returns json
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); o uuid; n int;
begin
  if me is null then raise exception 'login required'; end if;
  select user_id into o from private.profiles where handle = private.clean(friend_id);
  if accept then
    update private.friends set ok = true where lo = least(me, o) and hi = greatest(me, o) and asked = o and not ok;
  else
    delete from private.friends where lo = least(me, o) and hi = greatest(me, o) and asked = o and not ok;
  end if;
  get diagnostics n = row_count;
  if n = 0 then return json_build_object('error', 'not_found'); end if;
  return json_build_object('state', private.rel(me, o));
end $$;

-- 刪除朋友，或收回自己送出的邀請
create or replace function public.remove_friend(friend_id text) returns json
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); o uuid; n int;
begin
  if me is null then raise exception 'login required'; end if;
  select user_id into o from private.profiles where handle = private.clean(friend_id);
  delete from private.friends where lo = least(me, o) and hi = greatest(me, o) and (ok or asked = me);
  get diagnostics n = row_count;
  if n = 0 then return json_build_object('error', 'not_found'); end if;
  return json_build_object('state', 'none');
end $$;

-- 我的朋友、我送出的和等我回答的邀請
create or replace function public.my_friends() returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object('id', p.handle, 'name', p.name, 'avatar', p.avatar, 'state', private.rel(auth.uid(), p.user_id)) order by p.name, p.handle), '[]'::json)
  from private.friends f join private.profiles p on p.user_id = case when f.lo = auth.uid() then f.hi else f.lo end
  where auth.uid() in (f.lo, f.hi)
$$;

-- 分享給朋友。同一個方塊或同一段回顧再分享一次，會換掉舊的，時間不變
create or replace function public.share_post(kind text, key text, img text, txt text default '') returns json
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); p uuid;
begin
  perform public.my_profile();
  perform pg_advisory_xact_lock(hashtextextended(me::text, 8));
  if not exists (select 1 from private.posts o where o.user_id = me and o.kind = $1 and o.key = $2) then
    if (select count(*) from private.posts o where o.user_id = me) >= 100 then return json_build_object('error', 'posts_full'); end if;
    if (select count(*) from private.posts o where o.user_id = me and o.at > now() - interval '1 day') >= 20 then return json_build_object('error', 'too_many'); end if;
  end if;
  begin
    insert into private.posts as o (user_id, kind, key, img, txt) values (me, $1, $2, $3, btrim(coalesce($4, '')))
    on conflict on constraint posts_user_id_kind_key_key do update set img = excluded.img, txt = excluded.txt
    returning o.id into p;
  exception when check_violation or not_null_violation then return json_build_object('error', 'bad_post');
  end;
  return json_build_object('post', p);
end $$;

-- 收回自己分享的
create or replace function public.unshare_post(post uuid) returns json
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.posts where id = post and user_id = auth.uid();
  if not found then return json_build_object('error', 'not_found'); end if;
  return json_build_object('post', post);
end $$;

-- 只有本人和互為朋友的人看得到
create or replace function private.sees(me uuid, owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$ select coalesce(private.rel(me, owner) in ('self', 'friend'), false) $$;

-- 動態，由新到舊，不含圖片；before 放上一段最後一則的 at，friend_id 只看一個人的（也可以是自己）
create or replace function public.feed(before timestamptz default null, friend_id text default null) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object('post', x.id, 'kind', x.kind, 'key', x.key, 'txt', x.txt, 'at', x.at,
    'id', x.handle, 'name', x.name, 'avatar', x.avatar, 'mine', x.user_id = auth.uid()) order by x.at desc), '[]'::json)
  from (
    select o.id, o.user_id, o.kind, o.key, o.txt, o.at, p.handle, p.name, p.avatar
    from (
      select auth.uid() as u
      union select case when f.lo = auth.uid() then f.hi else f.lo end from private.friends f where f.ok and auth.uid() in (f.lo, f.hi)
    ) w
    join private.profiles p on p.user_id = w.u
    join private.posts o on o.user_id = w.u
    where (before is null or o.at < before) and (friend_id is null or p.handle = private.clean(friend_id))
    order by o.at desc limit 20
  ) x
$$;

-- 一則動態的圖片，滑到才讀
create or replace function public.post_image(post uuid) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce((select json_build_object('img', o.img) from private.posts o where o.id = post and private.sees(auth.uid(), o.user_id)), json_build_object('error', 'not_found'))
$$;

revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.my_profile(), public.set_profile(text, text), public.find_user(text), public.ask_friend(text),
  public.answer_friend(text, boolean), public.remove_friend(text), public.my_friends(),
  public.share_post(text, text, text, text), public.unshare_post(uuid), public.feed(timestamptz, text), public.post_image(uuid) from public, anon;
grant execute on function public.my_profile(), public.set_profile(text, text), public.find_user(text), public.ask_friend(text),
  public.answer_friend(text, boolean), public.remove_friend(text), public.my_friends(),
  public.share_post(text, text, text, text), public.unshare_post(uuid), public.feed(timestamptz, text), public.post_image(uuid) to authenticated;

notify pgrst, 'reload schema';
