# TeamStats for Rutgers Prep Basketball

[Open TeamStats](https://rps-teamstats.pages.dev/) on your iPad or computer. Sign in to read the latest team announcement, check today’s practice plan, or look up a player’s shooting stats.

## Join the team

Choose **Create account**. Enter your first and last name, email address, and password. Choose **Player**, **Coach**, or **Manager**, then open the verification email. The team owner approves your role before you can see team records.

If you’re a player, the owner can link your account to your roster entry. You can then open **Stats → My stats** to see your own numbers or choose **Team stats** to see how your teammates did.

For step-by-step iPad instructions, open the [player guide](docs/team-member-guide.md), [coach guide](docs/team-coach-guide.md), or [manager guide](docs/team-manager-guide.md).

## Where to go

| Section | What you can do |
| --- | --- |
| **Announcements** | Read the latest post when you sign in. Coaches and managers can post a change for the team. |
| **Games** | Pick a game to see the box score and shot chart. During a game, staff use the **Box score stats** and **Shot chart** assignments to record from the sideline. |
| **Practices** | Pick a date to see the activities. Coaches and managers can plan practice, log what the team did, and record makes and misses at each hoop during **12 minute shooting** or **25 minute shooting**. Open the practice report for shooting percentages and player charts. |
| **Stats** | Compare per-game averages and totals. The player table starts with the leader in points + rebounds + assists (PRA). Choose a column to sort by another stat. Follow a player’s points across games, or choose a different stat on the trend chart. |
| **Roster** | Look up a teammate’s name and jersey number. Coaches and the owner can add players, edit their details, and attach a profile photo. |

## Read a shooting chart

For a game, open **Stats → Game stats** and filter the chart by shot type or outcome. To see how you shot at practice, open **Stats → My stats → Practice shot charts**. Choose a shooting drill and a practice date, or choose **All shooting drills** and **All practice dates** to see your combined attempts.

Coaches and the owner can use **Download stats (CSV)** to take game, season, or individual player numbers into a spreadsheet.

## Development

The [web app](web/README.md) contains the current browser client. [Supabase](supabase/) holds database migrations and server functions.

With Node.js 22.12 or later, run these commands from the repository root:

```sh
npm ci --prefix web --ignore-scripts
npm --prefix web run dev
```

See the [web development guide](web/README.md) for configuration and tests. This public source snapshot contains no team database or deployment configuration for a live release.
