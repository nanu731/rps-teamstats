begin;

-- Keep the membership directory private. The link itself confirms whether
-- the signed-in account currently has the Player role on this team.
create or replace function team_private.player_account_visible(t uuid,u uuid)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select team_private.can_read(t) and (
   team_private.is_owner(t,team_private.actor()) or (
     u=team_private.actor() and exists (
       select 1 from public.team_memberships m
       where m.team_id=t and m.user_id=u and m.status='active' and m.web_role='player'
     )
   )
 )
$$;

commit;
