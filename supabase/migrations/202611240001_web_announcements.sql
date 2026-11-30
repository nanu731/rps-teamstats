begin;

create table team_private.web_announcements (
  team_id uuid not null references public.teams(id),
  id uuid not null,
  author_id uuid not null references auth.users(id),
  title text not null check (length(title) between 1 and 120),
  message text not null check (length(message) between 1 and 3000),
  posted_at timestamptz not null default clock_timestamp(),
  primary key (team_id, id)
);
create index on team_private.web_announcements(team_id, posted_at desc, id desc);
revoke all on team_private.web_announcements from public, anon, authenticated;

create function team_private.can_post_announcement(p_team uuid, p_actor uuid)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select team_private.is_owner(p_team,p_actor) or exists (
    select 1 from public.team_memberships where team_id=p_team and user_id=p_actor
      and status='active' and web_role in ('manager','coach')
  )
$$;

create function public.web_announcements(p_team_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid := team_private.member_actor(p_team_id);
begin
  return jsonb_build_object('can_post',team_private.can_post_announcement(p_team_id,actor),
    'posts', (select coalesce(jsonb_agg(to_jsonb(p) order by p.posted_at desc,p.id desc),'[]'::jsonb)
      from (select id,title,message,posted_at from team_private.web_announcements
            where team_id=p_team_id order by posted_at desc,id desc limit 20) p));
end $$;

create function public.web_post_announcement(p_team_id uuid,p_id uuid,p_title text,p_message text)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid := team_private.member_actor(p_team_id);
begin
  if not team_private.can_post_announcement(p_team_id,actor) then
    raise exception 'Staff access required' using errcode='42501';
  end if;
  p_title := regexp_replace(p_title,'^[[:space:]]+|[[:space:]]+$','','g');
  p_message := regexp_replace(p_message,'^[[:space:]]+|[[:space:]]+$','','g');
  if p_id is null or p_title is null or length(p_title) not between 1 and 120 or
      p_message is null or length(p_message) not between 1 and 3000 then
    raise exception 'Enter a title and message' using errcode='22023';
  end if;

  insert into team_private.web_announcements(team_id,id,author_id,title,message)
    values (p_team_id,p_id,actor,p_title,p_message) on conflict do nothing;
  if not found and not exists (
    select 1 from team_private.web_announcements where team_id=p_team_id and id=p_id
      and author_id=actor and title=p_title and message=p_message
  ) then
    raise exception 'This post ID already exists' using errcode='PT409';
  end if;
  return p_id;
end $$;

revoke all on function team_private.can_post_announcement(uuid,uuid) from public,anon,authenticated;
revoke all on function public.web_announcements(uuid),public.web_post_announcement(uuid,uuid,text,text) from public,anon;
grant execute on function public.web_announcements(uuid),public.web_post_announcement(uuid,uuid,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
