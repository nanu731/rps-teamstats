begin;

-- Both decisions succeed together, including when a second applicant claims
-- the same roster entry while the owner's approval screen is open.
create function public.web_approve_linked_player(
  p_team_id uuid, p_request_id uuid, p_expected_revision bigint,
  p_expected_access_revision bigint, p_confirm_identity boolean,
  p_role text, p_approve boolean, p_player_id uuid
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  decision jsonb;
begin
  if p_role is distinct from 'player' or p_approve is distinct from true
     or p_player_id is null then
    raise exception 'Choose a player approval and roster entry' using errcode='22023';
  end if;
  decision := public.web_review_join_request(p_team_id,p_request_id,p_expected_revision,
    p_expected_access_revision,p_confirm_identity,p_role,p_approve);
  if not exists (select 1 from public.team_memberships where team_id=p_team_id
    and user_id=(decision->>'user_id')::uuid and web_role='player' and status='active') then
    raise exception 'Active player role required' using errcode='42501';
  end if;
  perform public.team_link_player_account(p_team_id,(decision->>'user_id')::uuid,p_player_id,
    (select access_revision from public.teams where id=p_team_id));
  return decision;
end $$;
revoke all on function public.web_approve_linked_player(uuid,uuid,bigint,bigint,boolean,text,boolean,uuid) from public, anon;
grant execute on function public.web_approve_linked_player(uuid,uuid,bigint,bigint,boolean,text,boolean,uuid) to authenticated;
commit;
