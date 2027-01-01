-- Moving guest data into a new account now needs proof of owning the guest session.
-- While still signed in as the guest, the browser gets a one-time token. After signing in
-- to the new account it hands the token back, and the server works out both user IDs itself.

-- The old function trusted whatever user IDs the caller sent.
drop function if exists public.migrate_anonymous_sessions(uuid, uuid);

create table public.guest_claims (
  guest_id uuid primary key references auth.users(id) on delete cascade,
  token_hash bytea not null unique,
  expires_at timestamptz not null
);

-- No policies and no grants: only the two functions below can touch this table.
alter table public.guest_claims enable row level security;
revoke all on public.guest_claims from public, anon, authenticated;

create function public.create_guest_claim()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := gen_random_uuid()::text || gen_random_uuid()::text;
begin
  if not exists (
    select 1 from auth.users where id = auth.uid() and is_anonymous
  ) then
    raise exception 'Only a guest can create a claim' using errcode = '42501';
  end if;

  insert into public.guest_claims (guest_id, token_hash, expires_at)
  values (auth.uid(), sha256(convert_to(v_token, 'UTF8')), now() + interval '1 hour')
  on conflict (guest_id) do update
    set token_hash = excluded.token_hash, expires_at = excluded.expires_at;

  return v_token;
end;
$$;

create function public.claim_guest_data(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_guest_id uuid;
begin
  if not exists (
    select 1 from auth.users where id = auth.uid() and not is_anonymous
  ) then
    raise exception 'Sign in to an account first' using errcode = '42501';
  end if;

  -- Deleting the row makes the token single use.
  delete from public.guest_claims
  where token_hash = sha256(convert_to(p_token, 'UTF8')) and expires_at > now()
  returning guest_id into v_guest_id;

  if v_guest_id is null then
    raise exception 'Invalid or expired claim' using errcode = '42501';
  end if;

  update public.sessions set user_id = auth.uid() where user_id = v_guest_id;
  update public.custom_questions set user_id = auth.uid() where user_id = v_guest_id;
end;
$$;

-- Postgres lets everyone run new functions by default, so remove that first.
revoke all on function public.create_guest_claim() from public, anon;
revoke all on function public.claim_guest_data(text) from public, anon;
grant execute on function public.create_guest_claim() to authenticated;
grant execute on function public.claim_guest_data(text) to authenticated;
