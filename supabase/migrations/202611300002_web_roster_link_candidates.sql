create function public.web_roster_link_candidates(p_team_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare actor uuid := team_private.member_actor(p_team_id);
begin
  if not team_private.is_owner(p_team_id, actor) then
    raise exception 'Owner required' using errcode = '42501';
  end if;
  return jsonb_build_object('revision', (select access_revision from public.teams where id=p_team_id),
    'accounts', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', concat_ws(' ', r.first_name, r.last_name),
      'email', u.email) order by r.last_name, r.first_name, u.email), '[]'::jsonb)
      from public.team_memberships m join auth.users u on u.id=m.user_id
      left join public.web_join_requests r on r.team_id=m.team_id and r.user_id=m.user_id
      where m.team_id=p_team_id and m.status='active' and m.web_role='player' and u.id<>actor
      and u.email_confirmed_at is not null and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())
      and not exists(select 1 from public.team_player_accounts l where l.team_id=m.team_id and l.user_id=u.id)));
end $$;
revoke all on function public.web_roster_link_candidates(uuid) from public, anon;
grant execute on function public.web_roster_link_candidates(uuid) to authenticated;
