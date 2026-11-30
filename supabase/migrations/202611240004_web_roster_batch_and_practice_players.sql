begin;

-- Reuse the structured roster writer inside one transaction. Failed rows
-- roll back the entire approved preview.
create function public.web_import_roster(p_team_id uuid, p_expected_access_revision bigint, p_players jsonb)
returns void language plpgsql security definer set search_path=pg_catalog as $$
declare
  actor uuid := team_private.command_actor(p_team_id,p_expected_access_revision);
  player jsonb;
  access_revision bigint := p_expected_access_revision;
begin
  if not team_private.can_edit_web_roster(p_team_id,actor) then
    raise exception 'Coach or owner required' using errcode='42501';
  end if;
  if jsonb_typeof(p_players) is distinct from 'array' or jsonb_array_length(p_players) not between 1 and 40 then
    raise exception 'Expected 1 to 40 players' using errcode='22023';
  end if;
  for player in select value from jsonb_array_elements(p_players) loop
    perform team_private.web_require(player,array['id','first','last','number']);
    perform team_private.web_keys(player,array['id','first','last','number']);
    perform team_private.web_text(player->'id',36,true);
    perform team_private.web_text(player->'first',49,true);
    perform team_private.web_text(player->'last',50,true);
    perform team_private.web_text(player->'number',10,true);
    perform public.web_save_roster_player(p_team_id,(player->>'id')::uuid,null,access_revision,
      player->>'first',player->>'last',player->>'number',null);
    select t.access_revision into access_revision from public.teams t where t.id=p_team_id;
  end loop;
end $$;

create function public.web_add_practice_player(
  p_team_id uuid, p_session_id uuid, p_player_id uuid, p_expected_revision bigint, p_operation_id uuid
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  actor uuid;
  access_revision bigint;
  practice public.web_sessions;
  saved public.web_session_receipts;
  player public.roster_entries;
  prior jsonb;
  updated jsonb;
  roster jsonb;
  snapshot uuid;
  recorded_at timestamptz := clock_timestamp();
  result jsonb;
  fingerprint text := p_player_id::text || ':' || p_expected_revision::text;
begin
  select t.access_revision into access_revision from public.teams t where t.id=p_team_id for update;
  actor := team_private.command_actor(p_team_id,access_revision);
  if not team_private.has_capability(p_team_id,actor,'sessions.manage') then
    raise exception 'Practice management access required' using errcode='42501';
  end if;
  if p_operation_id is null or p_session_id is null or fingerprint is null then
    raise exception 'Practice player and revision required' using errcode='22023';
  end if;
  select * into practice from public.web_sessions where team_id=p_team_id and id=p_session_id for update;
  if not found or practice.kind <> 'practice' then raise exception 'Practice unavailable' using errcode='42501'; end if;
  select * into saved from public.web_session_receipts
    where team_id=p_team_id and actor_user_id=actor and operation_id=p_operation_id;
  if found then
    if saved.action <> 'add_player' or saved.session_id <> p_session_id or saved.payload_hash <> fingerprint then
      raise exception 'Practice request already used for different content' using errcode='PT409';
    end if;
    return saved.result;
  end if;
  if practice.status <> 'draft' or practice.revision <> p_expected_revision then
    raise exception 'Practice changed. Reopen it before adding a player.' using errcode='PT409';
  end if;
  select * into player from public.roster_entries where team_id=p_team_id and id=p_player_id and archived_at is null;
  if not found then raise exception 'Active roster entry unavailable' using errcode='42501'; end if;
  select document into strict prior from public.web_session_snapshots
    where team_id=p_team_id and session_id=p_session_id and id=practice.current_snapshot_id;
  roster := prior #> '{session,players}';
  if exists (select 1 from jsonb_array_elements(roster) entry where (entry->>'id')::uuid=p_player_id) then
    raise exception 'Player is already in this practice' using errcode='PT409';
  end if;
  roster := roster || jsonb_build_array(jsonb_build_object('id',player.id,'name',player.display_name,
    'number',player.jersey_number,'version',player.version));
  updated := jsonb_set(jsonb_set(prior,'{session,players}',roster),'{session,savedAt}',to_jsonb(recorded_at));
  -- Only this command can append the server-verified roster revision.
  perform team_private.web_document(p_team_id,p_session_id,'practice',updated,jsonb_set(prior,'{session,players}',roster));
  insert into public.web_session_snapshots(team_id,session_id,revision,author_user_id,document)
    values(p_team_id,p_session_id,practice.revision+1,actor,updated) returning id into snapshot;
  update public.web_sessions set revision=revision+1,current_snapshot_id=snapshot,updated_at=recorded_at where id=p_session_id;
  result := jsonb_build_object('session_id',p_session_id,'operation_id',p_operation_id,'revision',practice.revision+1);
  insert into public.web_session_receipts(team_id,actor_user_id,operation_id,session_id,action,payload_hash,result)
    values(p_team_id,actor,p_operation_id,p_session_id,'add_player',fingerprint,result);
  perform team_private.audit(p_team_id,actor,'web_session.add_player',practice.id);
  return result;
end $$;

create or replace function team_private.web_permission(p_team uuid,p_action text) returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select team_private.can_read(p_team) and case
 when p_action in ('create','assign','add_player') then team_private.has_capability(p_team,team_private.actor(),'sessions.manage')
 when p_action='spot_hoop_save' then team_private.has_capability(p_team,team_private.actor(),'sessions.record')
 when p_action in ('save','submit','request_edit') then team_private.has_capability(p_team,team_private.actor(),'sessions.record') or team_private.has_capability(p_team,team_private.actor(),'sessions.manage')
 when p_action='review' then team_private.has_capability(p_team,team_private.actor(),'sessions.review')
 when p_action='publish' then team_private.has_capability(p_team,team_private.actor(),'sessions.publish')
 when p_action='reopen' then team_private.has_capability(p_team,team_private.actor(),'sessions.reopen')
 when p_action in ('clock_set','clock_start','clock_stop') then team_private.has_capability(p_team,team_private.actor(),'sessions.clock') else false end
$$;

revoke all on function public.web_import_roster(uuid,bigint,jsonb),
  public.web_add_practice_player(uuid,uuid,uuid,bigint,uuid) from public,anon,authenticated;
grant execute on function public.web_import_roster(uuid,bigint,jsonb),
  public.web_add_practice_player(uuid,uuid,uuid,bigint,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
