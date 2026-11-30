begin;

-- The owner-selected preset is authoritative. Requested signup roles and
-- individually delegated capabilities do not grant web roster editing.
alter table public.team_memberships
  add column web_role text check (web_role in ('player', 'manager', 'coach'));

with recent as (
  select team_id, target_id, action,
    dense_rank() over (partition by team_id, target_id order by recorded_at desc) as recency
  from public.team_audit_events
  where action in ('team.preset.player', 'team.preset.manager', 'team.preset.coach')
), confirmed as (
  select team_id, target_id, split_part(min(action), '.', 3) as role
  from recent where recency = 1
  group by team_id, target_id having count(distinct action) = 1
)
update public.team_memberships m set web_role = c.role
from confirmed c where c.team_id = m.team_id and c.target_id = m.user_id;

do $$
declare
  definition text := pg_get_functiondef('public.team_apply_staff_preset(uuid,uuid,text,bigint)'::regprocedure);
  marker text := 'perform team_private.audit(p_team_id,a,''team.preset.''||p_role,p_user_id);';
begin
  if position(marker in definition) = 0 then raise exception 'Unexpected role preset definition'; end if;
  execute replace(definition, marker,
    'update public.team_memberships set web_role=p_role where team_id=p_team_id and user_id=p_user_id;' || chr(10) || marker);
end $$;

create function team_private.can_edit_web_roster(p_team uuid, p_actor uuid)
returns boolean language sql stable security definer set search_path = pg_catalog as $$
  select team_private.is_active(p_team, p_actor) and (
    team_private.is_owner(p_team, p_actor) or exists (
      select 1 from public.team_memberships
      where team_id = p_team and user_id = p_actor and web_role = 'coach'
    )
  )
$$;
revoke all on function team_private.can_edit_web_roster(uuid,uuid) from public, anon, authenticated;

-- The directory keeps current structured names and at most one small JPEG per
-- player. Historic stat and capture snapshots keep their original display names.
create table team_private.web_roster_profiles (
  team_id uuid not null,
  roster_id uuid not null,
  first_name text not null check (length(first_name) between 1 and 49),
  last_name text not null check (length(last_name) between 1 and 50),
  photo_jpeg bytea check (octet_length(photo_jpeg) <= 49152),
  primary key (team_id, roster_id),
  foreign key (team_id, roster_id) references public.roster_entries(team_id, id)
);
alter table team_private.web_roster_profiles enable row level security;
revoke all on team_private.web_roster_profiles from public, anon, authenticated;

-- The legacy endpoints must not bypass the coach/owner restriction. The old
-- one-field writer can't edit a structured profile without leaving stale names.
do $$
declare
  signature regprocedure;
  definition text;
  marker text := 'not team_private.has_capability(p_team_id,v_actor,''roster.manage'')';
  validation text := 'if p_display_name is null';
begin
  foreach signature in array array[
    'public.team_save_roster(uuid,text,text,bigint,uuid,bigint)'::regprocedure,
    'public.team_archive_roster(uuid,uuid,bigint,bigint)'::regprocedure
  ] loop
    definition := pg_get_functiondef(signature);
    if position(marker in definition) = 0 then raise exception 'Unexpected legacy roster guard'; end if;
    if signature = 'public.team_save_roster(uuid,text,text,bigint,uuid,bigint)'::regprocedure then
      definition := replace(definition, marker, 'not team_private.is_owner(p_team_id,v_actor)');
      if position(validation in definition) = 0 then raise exception 'Unexpected legacy roster validation'; end if;
      definition := replace(definition, validation,
        'if exists(select 1 from team_private.web_roster_profiles where team_id=p_team_id and roster_id=p_roster_id) then raise exception ''Edit this player from the web roster'' using errcode=''PT409''; end if;' || chr(10) || validation);
    else
      definition := replace(definition, marker, 'not team_private.can_edit_web_roster(p_team_id,v_actor)');
    end if;
    execute definition;
  end loop;
end $$;

create function public.web_roster(p_team_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare a uuid := team_private.actor();
begin
  if a is null or not team_private.is_active(p_team_id,a) then
    raise exception 'Active membership required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'can_edit', team_private.can_edit_web_roster(p_team_id,a),
    'players', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'display_name', r.display_name, 'number', r.jersey_number,
      'version', r.version, 'first_name', p.first_name, 'last_name', p.last_name,
      'photo', translate(encode(p.photo_jpeg, 'base64'), chr(10), '')
    ) order by r.display_name, r.id), '[]'::jsonb)
    from public.roster_entries r
    left join team_private.web_roster_profiles p on p.team_id = r.team_id and p.roster_id = r.id
    where r.team_id = p_team_id and r.archived_at is null)
  );
end $$;

create function public.web_save_roster_player(
  p_team_id uuid, p_roster_id uuid, p_expected_version bigint,
  p_expected_access_revision bigint, p_first_name text, p_last_name text,
  p_jersey_number text, p_photo text default null
) returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  a uuid := team_private.command_actor(p_team_id,p_expected_access_revision);
  first_name_clean text := btrim(p_first_name);
  last_name_clean text := btrim(p_last_name);
  number_clean text := btrim(p_jersey_number);
  photo_bytes bytea;
begin
  if not team_private.can_edit_web_roster(p_team_id,a) then
    raise exception 'Coach or owner required' using errcode = '42501';
  end if;
  if p_roster_id is null or first_name_clean is null or last_name_clean is null
    or length(first_name_clean) not between 1 and 49 or length(last_name_clean) not between 1 and 50
    or first_name_clean ~ '[[:cntrl:]]' or last_name_clean ~ '[[:cntrl:]]'
    or number_clean is null or number_clean !~ '^[0-9]{1,10}$' then
    raise exception 'First name, last name and jersey number required' using errcode = '22023';
  end if;
  if p_photo is not null then
    if length(p_photo) > 65536 or length(p_photo) % 4 <> 0 or p_photo !~ '^[A-Za-z0-9+/]+={0,2}$' then
      raise exception 'Invalid roster photo' using errcode = '22023';
    end if;
    photo_bytes := decode(p_photo,'base64');
    if octet_length(photo_bytes) < 5 or octet_length(photo_bytes) > 49152
      or substring(photo_bytes from 1 for 3) <> decode('ffd8ff','hex')
      or substring(photo_bytes from octet_length(photo_bytes)-1 for 2) <> decode('ffd9','hex') then
      raise exception 'Invalid roster photo' using errcode = '22023';
    end if;
  end if;

  if p_expected_version is null then
    insert into public.roster_entries(id, team_id, display_name, jersey_number)
    values(p_roster_id, p_team_id, first_name_clean || ' ' || last_name_clean, number_clean)
    on conflict (id) do nothing;
  else
    update public.roster_entries set display_name = first_name_clean || ' ' || last_name_clean,
      jersey_number = number_clean, version = version + 1
    where id = p_roster_id and team_id = p_team_id and archived_at is null and version = p_expected_version;
  end if;
  if not found then raise exception 'Roster changed; refresh before saving' using errcode = 'PT409'; end if;

  insert into team_private.web_roster_profiles(team_id, roster_id, first_name, last_name, photo_jpeg)
  values(p_team_id, p_roster_id, first_name_clean, last_name_clean, photo_bytes)
  on conflict (team_id, roster_id) do update
    set first_name = excluded.first_name, last_name = excluded.last_name, photo_jpeg = excluded.photo_jpeg;
  perform team_private.audit(p_team_id, a,
    case when p_expected_version is null then 'roster.added' else 'roster.edited' end, p_roster_id);
  perform team_private.advance_access_revision(p_team_id);
  return p_roster_id;
end $$;

revoke all on function public.web_roster(uuid),
  public.web_save_roster_player(uuid,uuid,bigint,bigint,text,text,text,text) from public, anon, authenticated;
grant execute on function public.web_roster(uuid),
  public.web_save_roster_player(uuid,uuid,bigint,bigint,text,text,text,text) to authenticated;
commit;
