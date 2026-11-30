begin;

-- Serialize with existing session saves and access revocations. Only the
-- activity name crosses the trust boundary; the server builds the observation.
create function public.web_append_practice_activity(
  p_team_id uuid, p_session_id uuid, p_command_id uuid, p_name text
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid;
  access_revision bigint;
  practice public.web_sessions;
  receipt public.web_session_receipts;
  name text := btrim(p_name, E' \t\r\n');
  fingerprint text;
  prior jsonb;
  updated jsonb;
  observation jsonb;
  snapshot uuid;
  result jsonb;
  recorded_at timestamptz;
begin
  select t.access_revision into access_revision from public.teams t where id = p_team_id for update;
  actor := team_private.command_actor(p_team_id, access_revision);
  if not team_private.has_capability(p_team_id, actor, 'sessions.manage') then
    raise exception 'Practice management access required' using errcode = '42501';
  end if;
  if p_command_id is null or p_session_id is null or name is null or length(name) not between 1 and 100 then
    raise exception 'Enter an activity name of 1 to 100 characters' using errcode = '22023';
  end if;

  select * into practice from public.web_sessions where team_id = p_team_id and id = p_session_id for update;
  if not found or practice.kind <> 'practice' then
    raise exception 'Practice unavailable' using errcode = '42501';
  end if;
  fingerprint := encode(sha256(convert_to(name, 'UTF8')), 'hex');
  select * into receipt from public.web_session_receipts
    where team_id = p_team_id and actor_user_id = actor and operation_id = p_command_id;
  if found then
    if receipt.action <> 'append_activity' or receipt.session_id <> practice.id or receipt.payload_hash <> fingerprint then
      raise exception 'Activity request already used for different content' using errcode = 'PT409';
    end if;
    return receipt.result;
  end if;
  if practice.status <> 'draft' then
    raise exception 'Only an open practice can record activities' using errcode = 'PT409';
  end if;

  select document into strict prior from public.web_session_snapshots
    where team_id = p_team_id and session_id = practice.id and id = practice.current_snapshot_id;
  if exists (select 1 from jsonb_array_elements(prior #> '{session,observations}') o
             where (o->>'id')::uuid = p_command_id) then
    raise exception 'Activity identity already in use' using errcode = 'PT409';
  end if;
  recorded_at := clock_timestamp();
  observation := jsonb_build_object(
    'id', p_command_id, 'at', recorded_at, 'playerID', null, 'values', '{}'::jsonb, 'note', name,
    'template', jsonb_build_object('id', '92b0e320-f0e6-44c9-bd56-f9b5e27daa05', 'version', 1,
      'name', 'Practice activity', 'kind', 'note', 'definition', 'Activity completed during this practice.')
  );
  updated := jsonb_set(prior, '{session,observations}', (prior #> '{session,observations}') || jsonb_build_array(observation));
  updated := jsonb_set(updated, '{session,savedAt}', to_jsonb(recorded_at));
  perform team_private.web_document(p_team_id, practice.id, practice.kind, updated, prior);

  insert into public.web_session_snapshots(team_id, session_id, revision, author_user_id, document)
    values (p_team_id, practice.id, practice.revision + 1, actor, updated) returning id into snapshot;
  update public.web_sessions set revision = revision + 1, current_snapshot_id = snapshot, updated_at = recorded_at
    where id = practice.id;
  result := jsonb_build_object('session_id', practice.id, 'operation_id', p_command_id, 'revision', practice.revision + 1);
  insert into public.web_session_receipts(team_id, actor_user_id, operation_id, session_id, action, payload_hash, result)
    values (p_team_id, actor, p_command_id, practice.id, 'append_activity', fingerprint, result);
  perform team_private.audit(p_team_id, actor, 'web_session.append_activity', practice.id);
  return result;
end $$;
revoke all on function public.web_append_practice_activity(uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.web_append_practice_activity(uuid,uuid,uuid,text) to authenticated;
commit;
