begin;

alter table team_private.web_announcements enable row level security;
alter table team_private.web_announcements
  add column revision bigint not null default 1,
  add column pinned boolean not null default false,
  add column withdrawn_at timestamptz,
  add column remind_on date;
alter table team_private.web_announcements add column post_fingerprint bytea;
update team_private.web_announcements set post_fingerprint=sha256(convert_to(jsonb_build_array(title,message)::text,'UTF8'));
alter table team_private.web_announcements alter column post_fingerprint set not null;

create or replace function public.web_post_announcement(p_team_id uuid,p_id uuid,p_title text,p_message text)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid := team_private.member_actor(p_team_id); fingerprint bytea;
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
  fingerprint := sha256(convert_to(jsonb_build_array(p_title,p_message)::text,'UTF8'));
  insert into team_private.web_announcements(team_id,id,author_id,title,message,post_fingerprint)
    values(p_team_id,p_id,actor,p_title,p_message,fingerprint) on conflict do nothing;
  if not found and not exists (
    select 1 from team_private.web_announcements where team_id=p_team_id and id=p_id
      and author_id=actor and post_fingerprint=fingerprint
  ) then
    raise exception 'This post ID already exists' using errcode='PT409';
  end if;
  return p_id;
end $$;

create table team_private.web_announcement_receipts (
  team_id uuid not null,
  post_id uuid not null,
  actor uuid not null references auth.users(id),
  operation_id uuid not null,
  fingerprint bytea not null,
  revision bigint not null,
  primary key (team_id, actor, operation_id),
  foreign key (team_id, post_id) references team_private.web_announcements(team_id,id)
);
alter table team_private.web_announcement_receipts enable row level security;
revoke all on team_private.web_announcement_receipts from public,anon,authenticated;

create or replace function public.web_announcements(p_team_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  actor uuid := team_private.member_actor(p_team_id);
  staff boolean := team_private.can_post_announcement(p_team_id,actor);
  owner boolean := team_private.is_owner(p_team_id,actor);
begin
  return jsonb_build_object('can_post',staff,'posts',(
    select coalesce(jsonb_agg(to_jsonb(p) order by p.pinned desc,p.posted_at desc,p.id desc),'[]'::jsonb)
    from (select id,title,message,posted_at,revision,pinned,remind_on,
        (staff and (owner or author_id=actor)) as can_edit
      from team_private.web_announcements
      where team_id=p_team_id and withdrawn_at is null
      order by pinned desc,posted_at desc,id desc limit 20) p
  ));
end $$;

create function public.web_announcement_change_receipt(p_team_id uuid,p_operation_id uuid)
returns bigint language plpgsql security definer set search_path=pg_catalog as $$
declare actor_id uuid := team_private.member_actor(p_team_id);
begin
  if not team_private.can_post_announcement(p_team_id,actor_id) then
    raise exception 'Staff access required' using errcode='42501';
  end if;
  return (select r.revision from team_private.web_announcement_receipts r
    where r.team_id=p_team_id and r.actor=actor_id and r.operation_id=p_operation_id);
end $$;

create function public.web_change_announcement(
  p_team_id uuid,p_post_id uuid,p_operation_id uuid,p_expected_revision bigint,p_action text,
  p_title text default null,p_message text default null,p_remind_on date default null
) returns bigint language plpgsql security definer set search_path=pg_catalog as $$
declare
  actor_id uuid;
  access_revision bigint;
  post team_private.web_announcements;
  previous team_private.web_announcement_receipts;
  fingerprint bytea;
begin
  select t.access_revision into access_revision from public.teams t where id=p_team_id for update;
  actor_id := team_private.command_actor(p_team_id,access_revision);
  if not team_private.can_post_announcement(p_team_id,actor_id) then
    raise exception 'Staff access required' using errcode='42501';
  end if;
  select * into post from team_private.web_announcements where team_id=p_team_id and id=p_post_id for update;
  if not found or (post.author_id<>actor_id and not team_private.is_owner(p_team_id,actor_id)) then
    raise exception 'Announcement access required' using errcode='42501';
  end if;
  if p_operation_id is null or p_expected_revision is null or
      coalesce(p_action,'') not in ('edit','pin','unpin','withdraw') then
    raise exception 'Announcement action and revision required' using errcode='22023';
  end if;
  p_title := regexp_replace(p_title,'^[[:space:]]+|[[:space:]]+$','','g');
  p_message := regexp_replace(p_message,'^[[:space:]]+|[[:space:]]+$','','g');
  if p_action='edit' and (p_title is null or length(p_title) not between 1 and 120 or
      p_message is null or length(p_message) not between 1 and 3000 or
      (p_remind_on is not null and (not isfinite(p_remind_on) or p_remind_on > current_date + 366))) then
    raise exception 'Enter a title and message and a valid reminder date' using errcode='22023';
  end if;
  fingerprint := sha256(convert_to(jsonb_build_array(p_post_id,p_expected_revision,p_action,p_title,p_message,p_remind_on)::text,'UTF8'));
  select * into previous from team_private.web_announcement_receipts
    where team_id=p_team_id and actor=actor_id and operation_id=p_operation_id;
  if found then
    if previous.fingerprint<>fingerprint then
      raise exception 'Announcement request already used for different content' using errcode='PT409';
    end if;
    return previous.revision;
  end if;
  if post.withdrawn_at is not null or post.revision<>p_expected_revision then
    raise exception 'Announcement changed. Refresh it before trying again.' using errcode='PT409';
  end if;
  if p_action='pin' and not post.pinned and (
    select count(*) from team_private.web_announcements
    where team_id=p_team_id and pinned and withdrawn_at is null
  )>=5 then raise exception 'Unpin an announcement before pinning another' using errcode='22023'; end if;
  update team_private.web_announcements set
    revision=revision+1,
    title=case when p_action='edit' then p_title else title end,
    message=case when p_action='edit' then p_message else message end,
    remind_on=case when p_action='edit' then p_remind_on else remind_on end,
    pinned=case when p_action in ('pin','unpin') then p_action='pin' else pinned end,
    withdrawn_at=case when p_action='withdraw' then clock_timestamp() else withdrawn_at end
    where team_id=p_team_id and id=p_post_id returning revision into post.revision;
  insert into team_private.web_announcement_receipts(team_id,post_id,actor,operation_id,fingerprint,revision)
    values(p_team_id,p_post_id,actor_id,p_operation_id,fingerprint,post.revision);
  perform team_private.audit(p_team_id,actor_id,'web_announcement.'||p_action,p_post_id);
  return post.revision;
end $$;

revoke all on function public.web_change_announcement(uuid,uuid,uuid,bigint,text,text,text,date),
  public.web_announcement_change_receipt(uuid,uuid) from public,anon,authenticated;
grant execute on function public.web_change_announcement(uuid,uuid,uuid,bigint,text,text,text,date),
  public.web_announcement_change_receipt(uuid,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
