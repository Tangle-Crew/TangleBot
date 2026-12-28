![Tangle Crew Banner](assets/images/TCBanner.png)

# Tanglebot

A Discord bot built for the **Tangle Crew** clan in [Old School RuneScape](https://oldschool.runescape.com/).

> **This bot was built with the assistance of [Claude](https://claude.ai/) by Anthropic — an AI coding assistant that helped design, write, debug, and iterate on all of the features described below.**

---

## Tangle Crew

| | |
|---|---|
| **Discord** | [https://discord.gg/tanglecrew](https://discord.gg/tanglecrew) |
| **Wise Old Man** | [wiseoldman.net/groups/12447](https://wiseoldman.net/groups/12447) |
| **OSRS Clan Finder** | [https://osrsclanfinder.com/clans/tangle-crew](https://osrsclanfinder.com/clans/tangle-crew) |

---

## Commands

| Command | What it does | Who can use it |
|---|---|---|
| [`/spinwheel`](#-spinwheel--prize-wheel) | Animated prize wheel that picks random winners | Coordinator |
| [`/bank`](#-bank--clan-bank) | The clan bank: donations, buy-ins, payouts, expenses, event pots and proof; updates the donation leaderboard and tier roles | Coordinator (`adjust`, `void`: Templar) |
| [`/pethighscore`](#-pethighscore--pet-high-scores) | Logs pets, posts the leaderboard, manages the Pet Master role | Templar (`new`: Owner) |
| [`/refreshboards`](#-refreshboards--refresh-leaderboards) | Reposts both leaderboards from the database | Templar |
| [`/lfg-roles`](#-lfg-roles--activity-ping-roles) | Opt in/out of activity ping roles | Everyone |
| [`/lfg-post`](#-lfg-post--looking-for-group) | Creates an LFG group post in the forum | Everyone |
| [`/submission`](#-submission--proof-submission-help) | Proof formats, latest accepted proof, intake URL | Everyone (URL subcommands: Manage Server) |
| [`/channelmap`](#-channelmap--channel-id-for-the-web-panel) | Shows a channel's ID for the web panel | Manage Server |
| [`/weeklycomp`](#-weeklycomp--discord-event--wise-old-man-competitions) | Creates a Discord event plus WOM competitions | Templar |
| [`/weeklycompstats`](#-weeklycompstats--competition-leaderboard) | Standings for the running WOM competitions | Everyone |
| [`/weeklyannounce`](#-weeklyannounce--weekly-winners-and-announcements) | Schedules the weekly winners and announcements post for 5 minutes after the next competition ends | Templar |
| [`/stalemembers`](#-stalemembers--inactive-clan-members) | Lists WOM group members who were inactive or gained too little XP over a number of months | Templar (posts in the admin log) |
| [`/quietmembers`](#-quietmembers--members-who-joined-and-never-interacted) | Lists members who joined and have not sent a message, joined voice or run a command | Templar (posts in the admin log) |
| [`/activitybackfill`](#-activitybackfill--past-activity-one-time) | One-time backfill of past activity, off unless switched on | Owner |
| [`/honeypot`](#honeypot-channel-trap) | Test mode for the honeypot trap | Owner or Templar |
| [`/dbstatus`](#-dbstatus--database-status) | Database connection, migrations, health monitor and row counts | Owner |
| [`/logs`](#-logs--recent-bot-logs) | Recent entries from the bot's log files | Logs |

Every staff command needs the role it checks: if that role's ID is unset, the command isn't loaded.

---

### 🎡 `/spinwheel` — Prize Wheel

Spins an animated wheel and picks one or more random winners, for giveaways, loot splits, event prizes, or picking an activity.

| Option | Required | Description |
|--------|----------|-------------|
| `entries` | Yes | Comma-separated names or numeric ranges, e.g. `Alice,Bob,Carol`, `1-10`, or `Alice,1-5,Bob`. 2–50 entries after ranges expand. |
| `title` | No | Label on the wheel (default `Wheel Spin`) |
| `winners` | No | Winners to pick, 1–10 and fewer than the number of entries (default 1) |
| `message` | No | Win message, with `{winner}` as a placeholder (default `Winner is {winner}`) |
| `shuffle` | No | Shuffle the entries before spinning (default false) |
| `ping` | No | `@here` or `@everyone` when the winner is announced |

Ranges count either way (`5-1` counts down). Labels longer than 16 characters are cut short on the wheel.

**Requires** `COORDINATOR_ROLE_ID`.

<details>
<summary><strong>How it works</strong></summary>

1. The bot posts a GIF of the wheel spinning and easing to a stop on the first winner.
2. When the GIF finishes, it edits the message to show the winner(s) and every entry.
3. If `ping` was set, it sends the ping as a separate message, since edits don't notify.

</details>

---

### 🏦 `/bank` — Clan Bank

Records every GP movement in or out of the clan bank in PostgreSQL (see [Database](#database)): donations, event buy-ins, other income, payouts, expenses and adjustments. It keeps a running balance, totals for each event pot, and proof images. Donations also go on the donation leaderboard and give the stacking tier roles (Zenyte / Onyx / Dragonstone / Diamond / Ruby). Entries are never edited or deleted: a wrong one is cancelled by a **void**.

| Subcommand | Description | Who |
|---|---|---|
| `donation player amount reason` | A member's donation. Adds to their donation total, updates the leaderboard and tier roles | Coordinator |
| `buyin player amount pot reason` | A member paying into an open event pot | Coordinator |
| `payout player amount reason [pot] [competition]` | GP paid to a member: a prize, or a buy-in refund (tag the pot) | Coordinator |
| `expense amount reason [pot] [paid_to]` | GP the clan spent | Coordinator |
| `income amount reason [pot] [player]` | Other GP coming in, e.g. a raffle | Coordinator |
| `adjust amount reason` | The starting balance or a count correction; a leading `-` takes GP off | Owner or Templar |
| `void id reason` | Cancels a wrong entry with one of the opposite amount. A voided donation comes off the member's total | Owner or Templar |
| `proof id reason image [image2] [image3]` | Adds proof images to an existing entry | Coordinator |
| `view id` | One entry with its proof images | Coordinator |
| `balance` | Balance, GP held in open pots, free balance, and net GP by kind this month and all time | Coordinator |
| `recent [player] [kind] [pot] [page]` | Entries, newest first, 10 a page; voided ones struck through | Coordinator |
| `export [from] [to]` | An `.xlsx` with an entries sheet, a pots sheet and an About sheet (who exported it, when, the range). People are listed by Discord ID and current server name. With a range, the pots sheet has only pots with entries in it, totalled for the range. Times in UTC | Coordinator |
| `pot open name reason` | Opens an event pot, e.g. "Christmas Bingo" | Coordinator |
| `pot view name` | A pot's collected, paid out, expenses, held, and each member's buy-ins | Coordinator |
| `pot close name reason` | Closes a pot so nothing new can be tagged to it | Coordinator |

- **Amounts** are a raw number or shorthand like `10k`, `10m`, `1.5b`. A payout or expense is entered as a positive amount and recorded as money out.
- **Reason** is required on everything that writes, up to 200 characters.
- **Proof:** the recording subcommands take up to three images (`proof`, `proof2`, `proof3`): PNG, JPEG, WEBP or GIF, up to 8 MB each (so each one fits in a Discord message with its post).
- **`date`** (`YYYY-MM-DD`, UTC, not in the future) backdates an entry. When it was recorded is kept too.
- **`pot`** and **`competition`** must be picked from the list; typed text is refused. `pot` lists open pots (`pot view` and `recent`: all pots). `competition` lists the last 5 finished WOM competitions saved by the competition sync, and only those can be picked. A competition is saved right after the weekly announcement posts, or else at the next automatic sync (hourly by default); `/memberdata competitions` saves it straight away.
- All replies are private.

**Confirmation.** `donation`, `buyin`, `payout`, `expense`, `income`, `adjust`, `void`, `pot open` and `pot close` save nothing straight away. They reply with a preview and **Confirm** / **Cancel** buttons:
- The preview shows the amount in full next to what was typed (`+10,000,000 GP (you typed 10m)`), the member, pot, reason, date, proof file names, and the balance before and after.
- A void preview shows the entry it cancels. A pot close preview shows the pot's totals, and if it still holds GP, a warning and a red **Close anyway** button.
- Only the person who ran the command can press the buttons. A preview expires after 5 minutes or when the bot restarts.
- Proof images are downloaded only on Confirm.
- The reply says **Saved #ID** as soon as the entry is saved. The admin log, check book and donation leaderboard are then updated, and a new donation tier is added to the reply when that finishes. If one of those fails, the entry is still saved.

`proof` moves no money and saves straight away. Every write, and every export, is posted to the admin log with who did it (mention, current server name and Discord ID), then the check book channel is updated. Each button press is also in the command log: `bank <subcommand> confirm` (e.g. `bank donation confirm`), with `error` if the save failed and `denied` if the person no longer has the role; `bank <subcommand> cancel`; and `… confirm expired` for a preview that had expired (`bank preview confirm expired` after a restart); a database connection error there starts the database health check straight away. All times are shown as Discord timestamps, in each viewer's time zone and with how long ago it was.

**Starting out:** the bank balance starts at 0, and past donations are not added to it. Run `/bank adjust amount:<current balance> reason:Starting balance` once.

**Base amount:** each member's donation total from before `/bank` stays as it is and is their **base**. Donations through `/bank` are added on top, and a total can never be taken below its base: voiding is only for donations recorded through `/bank`. A wrong base (e.g. a typo in the old command) is fixed by hand in the database; see "Correcting a donation base" in [DATABASE.md](DATABASE.md#operations). The donation and void previews show the split, e.g. `Donation total: 100,000,000 → 150,000,000 GP (base 100,000,000 + 50,000,000 through the bank)`.

<details>
<summary><strong>Environment variables</strong></summary>

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string. See [Database](#database). The command isn't loaded without it. |
| `OWNER_ROLE_ID`, `TEMPLAR_ROLE_ID`, `COORDINATOR_ROLE_ID` | At least one | The roles that can use it. Coordinator can't `adjust` or `void`. |
| `CHECKBOOK_CHANNEL_ID` | No | The check book channel (see below). Leave blank to post only to the admin log. |
| `DONATIONS_CHANNEL_ID` | No | Channel for the donation leaderboard. Leave blank for no leaderboard; donations are still recorded. Its header asks members to reach out to staff, mentioning the Owner, Templar and Coordinator roles that are set. |
| `CLAN_ID` | With the leaderboard | The server, for refreshing the leaderboard on startup and with `/refreshboards`. |
| `DONATION_<TIER>_THRESHOLD` | No | GP needed per tier. Defaults: Zenyte 1B, Onyx 600M, Dragonstone 300M, Diamond 150M, Ruby 75M. |
| `DONATION_<TIER>_ROLE_ID` | No | Role granted at each tier. Leave blank to skip that tier's role. |
| `DEFAULT_EMBED_COLOR` | No | Embed color (default `006400`). |

`<TIER>` is `ZENYTE`, `ONYX`, `DRAGONSTONE`, `DIAMOND` or `RUBY`.

</details>

<details>
<summary><strong>The check book channel</strong></summary>

With `CHECKBOOK_CHANNEL_ID` set:

- **Each entry is posted** as an embed: ID, kind, amount (green in, red out), member, pot, reason, who recorded it, when, and the balance after it, with its proof images. Images that don't fit in one message go in replies.
- **A void** is posted as its own entry, and the original post is struck through. Proof added later is posted as a reply to the entry's post.
- **One summary message** shows the balance, GP held in open pots, the free balance, each open pot and the last 10 entries. It is edited after every change and on startup. Its ID is kept in `data/state/checkbook.json`. If it is deleted, or the channel changes, the bot posts a new one. Pin it.
- People can keep writing in the channel; the bot only edits its own messages.
- If a check book post fails, the entry is still saved, and the failure is noted in the admin log.

Give the bot **View Channel**, **Send Messages**, **Embed Links**, **Attach Files** and **Read Message History** there.

</details>

<details>
<summary><strong>How it works</strong></summary>

1. On Confirm, everything is written in one database transaction, holding a lock so the "balance after" of each entry is exact:
   - the entry in `clan_transactions`
   - its proof images in `transaction_proofs` (the bytes themselves, since Discord links expire)
   - the member in `members`, if new
2. A donation, in the same transaction, also changes the member's total in `donations` and adds a `donation_log` row; the entry points at it. Voiding a donation takes it off the total the same way, and is refused if it would take the total below the member's base (their total from before `/bank`) or below 0. A donation that would take a total over 10 trillion GP is refused as a typo.
3. After a donation or a voided donation:
   - every tier role the new total qualifies for is granted (a Zenyte donor also keeps Onyx, Dragonstone, Diamond and Ruby), and the rest removed
   - a change of highest tier is recorded as a milestone
   - the leaderboard is rebuilt: the combined total as the heading, then one line per donor with their highest tier's emoji, **display name** and total, the top donor's line larger
4. The leaderboard messages are edited in place. If the stored message IDs are missing, the bot finds its previous post in the channel's recent history instead of posting a duplicate. Display names are refreshed from the server on every post; members who left keep their last stored name.
5. A pot's held amount is everything tagged to it (buy-ins and income in, payouts and expenses out, voids cancelling their entry). Closing a pot only stops new entries: its GP stays in the bank balance.

</details>

> The bot needs **Manage Roles**, with its role above the tier roles.

---

### 🐾 `/pethighscore` — Pet High Scores

Tracks which OSRS pets each member has in PostgreSQL (see [Database](#database)), posts a ranked leaderboard, and grants a Pet Master role at a set pet count.

| Subcommand | Description |
|------------|-------------|
| `add` | Adds up to five pets to a member (`user`, `pet`, `pet2`–`pet5`) |
| `remove` | Removes up to five pets from a member |
| `new` | Adds a new pet type (`name`, `emoji`) to the pet catalog (the `pets` table) — **Owner only** |

Pet slots autocomplete and skip pets picked in another slot. Once `user` is set, `add` only suggests pets the member doesn't have and `remove` only suggests pets they do. For `new`, paste the custom emoji or its numeric ID. The pet is available in autocomplete immediately.

<details>
<summary><strong>Environment variables</strong></summary>

| Variable | Required | Description |
|---|---|---|
| `PET_HIGHSCORES_CHANNEL_ID` | Yes | Channel for the leaderboard. The command isn't loaded without it. |
| `DATABASE_URL` | Yes | PostgreSQL connection string. See [Database](#database). The command isn't loaded without it. |
| `TEMPLAR_ROLE_ID` | Yes | The role that can use `add` and `remove`. The command isn't loaded without it. |
| `OWNER_ROLE_ID` | Yes | The role that can use `new`. The command isn't loaded without it. |
| `PET_MASTER_ROLE_ID` | No | Role granted at `PET_MASTER_THRESHOLD` pets. Leave blank to skip. |
| `PET_MASTER_THRESHOLD` | No | Pets needed for Pet Master (default 10). |
| `DEFAULT_EMBED_COLOR` | No | Embed color (default `006400`). |

</details>

<details>
<summary><strong>How it works</strong></summary>

1. Adds or removes every given pet in one database transaction, skipping pets already owned (`add`) or not owned (`remove`) and noting them in the reply. Each pet changed gets a `pet_log` row with who ran the command. Pets show in catalog order (`pets.sort_order`).
2. Rebuilds the leaderboard sorted by pet count: 🥇🥈🥉 for the top three (ties share a medal), the member's **display name** and count, then a large row of their pet emojis.
3. Edits the existing leaderboard messages in place, the same way as the donation leaderboard.
4. Grants or removes Pet Master when the member's count crosses the threshold.

</details>

Each pet's emoji is its `emoji_id` in the `pets` table; pets without one show ❔. Pets added with `/pethighscore new` are available immediately; a hand edit to the table takes effect on the next restart or `/refreshboards`.

> The bot needs **Manage Roles**, with its role above Pet Master.

---

### 🔄 `/refreshboards` — Refresh Leaderboards

Reposts the pet and donation leaderboards from the database, e.g. after editing a table by hand. The reply says whether each board was refreshed, skipped (env vars not set) or failed, with the error. The same refresh runs on startup.

Only loads with `DATABASE_URL` and `TEMPLAR_ROLE_ID`, and only Templars can use it.

---

### 🩺 `/dbstatus` — Database Status

Owner-only (`OWNER_ROLE_ID`). Shows the state of the database in one private embed, green when it is reachable and red when not. Only loads while `DATABASE_URL` and `OWNER_ROLE_ID` are set. It writes nothing.

| Section | What it shows |
|---|---|
| Connection | Whether the database answers, the round trip in ms, the PostgreSQL version, the database, the user and the host. The password is never shown. |
| Migrations | How many are applied, the latest one, and any pending (applied on the next restart). |
| Health monitor | The last [health check](#database) and its result, the current outage (since when, how many failed checks) or the last one (when, how long), and the check interval. |
| Connection pool | Open, idle and waiting clients. |
| Data | Members, donors and total GP, collectors, pets owned and the catalog size, `donation_log` and `pet_log` rows, accounts, member events, competitions, command log rows and the oldest one, honeypot incidents, and the database size. |

If the database is down it still answers within about 5 seconds, with the error in plain words and the monitor's state, and the run is logged as `error`.

---

### 📜 `/commandlog` — Who Ran What

Shows recent command runs from the [command log](#database): who ran each one, the command and options, when, and whether it worked (`ok`), failed (`error`) or was refused for a missing role (`denied`). Replies are private, newest first, 10 a page. For Coordinator, Templar and Owner. Only loads with `DATABASE_URL`.

| Option | Description |
|---|---|
| `user` | Only commands run by this person |
| `command` | Only this command, matched from the start, e.g. `bank` or `pethighscore add` |
| `status` | Only `ok`, `error` or `denied` runs |
| `page` | Page number |

---

### 📋 `/logs` — Recent Bot Logs

Shows recent entries from the bot's [log files](#run) (`data/logs/bot-YYYY-MM-DD.log`), privately by default. Only people with the `LOGS_ROLE_ID` role can use it; Owner, Templar and Coordinator can't unless they also have that role. Only loads while `LOGS_ROLE_ID` is set.

| Option | Description |
|---|---|
| `time` | Required. How far back, from 1 minute to 24 hours, e.g. `5m`, `1hr`, `1h30m`, `1 hour 30 min` or `90` (a bare number is minutes). Units: `s`, `m`/`min`, `h`/`hr`/`hour`, `d`/`day`. |
| `level` | `all` (default), `warn` (warnings, errors and crashes) or `error` (errors and crashes) |
| `export` | `true` always sends the entries as a `.log` file (default `false`) |
| `healthchecks` | `true` includes the healthy `[Healthcheck]` entries, one a minute in Docker (default `false`). Unhealthy ones are always shown. |
| `hidden` | `true` (default) shows the reply only to you. `false` posts it in the channel for everyone who can see the channel, so use it only in a staff channel. |

The reply is one message, private unless `hidden:false`: a header with the time range, the number of entries and the filters, then the entries in a code block, each as `HH:MM:SS [LEVEL] text` in the bot's time zone. When they don't fit in one message, or with `export:true`, they come as an attachment (`tanglebot-logs-YYYYMMDD-HHMM.log`) instead, with each entry exactly as in the log file (date, milliseconds and UTC offset included), up to 5 MB; if there are more, the oldest are left out and the header says "oldest entries cut" (a single entry over 5 MB is shortened instead). A window older than the days `LOG_RETENTION_DAYS` keeps starts at the oldest kept day, and the header says so.

Entries are shown exactly as they are in the log files, with nothing redacted apart from the Discord URL tokens the files already leave out, so only give the Logs role to people who may see the bot's settings, and use `hidden:false` with care. With `LOG_RETENTION_DAYS=-1` there are no files, and it says so.

| Variable | Required | Description |
|---|---|---|
| `LOGS_ROLE_ID` | Yes | The role that can use the command. The command isn't loaded without it. |

---

### 🧬 `/memberdata` — Clan Accounts and History

Owner-only. Keeps the database's list of the clan's OSRS accounts, and their history, in step with [Wise Old Man](https://wiseoldman.net) (WOM), which is the source of truth for it. Replies are private. Only loads while `DATABASE_URL`, `WOM_GROUP_ID` and `OWNER_ROLE_ID` are set. See [Clan accounts and history](#database) for what is saved.

| Subcommand | What it does | Writes? |
|------------|--------------|---------|
| `status` | Shows how many accounts are saved (in the group, left, linked to a person), the history counts and newest dates, when it last synced, and the automatic sync setting. | Nothing |
| `preview` | Reads WOM and shows what a sync would add or change, then undoes it. The first read takes the whole group history (about a minute for a clan this size). | Nothing (rolled back) |
| `sync` | Reads WOM and saves the accounts and history, then checks them against WOM. `confirm` must be True, or nothing happens. | Database only |
| `competitions` | Saves the clan's finished WOM competitions and each player's result. A preview unless `confirm` is True. The first run reads them newest first, up to 120 a run (one WOM call each, paced), so run it again if some remain. After that the automatic sync saves new ones. | Database only, when confirmed |
| `milestones` | Rebuilds donation tier and Pet Master [milestones](#database) from `donation_log` and `pet_log`. A preview unless `confirm` is True. Safe to run again: milestones already saved are never added twice. | Database only, when confirmed |
| `verify` | Compares the saved accounts with the WOM group: missing, wrongly ranked, renamed, or no longer in the group. | Nothing |

WOM is only read, one call every 3.5 seconds (0.7 with `WOM_API_KEY`) to stay inside its rate limit. All of the bot's WOM calls also share one limit of 18 a minute (90 with a key), so features running at the same time never go over it together. Only one sync runs at a time. Running `sync` again is safe: events already saved are not added twice.

---

### 📈 `/history` — Donation History and Pet Timeline

Shows how donations and pets changed over time, from the donation and pet logs. For Coordinator, Templar and Owner. Private replies, newest first, 10 a page. Only loads with `DATABASE_URL`.

| Subcommand | What it shows |
|---|---|
| `donations` | Every donation change: the date, the amount added or removed, the new total, who made the change (and `starting total` for a member's starting total, `(manual)` for hand edits). With a `member` it is their history and total; without, the whole clan's, with the total and number of donors. Below it, the last six months of additions and removals made by commands. |
| `pets` | Every pet added or removed: the date, the pet, and who made the change. With a `member` it is their timeline and pet count; without, the clan's latest changes, like a recent drops feed. Below it, pets added per month. |

Both take an optional `member` and `page`. Pets and donations from before the bot kept a log have no individual dates: they appear as the member's starting total and are not part of the timeline.

---

### 🪪 `/profile` — Member and Account Profile

Shows what the database stores about a clan member or an OSRS account, in one private embed. For Coordinator, Templar and Owner. Only loads with `DATABASE_URL`. Give either a `member` or an `rsn`, not both.

| Option | What it shows |
|---|---|
| `member` | **Discord:** whether they are in the server, when they first joined, and their previous display names. **Clan accounts:** the OSRS accounts linked to them (none yet, see below). **Donations:** their total, tier, how far the next tier is, and when it last changed. **Pets:** how many, whether they are a Pet Master, and which. **Milestones:** their latest donation tier changes and Pet Master changes. |
| `rsn` | **Clan:** rank, whether they are in the clan or left, first join, when WOM added them and when the RuneLite plugin reported the join, and the leave date. **History:** joins and leaves, rank changes, name changes. **Competitions:** how many they entered, won and placed in the top 3 in, and their latest results. **Discord:** the linked member, if any. |

Account names are read the way Wise Old Man stores them: any case, with `_` or `-` as spaces. The `rsn` option autocompletes as you type from the saved accounts: names containing what you typed (names starting with it first), each with its rank or "left" beside it, current members before former ones. Click into the field to see current members straight away. Typing part of a name works if only one account matches; otherwise it lists the matches.

Accounts are not linked to Discord members yet, so `/profile member` shows the Discord side, donations and pets, and says no clan accounts are linked. Use `rsn` for the clan side. Both read the data described in [Database](#database).

---

### 🔔 `/lfg-roles` — Activity Ping Roles

Opens a private menu for opting in to ping roles for bosses, raids and minigames, so members only get pinged for what they care about. Groups made with `/lfg-post` ping these roles.

<details>
<summary><strong>How it works</strong></summary>

1. The menu has a button per category (**Bosses**, **Raids**, **Minigames**) and **Clear All LFG Roles**.
2. A category opens its activities in alphabetical order. Clicking one toggles its role. Roles you have show red.
3. Menus delete themselves after 60 seconds. Your roles stay.
4. Anyone can `@mention` a role to ping everyone who opted in.

</details>

<details>
<summary><strong>Setup</strong></summary>

Activities are defined in `CATEGORIES` in `src/utils/roleMenu.js`. Each role (`LFG-<activity>`, e.g. `LFG-Yama`) is created on first use with the activity's color, plus its emoji as the role icon on servers with role icons (Boost Level 2+). On startup, if `CLAN_ID` is set, the bot applies `CATEGORIES` colors and icons to existing `LFG-` roles.

The bot needs **Manage Roles**, with its role above the `LFG-` roles. `ADMIN_LOG_CHANNEL_ID` (optional) receives role errors and misconfigured activities.

</details>

---

### 🔍 `/lfg-post` — Looking For Group

Creates a forum post where members can join a group for an activity, with a role ping, a live member list, a queue, and automatic cleanup.

<details>
<summary><strong>Environment variables</strong></summary>

| Variable | Required | Description |
|---|---|---|
| `LFG_FORUM_CHANNEL_ID` | Yes | Forum Channel for group posts. The command isn't loaded without it. |
| `COORDINATOR_ROLE_ID` / `OWNER_ROLE_ID` | No | Staff who can Start Now, Disband, Cancel Disband, Manage and confirm Still Here on any group. Anyone with `COORDINATOR_ROLE_ID` is exempt from the 2-open-groups limit. |
| `LFG_LOG_CHANNEL_ID` | No | Receives a line when each group closes. Defaults to `ADMIN_LOG_CHANNEL_ID`. |
| `ADMIN_LOG_CHANNEL_ID` | No | Receives setup errors and a line for each finished group. |

</details>

<details>
<summary><strong>How it works</strong></summary>

1. A private menu asks for **Category** → **Activity** → **Group Size** (up to the activity's max, some with a **Mass** option) → **Start Time** (Now, 15 or 30 minutes, or 1–6 hours from now), then an optional description.
2. The bot creates a post titled like `[Open] - Bosses: Yama - Start: in 15 Min`, pinging the activity's role and listing the details and members. The title's countdown updates as the start approaches, and `[Open]` becomes `[Full]` when the group fills.
3. Buttons on the post:
   - **Join Group** — joins, or joins the queue if the group is full.
   - **Leave Group** — leaves the group or the queue.
   - **Start Now** — starts the group immediately (members or staff).
   - **Manage** — remove a member (they're pinged, with who removed them), or edit the description, start time or size. Each change is announced in the thread.
   - **Disband Group** — closes the post after a 1-minute grace period with a **Cancel Disband** button (members or staff; anyone in the group or queue can cancel).
4. Joins and leaves post a notice without pinging the group. Filling up pings everyone with "Group formed, Good luck!"
5. When a spot frees up in a full group, the first person in the queue gets **Accept Spot** / **Decline Spot** for 5 minutes. Declining or not answering removes them from the queue, and the spot goes to the next person. With nobody queued, the group reopens.
6. An empty group closes after 15 minutes unless someone rejoins. A closed group's post is renamed `[Closed]`, locked and archived rather than deleted, a line is posted to `LFG_LOG_CHANNEL_ID` (or the admin log), and the group is appended to `Tanglebot/data/lfg-history.jsonl` with everyone who joined, when it was created and why it closed (`empty`, `disbanded` or `inactive`). The bot needs **Manage Threads**.
7. Members are pinged when the start time arrives (not after **Start Now**).
8. Every 2 hours, starting no earlier than the start time, the group is asked if it's still active. No **Still Here** click within 10 minutes disbands it.
9. On startup the bot posts or updates a pinned **Start Here** post in the forum explaining all of this. It has a **Make a Suggestion** button (shown when `ADMIN_LOG_CHANNEL_ID` is set): a form with a Boss/Raid/Minigame/Other picker and a name field, posted to the admin log, with an `OWNER_ROLE_ID` ping if that's set. One suggestion per person per minute.

Members and Coordinators/Owners can use every button. Each person can have 2 open groups (Coordinators are exempt), and starting a group for an activity that already has an open group with space shows a **Join the existing one** / **Create anyway** choice.

Groups survive restarts: each change is saved to `Tanglebot/data/state/lfg-groups.json`, and on startup the bot restores them and restarts their timers from that moment. A group that was closing gets a fresh 1-minute countdown with **Cancel Disband**, an empty one a fresh 15 minutes, and a spot held for the queue is offered again. If the save file doesn't have a group, the bot rebuilds it from its post in the forum; posts it can't read get their buttons removed, and the admin log lists both.

</details>

<details>
<summary><strong>Setup</strong></summary>

Point `LFG_FORUM_CHANNEL_ID` at a Forum Channel. The bot needs **Manage Threads** there, and **Manage Roles** for the activity roles (shared with `/lfg-roles`). A forum tag named after an activity (e.g. `Yama`) is applied to its posts automatically.

</details>

---

### 🔗 `/link` and `/linkalt` — Verified Clan Account Linking

Associates the Discord member running the command with an active account in the clan Wise Old Man roster.

| Command | Description |
|---|---|
| `/link rsn:<name>` | Links the RSN as the member's primary account. |
| `/linkalt rsn:<name>` | Adds the RSN to the member's existing profile as an alternate account. A primary link must exist first. |

Both commands reply privately with a single-use website confirmation link that expires after 15 minutes. The user must sign into the existing clan website with the same Discord account that ran the command. Typing an RSN alone never transfers ownership. Accounts already associated with another Discord ID are rejected and must be corrected by an administrator.

<details>
<summary><strong>Environment variables</strong></summary>

| Variable | Required | Description |
|---|---|---|
| `SUPABASE_URL` | Yes | Existing Supabase project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Server-only key used to create a Discord-bound challenge. Never expose this in the website. |
| `CLAN_ROSTER_COMMANDS_ENABLED` | Yes | Set to `true` after applying all three roster migrations and deploying the website. Defaults off. |
| `CLAN_WEBSITE_URL` | No | Website origin used in the confirmation link. Defaults to `https://tanglecrew.group`. |

</details>

All four roster commands load/register only when both Supabase variables are present and `CLAN_ROSTER_COMMANDS_ENABLED=true`. Values such as `false` do not enable them. Run `npm run deploy` and restart after enabling. Blank or whitespace-only `CLAN_WEBSITE_URL` values use the default website. The database migration `20260917140000_add_verified_clan_account_linking.sql` and the matching website deployment are required before enabling them.

---

### 📋 `/rankreview` — Rank Review Summary

Generates the administrator-facing “Members requiring rank review this week” Discord summary from rules configured in `/admin/roster`. It includes the current and recommended ranks, clan tenure, and time in the current rank. Recommendations never change ranks automatically.

The command requires **Manage Server**, uses the same `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, and defaults to a private reply. Set `private:false` explicitly to publish the report in the current channel. The database migration `20260917150000_add_configurable_rank_reviews.sql` is required.

---

### 👥 `/gimrolesync` — Group Ironman Roles

Synchronizes configured GIM roles against the complete plan. One bulk member fetch includes existing role holders, so former, inactive, or unlinked roster members lose stale GIM roles. Assignments for the same Discord identity are merged: main/alt accounts in different groups retain all assigned GIM roles, without changing unrelated roles. Invalid Discord IDs are reported and skipped. Missing permissions, uneditable roles, and failed changes are reported rather than counted as already correct. A time budget stops additional work before the interaction expires and reports remaining members for another run.

The command requires **Manage Roles**, replies privately with an update/error summary, and never creates or deletes Discord roles. The bot needs Manage Roles, the Server Members intent, and a role above every configured GIM role. `CLAN_ROSTER_COMMANDS_ENABLED=true` is required. It uses the existing Supabase server credentials and requires `20260917160000_add_clan_gim_groups.sql`.

---

### 🧾 `/submission` — Proof Submission Help

| Subcommand | Description |
|------------|-------------|
| `format` | Posts the KC and drop proof formats |
| `last` | Shows the latest accepted proof submission |
| `showintakeurl` | Shows the KC intake URL in use (Manage Server) |
| `setintakeurl` | Overrides the intake URL without a restart (Manage Server) |

`format` and `last` reply publicly unless `private` is set. The URL subcommands always reply privately. The override is saved in `Tanglebot/data/state/` and takes precedence over `SUPABASE_DISCORD_KC_INTAKE_URL`.

`last` only has something to show once [KC and Drop Proof Intake](#kc-and-drop-proof-intake) has accepted a submission.

---

### 🧭 `/channelmap` — Channel ID for the Web Panel

Replies privately with a channel's ID (the current channel, or the `channel` option) and the values to set on its `event_discord_channels` row in the web panel. Requires **Manage Server**.

---

### 🏆 `/weeklycomp` — Discord Event + Wise Old Man Competitions

Creates a Discord scheduled event and **one** Wise Old Man competition for the chosen bosses or skills, in one step. All metrics must be the same type (all skills or all bosses), as WOM requires; mixing them is rejected, so run the command once per type.

| Option | Required | Description |
|--------|----------|-------------|
| `prefix` | Yes | Name prefix. A competition is named `<prefix> <metric>`, e.g. `BOTW T3 Vorkath`, without a leading "The". With several metrics it is named just `<prefix>` (e.g. `BOTW T2: God Wars Dungeon`) and the metrics are listed in the Discord event description. |
| `metric` | Yes | Boss or skill. Autocompletes over every boss and skill WOM tracks. |
| `metric2`–`metric4` | No | More bosses or skills. Must be the same type as `metric` (skill or boss). All the metrics are tracked in the one competition and their gains are added together. |
| `start` | Yes | Eastern Time date: `YYYY-MM-DD`, `YYYY/MM/DD` or `MM/DD/YYYY`, optionally with an hour (`18` or `6pm`). ISO 8601 with an offset also works. Must be in the future. |
| `duration` | No | Days, 1–365 (default 7). |
| `group_id` | No | WOM group ID. Only shown when `WOM_GROUP_ID` isn't set. |
| `verification_code` | No | WOM verification code. Only shown when `WOM_GROUP_VERIFICATION_CODE` isn't set. |

Replies privately. **Requires** `TEMPLAR_ROLE_ID`.

<details>
<summary><strong>Environment variables</strong></summary>

| Variable | Required | Description |
|---|---|---|
| `TEMPLAR_ROLE_ID` | Yes | The role that can run the command, and the role the ending reminder pings. The command isn't loaded without it. |
| `WOM_GROUP_ID` | Recommended | Your WOM group. Also enables the ending reminder. |
| `WOM_GROUP_VERIFICATION_CODE` | Recommended | wiseoldman.net → your group → settings → Verification Code. Also used by the reminder's update all. |
| `WOM_API_KEY` | No | Raises WOM's rate limit from 20 to 100 requests a minute. Ask on the Wise Old Man Discord. |
| `ADMIN_LOG_CHANNEL_ID` | No | Logs each run and any failures, and receives the ending reminder. |

</details>

<details>
<summary><strong>How it works</strong></summary>

1. Shows a private confirmation with the metrics, start, end and duration. Nothing is created unless **Confirm** is clicked within 60 seconds.
2. Creates the one WOM competition tracking every chosen metric in the group, so its members are tracked automatically.
3. Creates a Discord event named after the competition. The description is `<title>: <competition link>`, followed by one line per metric when there are several. The cover is the WOM background of the first chosen metric that has one (Mimic has none), else WOM's generic icon.
4. Replies with the links and logs to the admin log. If the event fails after the competition was created, the reply and the log give the competition link.

</details>

<details>
<summary><strong>Competition ending reminder (automatic)</strong></summary>

Every 15 minutes (on the quarter hour, and once on startup) the bot checks the WOM group for competitions ending within the hour. For those it finds, it:

1. Runs **update all** on the group, then waits 5 minutes if any players were queued.
2. Posts **one** message in `ADMIN_LOG_CHANNEL_ID` pinging `TEMPLAR_ROLE_ID`, with the top 3 of each ending competition.
3. Adds a combined top 5 for each category (bossing, skilling, …) with two or more ending competitions.
4. Checks for a pending `/weeklyannounce` post covering those competitions: one with them picked, or an Automatic one that would take its winners from them. Unaccepted drafts and posts already sent don't count.
   - If one is scheduled, the reminder gives its send time and channel. Its "Weekly announcement scheduled" entry (with Preview, Edit and Cancel) is posted again after the reminder and the earlier one deleted. A post scheduled before this check existed keeps its earlier entry too, as its message ID wasn't saved.
   - The reminder asks you to check the post if it sends before the competition ends (it would show the standings then, not the final results), or if it's Automatic and sends more than 24 hours after the end (a competition ending later but before the send would replace this one).
   - A post that's being sent is reported as such, and its entry is left alone.
   - Competitions with nothing pending are listed as still needing an announcement.

Each competition is reminded once. The bot checks the admin log channel for its earlier reminders, so this survives restarts and deploys. It needs **Read Message History** in that channel, or no reminder is sent.

Needs `WOM_GROUP_ID` and `ADMIN_LOG_CHANNEL_ID`.

</details>

---

### 📊 `/weeklycompstats` — Competition Leaderboard

Shows the standings for every WOM competition the group is running. Anyone can use it; the reply is public. Each person can run it once a minute.

| Option | Required | Description |
|--------|----------|-------------|
| `player` | No | A RuneScape name. Opens on that player's page, highlights them, and shows their rank on each leaderboard. Autocompletes from the last fetched standings. |

<details>
<summary><strong>Environment variables</strong></summary>

| Variable | Required | Description |
|---|---|---|
| `WOM_GROUP_ID` | Yes | Your WOM group. The command isn't loaded without it. |
| `WOM_API_KEY` | No | Raises WOM's rate limit from 20 to 100 requests a minute. |
| `ADMIN_LOG_CHANNEL_ID` | No | Receives an alert, naming who ran the command, when loading or replying fails. |

</details>

<details>
<summary><strong>How it works</strong></summary>

1. Lists each running competition with its total (**Total KC** for bosses, **Total gained** otherwise) and active participants (e.g. `43/264 active`). ⏰ marks competitions ending within 24 hours. Times use Discord timestamps, so they show in each viewer's timezone.
2. Competitions in the same category are summed per player, with each competition's gains shown underneath (or each metric's, for a competition tracking several metrics). Categories are never mixed and sit side by side.
3. Players with gains are listed 10 per page, with 🥇🥈🥉 for the top 3. Ties share a rank.
4. **◀ Prev** / **Next ▶** work for 14 minutes, only for whoever ran the command.
5. If nothing is running, it names the next competition(s) and when they start.

Standings are fetched at most every 5 minutes and shared between runs; sooner when a competition starts or ends or `/weeklycomp` creates one, and 1 minute after an error. Gains are only as fresh as each player's last WOM update. The command doesn't run update all.

</details>

---

### 📣 `/weeklyannounce` — Weekly Winners and Announcements

Schedules one post for 5 minutes after the next clan competition ends, so WOM's final totals are in: a **winners** message with the top 3 and a progress chart, then an **announcements** message with up to 5 staff-written announcements. Run `/weeklyannounce setup` once a week; nothing is scheduled until you preview the post and press **Accept**. After **Accept**, the "Weekly announcement scheduled" entry in the admin log has **Preview** (shows the post privately), **Edit** (gives you the draft panel privately; Accept schedules it again) and **Cancel** (unschedules it). Any Templar can press them, until the post starts sending. If you press **Accept** while another post is already scheduled for the same channel (within 24 hours of it, or from the same competition), nothing is scheduled yet: you can **Replace** the earlier post, **Edit the existing one** (this draft is discarded) or go back to the draft. When the target is an announcement channel, the bot publishes each message it sends; if that fails, the admin log says so. Once the post has gone out, the bot saves the newly finished competitions (as the automatic sync does, once `/memberdata competitions` has been run by hand), so they can be picked in `/bank payout` straight away. Replies privately. **Requires** `TEMPLAR_ROLE_ID`, `WOM_GROUP_ID` and `ADMIN_LOG_CHANNEL_ID`.

| Option | Required | Description |
|--------|----------|-------------|
| `channel` | Yes | Where to post. Only shown when `WEEKLY_ANNOUNCE_CHANNEL_ID` isn't set. The bot needs **View Channel**, **Send Messages**, **Attach Files** and **Mention Everyone** there, since the winners message pings @everyone. |
| `start` | No | Send time, Eastern Time, in the same formats as `/weeklycomp` (`YYYY-MM-DD`, `YYYY/MM/DD` or `MM/DD/YYYY`, optionally with `18` or `6pm`). Must be in the future. Leave it blank to send 5 minutes after the next competition in the WOM group ends. |

<details>
<summary><strong>Environment variables</strong></summary>

| Variable | Required | Description |
|---|---|---|
| `TEMPLAR_ROLE_ID` | Yes | Who can run the command and use its panel. The command isn't loaded without it. |
| `WOM_GROUP_ID` | Yes | The group whose competitions are read. The command isn't loaded without it. |
| `ADMIN_LOG_CHANNEL_ID` | Yes | Receives each scheduled post, each send, late sends and failures. The command isn't loaded without it. |
| `WEEKLY_ANNOUNCE_CHANNEL_ID` | Recommended | The channel the post goes to. When set, the command has no `channel` option. |
| `WOM_API_KEY` | No | Raises WOM's rate limit, which makes the preview and the chart load faster. |

</details>

<details>
<summary><strong>Building the post</strong></summary>

1. A private panel shows the channel, the send time and an `N / 2,000` character count for the announcements. Past 2,000 the panel turns amber.
2. The first row, **Weekly winners, top 3 with chart**, names the competitions it uses, by default all those ending next. Its menu lists the group's competitions still to end, so you can untick some or pick others; the post sends 5 minutes after the last picked one ends. With a typed `start`, the send time stays as typed, the menu lists every competition started by then, and **Automatic** picks the ones that last ended by the send time. If WOM can't be reached, a typed `start` still works, with Automatic and no menu.
3. **Add announcement (n/5)** opens a box for up to 2,000 characters. Paste the announcement as you want it posted: Discord formatting (`**bold**`, `# headers`, `> quotes`, lists), emojis and pings are kept. Raw mentions (`<@&id>`, `<#id>`, `<:name:id>`) work, and plain `@Role Name` and `#channel-name` are turned into real mentions when the server has that role or channel.
4. Each announcement has **Edit**, **Up**, **Down** and **Remove**. They're joined in order, with a blank line between them.
5. Drafts are saved, so the panel keeps working after a restart. Any Templar can use its buttons. Drafts left untouched for 14 days are deleted.

</details>

<details>
<summary><strong>Preview and approval</strong></summary>

**Preview** privately posts both messages exactly as they'll be sent, without pinging anyone, then a check list:

- The announcements' length, and whether they fit in one message.
- That the send time is in the future.
- Who it pings, with a warning if the bot can't ping them.
- Whether a chart is attached. Before the competition ends, the winners and chart are the standings so far; the final results are loaded when it sends. If a picked competition will still be running at the send time, it warns that the post won't have the final results.
- Which winners matched a server member and will be pinged, and which are shown by RSN instead.
- Any section without a pet emoji, and why.

Under it, **Accept** schedules the post and logs who scheduled it, the channel, the send time and a summary to the admin log. **Edit** goes back to the panel with everything kept, and **Cancel** discards the draft.

Announcements over 2,000 characters are sent as **2 messages** back to back, split between announcements (never in the middle of one). Accept then reads **Accept and send announcements as 2 messages**. If they wouldn't fit in two, or the send time has passed, Accept is disabled.

</details>

<details>
<summary><strong>Winners and chart</strong></summary>

- **Competitions:** the ones picked on the panel, by default all those ending next. With **Automatic** picked, the ones that last ended by the send time.
- **Merging:** competitions that end together are added into one list when they share a unit (kc with kc, xp with xp) and a name prefix, e.g. `BOTW T3 Gauntlet` and `BOTW T3 Corrupted Gauntlet`. Others get their own section and chart in the same message.
- **Format:** a "Hello @everyone" intro, then per list a heading with the boss's pet emoji and the title linked to WOM (each name linked in a merged list), the clan's total, 🥇🥈🥉 with each winner's gains, and a line asking 1st place to contact @Templar for their BOTW (or SOTW, as the title says) winnings.
- **Places:** 1st to 3rd. Tied players share a line, and a tie for 2nd leaves no 3rd. If nobody gained anything, the section says so and has no chart.
- **Mentions:** each winner's RSN is matched to a server member by nickname, display name or username, ignoring case, spaces, `_` and `-`. A name that starts with the RSN also counts ("Snow I 🍌x14" for `Snow I`) when nobody matches exactly. RSNs matching nobody, or more than one member, are shown in bold without a ping.
- **Emojis:** the heading uses the bot's own emoji (Developer Portal → Emojis) named after the boss's pet, e.g. `Youngllef` for the Gauntlet. Only letters and digits are compared, and a leading "Pet" or trailing "icon" is ignored (`Snakeling` for Pet snakeling, `Archive_Guardian_icon` for the Archive guardian). The boss-to-pet list is in `src/utils/bossPets.js`.
- **Chart:** one point per day from start to end. Everything is gained since the start, not lifetime totals. The top 5 players are lines, with their gains in the legend (`+212 kc`), and the clan's total gains are a dashed white line, all on one scale so the total is always highest.
- **Data:** WOM only records a player when they're updated, so a line can start late and the total can jump near the end.

</details>

<details>
<summary><strong>Sending</strong></summary>

1. At the send time the bot loads fresh results from WOM, draws the charts, and posts the winners message, then the announcements. Both are plain messages and ping as written: the winners message pings @everyone, the matched winners and @Templar.
2. If WOM can't be reached, it retries 3 times, 2 minutes apart, then sends the announcements without the winners.
3. Each send is reported to the admin log with links to the messages, noting any winners shown without a ping and headings without an emoji, or with the error and what was already posted if it fails.
4. A post sends **once**. Scheduled posts survive restarts. If the bot was down at the send time, it sends as soon as it's back, with a "sending late" alert. If a send was interrupted, the rest is sent 15 minutes later, without repeating what was already posted.

This feature's WOM calls run one at a time to stay inside WOM's rate limit: one competition takes about 8 calls, roughly 30 seconds without `WOM_API_KEY`. Drafts and scheduled posts are kept in `data/state/weeklyannounce.json`, which the Docker setup already keeps between restarts.

</details>

---

### 💤 `/stalemembers` — Inactive Clan Members

Lists every member of the WOM group who has been inactive or gained less than a set amount of overall XP over the last few months, in two lists, longest inactive first. For example, `/stalemembers time: 6 minxp: 250k ignore: Owner, Deputy Owner, Templar` lists everyone outside those ranks who hasn't been active in 6 months (plus anyone within 2 weeks of it), then everyone active more recently who gained less than 250k XP. It's posted as a header with the options, totals and main buttons, then each list that has anyone in it as its own message with its own pages. It's always posted in the admin log channel, for everyone there to see. Run from any other channel, it's still posted there and you get a private reply with a link to it. Errors reply privately. **Requires** `TEMPLAR_ROLE_ID` and `ADMIN_LOG_CHANNEL_ID`.

| Option | Required | Description |
|--------|----------|-------------|
| `time` | Yes | How many months back to check (1–60). |
| `minxp` | Yes | The XP they must have gained, at least 1, e.g. `250k`, `1.5m` or `250,000`. |
| `ignore` | No | Clan ranks to leave out, comma separated, e.g. `Owner, Templar, Gnome Child`, or `None` to check every rank. Uses WOM's rank names, in any case. Autocompletes from the ranks the group uses, in rank order; any WOM rank can still be typed in full, but only the group's show in the header. Leave it empty to tick the ranks from a list instead (see below). |

**Rank picker:** run it without `ignore` (e.g. `/stalemembers time: 6 minxp: 250k`) and you privately get a tick box of the clan's ranks, with their emojis and names, and a **▶ Run** button. As you tick ranks, the message lists them by emoji and name (the closed tick box only shows emojis) and shows the matching command with `ignore` filled in, ready to copy and paste next time. Run posts the list as usual and leaves you the link and the command. The picker works for Templars only, and after a restart too.

<details>
<summary><strong>Environment variables</strong></summary>

| Variable | Required | Description |
|---|---|---|
| `TEMPLAR_ROLE_ID` | Yes | The role that can run the command and use its buttons. The command isn't loaded without it. |
| `ADMIN_LOG_CHANNEL_ID` | Yes | Where every list is posted, wherever the command is run. Also receives an alert, naming who ran the command, when loading or replying fails. The command isn't loaded without it. |
| `WOM_GROUP_ID` | Yes | Your WOM group. The command isn't loaded without it. |
| `WOM_GROUP_VERIFICATION_CODE` | No | Enables the 🔃 Refresh WOM button, which runs update all on the group. |
| `WOM_API_KEY` | No | Raises WOM's rate limit from 20 to 100 requests a minute. |

</details>

<details>
<summary><strong>How it works</strong></summary>

1. Loads the group's members and their overall XP gained over the window from WOM (2 requests).
2. Members in an ignored rank are skipped, and so is anyone who joined the WOM group during the window, since they haven't had the whole window to gain XP. The join date is the earlier of WOM's two (when WOM added them, and the clan join the RuneLite plugin reports), so someone WOM re-added after a name change keeps their original date. The header says how many were skipped.
3. Everyone else is listed with their rank's emoji, XP gained and how long ago WOM last saw their stats change, in months and weeks (e.g. `last active 6 months, 2 weeks ago`) with the date, in two lists, each its own message under the header:
   - **😴 Inactive for 6 months**: no change since the window started. Members whose last change was in the window's first 2 weeks are listed here too as close, whatever they gained. They're marked ⌛ with when they'll have been inactive for the whole window, counting down live (e.g. `⌛ 6 months inactive in 9 days`).
   - **📉 Active, but under 250k XP**: active later in the window, but gained less than `minxp`.
4. The header counts each list, and the close members, separately. A list with nobody in it isn't posted; the header says it's empty instead.
5. Each list is sorted by that last change, oldest first. Members WOM has never seen change come first.
6. Members WOM has no data for in the window (e.g. never tracked) count as 0 XP and show **no WOM data**. ⏳ marks members WOM hasn't updated in over 7 days, so they may have gains WOM hasn't seen. ❓ marks members WOM can't track (unranked, flagged, archived or banned on WOM), whose XP may be wrong.
7. The header shows when the list was checked and by whom (in each viewer's local time), the options, the totals, what the markers mean (only the ones the lists use, so the legend changes when an Update or Refresh adds or removes one), and what the buttons do (Discord buttons can't show a description on hover). Each list shows 15 members a page with its title on every page, and any page with fewer is padded with blank lines, so both lists and all their pages are the same height.
8. The header has **🔄 Update**, **🔃 Refresh WOM** and **📄 Export all**; each list has its own **◀ Prev** / **Next ▶** and **📄 Export**. They work for any Templar, with no time limit.
   - Update reloads the lists from WOM with the same options, editing the messages in place, and keeps each list on the same page. If a list empties or gains members, the whole list is posted again in its place so the lists stay in order under the header.
   - Refresh WOM runs WOM's update all, so every member is re-checked on the hiscores, and privately says how many were queued and when the list will update, as a local time with a live countdown (e.g. "at 3:05 PM (in 5 minutes)"). When it's done, that message changes to say it finished. Update all covers the whole group, so only one refresh runs at a time: if someone presses Refresh during the wait, on any list, they're told privately who started it and when it finishes, and they're DMed too when it's done. After 5 minutes (the same wait as the competition reminder) it reloads the newest list in place and DMs everyone waiting a link to it. Anyone with DMs closed is pinged in the admin log channel instead. A bot restart during the wait cancels the reload and the message. Only shown when `WOM_GROUP_VERIFICATION_CODE` is set.
   - When another feature runs update all (the [competition ending reminder](#-weeklycomp--discord-event--wise-old-man-competitions)), the newest list also reloads on its own 5 minutes later, so that one update all serves both. The header then shows the time with "auto refreshed" (the export says what triggered it). Refresh presses during that wait join it, as above.
   - Exports are privately sent as an Excel file (`.xlsx`) that also opens in Google Sheets. A list's own Export has just that list, named `stale-members-export-<date>_<time>-inactive.xlsx` or `-low-xp.xlsx`; Export all has every list with members, a tab each, named `stale-members-export-<date>_<time>.xlsx` (UTC; a second export in the same second gets `_2`). Each tab starts with which list it is, when the data was checked and by whom, who exported it and when, and the options, then lists each member's name, rank, status (inactive, close with the date they reach the window, or active but under `minxp`), XP gained, dates and notes. A copy is saved in `data/exports/`, keeping the newest 5 from this command.
9. Running the command again deletes the previous list's messages once the new one is posted, so only one shows. The newest list's message IDs are saved in `data/state/stalemembers.json`, so this still works after a restart. If two runs finish at the same time, the later list is kept.
10. Lists are kept in memory until the bot restarts. After that, Prev, Next and Export say the list has expired and to press Update (Export all also gives the command to copy and run again, e.g. `/stalemembers time:6 minxp:250k ignore:Owner, Templar`), and Update reloads the lists from the options stored on its button.
11. If WOM can't be reached, the "thinking" message is removed and the error is shown only to whoever ran the command.

Gains are only as fresh as each player's last WOM update; 🔃 Refresh WOM brings everyone up to date first. "Last active" counts any stat change WOM saw, boss kills included, not just XP.

Rank emojis are the bot's own application emojis (uploaded from `assets/icons/clan_ranks`), matched to ranks by name and loaded once. A rank with no emoji, or every rank if loading them fails, shows its name instead.

The group's ranks are loaded from WOM on startup for autocomplete and reused for 30 minutes. If they can't be loaded, autocomplete only suggests `None`; ranks can still be typed.

</details>

---

### 🤫 `/quietmembers` — Members Who Joined and Never Interacted

Lists server members who joined more than a number of days ago and have not sent a message, joined a voice channel or run a slash command since. It only reports: the bot does nothing to anyone. `days` is optional (default 7). **Requires** `DATABASE_URL`, `CLAN_ID`, `TEMPLAR_ROLE_ID` and `ADMIN_LOG_CHANNEL_ID`.

The report is always posted in the admin log; run from any other channel, you get a private link to it. It has a header (who checked and when, the totals, when tracking started, the backfill state and how many channels and threads the backfill couldn't read; before any run has finished, that count is marked as partial), then two lists, each its own message, oldest join first, 15 a page:

- **🔇 No activity recorded:** joined after tracking started, so the bot has been watching since they joined.
- **❔ Joined before tracking:** shown as **No messages or commands found** once a backfill has finished (voice before tracking is unknown), and **Unknown** until then.

Rows show the name, join date and days in the server, and mark 🔁 rejoined (more than one join in the bot's member history) and 📜 rules not accepted. The header has **🔄 Update** and **📄 Export all**; each list has **◀ Prev**, **Next ▶** and **📄 Export**. Any Templar can use them. Exports are private `.xlsx` files, and a copy is saved in `data/exports/` (the newest 5 from this command are kept). A new report replaces the previous one. If one of its list messages is deleted, Update posts the report again. After a restart, pages and exports say the list has expired; Update still works. If Discord returns less than 90% of the member list, no report is posted.

<details>
<summary><strong>What counts as activity</strong></summary>

Only **times** are saved (the first and latest of each kind per person), never message content.

- A message, including a reply. Join, boost, pin and other system notices don't count.
- Joining a voice channel. Moving, muting and deafening don't count, except moving from the honeypot voice channel into another one. Anyone already in voice when the bot starts is counted.
- A slash or context menu command: TangleBot's own (including refused and failed ones), and other bots' when their reply is public. Another bot's private reply can't be seen.

Reactions, buttons and menus don't count. DMs, other servers, bots and the honeypot channels are ignored. A rejoin starts again: only activity since the latest join counts.

Tracking runs whenever `DATABASE_URL` and `CLAN_ID` are set. The first activity of each kind is saved at once, then at most hourly. Activity while the bot or the database is down is missed; a later backfill can recover messages and public command replies, not voice joins.

</details>

---

### 🗄️ `/activitybackfill` — Past Activity (one time)

Fills in activity from before tracking, from channel history and the command log. Owner only. It is loaded only while `ACTIVITY_BACKFILL_ENABLED=true`. **Also requires** `DATABASE_URL`, `CLAN_ID`, `OWNER_ROLE_ID` and `ADMIN_LOG_CHANNEL_ID`. Every subcommand posts to the admin log.

| Subcommand | What it does |
|---|---|
| `check` | Lists the channels the bot can't (fully) read. Reads no messages. |
| `start` | Starts a run, or continues a stopped or incomplete one. After a finished run, starts a new full pass. |
| `status` | The current state, progress and the channels it can't read. |
| `stop` | Stops the run after its current request and posts the summary. |

**Permissions:** the bot needs **View Channel** and **Read Message History** wherever it should look, **Connect** for voice and stage text chats, and **Manage Threads** to read private threads it hasn't joined. `check` names each channel missing one of these. Threads inside a channel the bot can't view can't be listed or counted. A new `check` or `status` replaces the previous channel list; run summaries are kept. The lists have pages and an export, which expire on a restart.

It reads text, announcement, voice and stage chats, forum and media posts, and active and archived threads, back to the earliest join among current members. It saves its place as it goes. After a restart it waits for `start`. Continuing a run also reads what was sent since the pass began in channels and threads already read, so messages sent while the bot was down are not missed. A run is **finished** when every readable channel is done; channels it can't read are skipped and counted in the report. Any other error leaves it **incomplete**, and `start` retries those channels. Deleted messages and channels can't be seen.

**To use it:**

1. Set `ACTIVITY_BACKFILL_ENABLED=true` and restart. Add the command's Owner [visibility override](#command-visibility).
2. Run `/activitybackfill check`, fix the access that matters, and check again. The first time, compare the list with the server.
3. Run `/activitybackfill start` and read the summary. If channels failed, or you fixed more access, run `start` again.
4. Set `ACTIVITY_BACKFILL_ENABLED=false` and restart.

---

## Message Features

### KC and Drop Proof Intake

Watches submission channels for KC and drop proof posts and forwards valid ones to the site for manual review.

<details>
<summary><strong>Environment variables</strong></summary>

| Variable | Description |
|---|---|
| `SUPABASE_URL` | Supabase project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Used to look up `event_discord_channels`. |
| `SUPABASE_DISCORD_KC_INTAKE_URL` | Where submissions are sent. Can be overridden with `/submission setintakeurl`. |
| `DISCORD_KC_INTAKE_SECRET` | Shared secret sent with each submission. |

Set all four or none. Setting only some stops the bot at startup.

</details>

<details>
<summary><strong>How it works</strong></summary>

A channel is a submission channel if `event_discord_channels` has a row with its `channel_id` and `channel_kind = submission` (cached for a minute). Attach exactly one proof image. Use the tile title on the first line and the item or KC on the second line.

```text
Smash n poke
Earthbound Tecpatl
```

```text
Smash n poke
Starting KC: 1234
```

Use `Ending KC: 1256` for ending proof. The labelled formats below still work, including both tile and monster labels when a tile has more than one eligible monster.

For an event with Discord moderation enabled, new messages in the dedicated Review channel include Approve and Deny controls for manual, drop, and KC proofs. Approve starting KC before approving its ending proof. Discord reviewers must have a verified Discord login linked to an event manager account. The bot uses the existing submission configuration.

KC format (`Monster being Killed` is optional):

```text
Task name on Board: <tile title>
Monster being Killed: <monster name>
Starting or Ending: Starting
Starting Kill Count: 1234
```

Drop format:

```text
Task name on Board: <tile title>
Item Dropped: <item name>
```

Each submission needs exactly one image. For ending KC, `Starting or Ending: Ending`, `Ending Kill Count: 1234` or `Kill Count: 1234` all work. Invalid submissions get a reply with the formats. If the Supabase lookup fails, the bot asks the user to try again.

</details>

---

### Announcement Channel Cleanup

When a followed announcement's original post is deleted, Discord replaces the local copy with `[Original Message Deleted]`. The bot deletes those messages in `ANNOUNCEMENT_CHANNEL_ID`. It needs **Manage Messages** there. Leave the variable blank to disable.

---

### Honeypot Channel Trap

Turns one or more channels into traps for scam bots and compromised accounts.

<details>
<summary><strong>How it works</strong></summary>

On startup each trap channel is cleared and a warning is posted. When anyone (except bots) posts there, the bot:

1. Times them out for 1 week.
2. Deletes the message, keeping up to 10 of its images.
3. Posts a report with the images to `ADMIN_LOG_CHANNEL_ID`, with two buttons:
   - **Ban & Delete Messages** — bans the account and has Discord delete their messages from the last 7 days in every channel and thread. If the ban fails, the bot instead deletes any of their messages among the last 100 in each channel it can see.
   - **False Positive (Un-Timeout)** — lifts the timeout.

Only Owners and Templars can use the buttons. After a click, the buttons are removed and the report records the action, who took it and when.

With `DATABASE_URL` set, every incident is also saved in the `honeypot_incidents` table (see [Database](#database)): the automatic timeout, the ban and the false positive, with who was involved, who pressed the button, the channel, and whether it worked. Only what happened is saved, never the message. `/profile member` shows a person's incidents.

`/honeypot testmode true` turns on test mode: the trap still reports and the buttons still work, but nobody is timed out, banned or has messages deleted. `/honeypot testmode false` turns it off, and `/honeypot status` shows the current mode.

</details>

<details>
<summary><strong>Environment variables</strong></summary>

| Variable | Required | Description |
|---|---|---|
| `HONEYPOT_CHANNEL_ID` | One of these two | A text channel to trap. |
| `HONEYPOT_VOICE_CHANNEL_ID` | One of these two | A voice channel's text chat to trap. |
| `ADMIN_LOG_CHANNEL_ID` | Recommended | Where reports go. Without it the poster is still timed out, but nothing is reported. |
| `OWNER_ROLE_ID` / `TEMPLAR_ROLE_ID` | Recommended | Who can use the buttons and `/honeypot` (if neither is set, no one can use the buttons and `/honeypot` isn't loaded). |

`/honeypot` is only loaded when a trap channel is set.

> The bot needs **Manage Messages** in each trap channel, **Moderate Members** for timeouts, and **Ban Members** for the ban button.

</details>

---

## Setup

### Prerequisites

- [Node.js](https://nodejs.org/) 22 or later (or Docker)
- A Discord application and bot token from [discord.com/developers](https://discord.com/developers/applications)
- **Server Members Intent** and **Message Content Intent** enabled for the bot. It requests both at startup and can't log in without them.

### Install

```bash
cd Tanglebot
npm install
cp .env.example .env
```

### Command visibility

Discord only lets a bot hide a slash command by permission. Staff-only commands are registered with `default_member_permissions` set to `0`, so only server admins see them until a role is allowed in. The bot still checks the real role (Templar, Coordinator, etc.) when a command runs, so this only controls what shows up in the command picker.

Role-based visibility is set by a server admin in **Server Settings > Integrations > TangleBot**. Those overrides survive the bot's re-register on startup as long as a command's name doesn't change. Visibility is per top-level command, not per subcommand, so `/submission` is shown or hidden as a whole.

Add these overrides once:

- **Templar:** `/pethighscore`, `/refreshboards`, `/stalemembers`, `/quietmembers`, `/weeklyannounce`, `/weeklycomp`, `/honeypot`, `/submission`
- **Owner:** `/memberdata`, `/dbstatus`, `/activitybackfill` (while it is switched on)
- **Coordinator:** `/spinwheel`, `/commandlog`, `/profile`, `/history`, `/bank`
- **Logs:** `/logs`

Owner also holds Templar, so it needs no separate override for the Templar commands. Logs is a separate role, outside Owner > Templar > Coordinator, so staff who should read the logs need the Logs role too. A renamed or new staff command needs its override added once. Admins always see every command.

### Admin commands post

The bot keeps a static post in a staff channel that lists every staff command it loaded. It opens with one start page message: an overview, then a section for each role (Owner, Templar, Coordinator, Logs, server admins) with just the command names by category, each linking to its own message. After the start page, every command has its own message (so it can be forwarded on its own) with an example and short option descriptions; its footer names the role and category. A command that several roles can use (such as `/pethighscore`) is listed once, under the lowest of them, and a subcommand that needs a higher role (such as `/pethighscore new`) is marked "Access: Owner only". Commands everyone can use are not listed. It is rebuilt on startup and only edits the messages when something changed; each role's start message mentions the role (without pinging) and the role's colour is used throughout.

Setup:

1. Create a staff channel only the bot can post in.
2. Give the bot **View Channel**, **Send Messages**, **Embed Links** and **Read Message History** there.
3. Set `ADMIN_COMMANDS_CHANNEL_ID` to the channel's ID. Leave it unset to turn the post off.

The roles are named by `OWNER_ROLE_ID`, `TEMPLAR_ROLE_ID`, `COORDINATOR_ROLE_ID` and `LOGS_ROLE_ID`. If the channel changes or a message is deleted, the bot reposts the whole post. The message IDs are kept in `data/state/admin-commands-post.json`.

### Adding a new command

Fill in the command's optional `help` export so it appears in the admin commands post: `category`, `access` (a role name, or a map by subcommand path such as `{ '': 'Templar', new: 'Owner' }`), `examples` (by subcommand path, `''` for a command without subcommands) and `options` (short text for options whose Discord description is over about 60 characters). A test fails if a staff command has no `access`, or if a key no longer matches a subcommand or option after a rename. New staff commands are hidden by default (`setDefaultMemberPermissions(0)`), list their role in `requiredEnv` so they don't load without it, and check it when they run with `refuseWithoutRole` from `src/utils/roleCheck.js`.

### Environment variables

Each feature's variables are listed in its section above. These are the base ones:

| Variable | Description |
|---|---|
| `DISCORD_BOT_TOKEN` | Required. The bot won't start without it. |
| `CLIENT_ID` | Your application ID. |
| `CLAN_ID` | Your server ID. With `CLIENT_ID`, used to register the slash commands. Also used for the leaderboards and the `LFG-` role sync. |
| `ADMIN_LOG_CHANNEL_ID` | Optional. Staff channel for alerts, logs and the "Bot is online" message (which pings `OWNER_ROLE_ID` if set). |

### Database

`/bank`, `/pethighscore` and `/refreshboards` store their data in PostgreSQL (tested with `postgres:17-alpine`). The database also holds each member's clan history and a log of every command run, ready for more clan data later. For how the data is organised, and how to add to it, see [DATABASE.md](DATABASE.md).

| Variable | Description |
|---|---|
| `DATABASE_URL` | `postgres://<user>:<password>@<host>:5432/<database>`. In Docker Compose the host is the database service's name, e.g. `postgres://tanglebot:<password>@tanglebot-db:5432/tanglebot`. Required for `/bank`, `/pethighscore` and `/refreshboards`. |
| `LOG_RETENTION_DAYS` | Optional. Days of log files to keep in `data/logs/`, including today (default 14, `0` keeps everything, `-1` turns the log files off). |
| `COMMAND_LOG_RETENTION_DAYS` | Optional. Days of command log to keep (default 365, `0` keeps everything). |
| `MEMBER_SYNC_INTERVAL_MINUTES` | Optional. Minutes between automatic Wise Old Man syncs (default 60, `0` for manual only). Needs `WOM_GROUP_ID`. |
| `DB_HEALTH_CHECK_SECONDS` | Optional. Seconds between [database health checks](#database) (default 60, `0` turns the checks and their alerts off). |
| `DB_HEALTH_FAILURES_BEFORE_ALERT` | Optional. Failed checks in a row before the down alert (default 3). |
| `DB_HEALTH_REMINDER_MINUTES` | Optional. Minutes between reminders while the database stays down (default 60, `0` for none). |

<details>
<summary><strong>Migrations</strong></summary>

On startup, before any command loads, the bot applies every `Tanglebot/migrations/NNN_name.sql` file not yet listed in the `schema_migrations` table, in order, each in its own transaction, and logs each one it applied. If a migration fails, startup stops with the file's name and the database's error. Applied files are never changed; a schema change is a new numbered file.

- `001_high_scores.sql`: `members`, `donations`, `donation_log`, `pets`, `member_pets`, `pet_log`.
- `002_member_history.sql`: the pet catalog's display order. (It used to also create `member_names` and `member_stays`; that history is now in `member_events`, so fresh installs no longer create them.)
- `003_command_log.sql`: `command_log`.
- `004_command_log_name_and_denied.sql`: the `discord_name` column on `command_log`, and the `denied` status.
- `005_accounts_and_events.sql`: `accounts` (OSRS accounts from Wise Old Man) and `member_events` (clan history).
- `010_bot_state.sql`: `bot_state` (a copy of small state files).
- `011_member_activity.sql`: `member_activity` (when each person was first and last active).
- `009_honeypot_incidents.sql`: `honeypot_incidents` (the honeypot log).
- `008_competitions.sql`: `competitions` and `competition_results` (finished WOM competitions and how each player did).
- `007_milestone_source.sql`: allows the `bot` source on `member_events`, for milestones.
- `006_discord_history_in_events.sql`: copies the Discord name and server history from `member_names` and `member_stays` into `member_events`, and adds the `member_overview` view. The two old tables are left in place; see [DATABASE.md](DATABASE.md) for dropping them once the copy is checked.

</details>

<details>
<summary><strong>Command log</strong></summary>

Every slash command run is recorded: who ran it (their Discord ID and their name, so the log reads easily), which command and subcommand, the options they gave (long text is cut to 200 characters; options named like a URL, token, secret, key or password are not stored), the channel, when, how long it took, and the result:

| `status` | Meaning |
|---|---|
| `ok` | The command ran. |
| `error` | The command threw an error, isn't loaded, or reported an error itself (`/bank`, `/pethighscore`, `/commandlog` and `/dbstatus` do). For `/bank`, a save that fails when **Confirm** is pressed is its own row, `bank <subcommand> confirm`. |
| `denied` | The person didn't have the role for it. Recorded for every staff command that checks a role. |

A command that catches its own error and replies normally is recorded as `ok`.

With `DATABASE_URL` set the log is the `command_log` table, and the [`/commandlog`](#-commandlog--who-ran-what) command reads it. Without it, one JSON line per run is appended to `Tanglebot/data/command-log.jsonl`. Autocomplete, buttons and menus aren't logged. A failed log write is logged to the console and never affects the command.

The name is the person's server display name when the command ran (their account name if that isn't available), so it can differ from their name today. Rows from before `004_command_log_name_and_denied.sql` have no name.

**Retention:** once a day the bot deletes rows older than `COMMAND_LOG_RETENTION_DAYS` (default 365; `0` keeps everything). The `.jsonl` file isn't pruned.

```sql
-- the last 50 runs
select created_at, discord_name, discord_id, command, options, status, error from command_log order by id desc limit 50;
-- everything one person ran
select created_at, discord_name, command, options, status from command_log where discord_id = '<id>' order by id desc;
-- failures and refusals in the last week
select created_at, discord_name, discord_id, command, status, error from command_log where status <> 'ok' and created_at > now() - interval '7 days' order by id desc;
```

</details>

<details>
<summary><strong>Backups (example)</strong></summary>

Back up the database regularly; it holds the only copy of the high scores, the clan bank (with its proof images), member history and command log. If you already have a backup job, keep using it. This is an example for the host that runs Docker, using the `tanglebot-db` container:

```bash
#!/bin/sh
# /usr/local/bin/backup-tanglebot.sh: a compressed dump, keeping the last 14 days
set -e
mkdir -p /backups
docker exec tanglebot-db pg_dump -U tanglebot -d tanglebot -Fc > /backups/tanglebot-$(date +%F).dump
find /backups -name 'tanglebot-*.dump' -mtime +14 -delete
```

Run it nightly from cron (`crontab -e`): `15 3 * * * /usr/local/bin/backup-tanglebot.sh`. `docker exec` runs inside the container, so no password is needed. Copy the dumps off the host as well.

`/bank` proof images are stored in the database (`transaction_proofs`), so they are in every dump and the dumps grow with them. A screenshot is usually 0.2–2 MB, so hundreds of them add a few hundred MB. To see how much they take: `select pg_size_pretty(sum(size_bytes)) from transaction_proofs;`

**Test a restore** into a scratch database, so you know the backups work, without touching the live one:

```bash
docker exec tanglebot-db createdb -U tanglebot tanglebot_restore_test
docker exec -i tanglebot-db pg_restore -U tanglebot -d tanglebot_restore_test < /backups/tanglebot-2026-11-10.dump
docker exec tanglebot-db psql -U tanglebot -d tanglebot_restore_test -c "select count(*) from members;"
docker exec tanglebot-db dropdb -U tanglebot tanglebot_restore_test
```

To restore over the live database, stop the bot first, then use `pg_restore --clean --if-exists -d tanglebot` instead of the scratch database.

</details>

<details>
<summary><strong>Database health alerts</strong></summary>

While the bot runs, it checks the database every `DB_HEALTH_CHECK_SECONDS` (default 60) with `select 1`. A check that gets no answer within 5 seconds counts as failed. `/dbstatus` shows the latest result.

- **Down alert:** after `DB_HEALTH_FAILURES_BEFORE_ALERT` failed checks in a row (default 3, so about 3 minutes; a quick database restart sends nothing), a red "Database unreachable" embed goes to `ADMIN_LOG_CHANNEL_ID`, pinging `OWNER_ROLE_ID` if set. It gives the error in plain words (refused, host not found, timed out, login failed, database missing, too many connections, shutting down), when it started, the host and database (never the password), and what doesn't work until it is back: `/bank`, `/pethighscore`, `/refreshboards`, `/history`, `/profile`, `/commandlog`, `/memberdata`, the automatic WOM sync and the command log.
- **Reminders:** while it stays down, one "Database still unreachable" reminder every `DB_HEALTH_REMINDER_MINUTES` (default 60, `0` for none).
- **Recovery:** on the first good check after an alert, a green "Database reachable again" embed with how long it was down. If it recovers before the alert, nothing is sent.
- **Sooner checks:** when a command fails with a connection error, or the pool reports a lost connection, the bot checks straight away (at most once every 10 seconds) instead of waiting for the next check. The alert still needs the failures in a row.
- **Startup alert:** if the database can't be reached when the bot starts, a migration file fails, or a state file can't be moved into `data/state/` (with or without a database), the bot posts "Bot did not start" with the reason to the admin log (through Discord's API, without logging in), then exits as before. Docker restarts it, so this is sent at most once an hour; the last send time is kept in `data/startup-alert.json`.
- **Docker health:** each check writes `data/health.json`. The image's `HEALTHCHECK` runs `node src/healthcheck.js` every 60 seconds, which fails when that file is older than 3 check intervals or says the database is down, so `docker ps` shows the bot as `healthy` or `unhealthy`. With `DB_HEALTH_CHECK_SECONDS=0` it always passes.

A bot process that has died, or hangs, can't post anything. The Docker health status covers that: point Uptime Kuma, or whatever monitors the host, at the container's health to be told about it.

To test it, stop the database container for about 5 minutes: the alert comes after about 3 minutes, the recovery once it is started again, and `docker ps` shows `unhealthy` and then `healthy`. With the database stopped, restarting the bot sends one "Bot did not start" message, not one per restart.

</details>

<details>
<summary><strong>Clan accounts and history (Wise Old Man)</strong></summary>

The clan's Wise Old Man group is copied into two tables, so you can query who is in the clan, their rank, and how it has changed:

- **`accounts`:** one row per OSRS account. It holds the name, WOM's player ID, the current rank, whether they are in the group (`active`) or have `left`, the dates WOM added them and the RuneLite plugin reported their clan join, their first join date (the earliest of those and their first join event), and their leave date. `member_id` is for linking an account to a Discord person; nothing fills it in yet, so it is empty.
- **`member_events`:** the history, one row per change: `joined`, `left`, `rank_changed` (old and new rank) and `name_changed` (old and new name), with the date it happened. A member who left and came back has a `joined` after a `left`.

**First sync (by hand, from Discord):**
1. `/memberdata preview` reads WOM and shows how many accounts and events would be saved. Nothing is saved.
2. `/memberdata sync confirm:True` saves them and checks the result against WOM.
3. `/memberdata verify` repeats the check whenever you like.

After the first sync, the bot syncs by itself every `MEMBER_SYNC_INTERVAL_MINUTES` (default 60; `0` turns it off). If an automatic sync fails, the admin log channel (`ADMIN_LOG_CHANNEL_ID`) gets a ⚠️ message with the reason and when it started failing. While it keeps failing the alert repeats at most every 6 hours, and a ✅ message says when it works again. A sync that overlaps a manual one is skipped quietly, not reported. `/memberdata status` shows how the last automatic run went. Before the first manual sync it does nothing, so the first full read is always checked by a person. Each automatic sync only reads the recent history. WOM's history only goes back to when the group started being tracked, so earlier joins are not known.

```sql
-- current members by rank
select wom_role, count(*) from accounts where status = 'active' group by wom_role order by count(*) desc;
-- one account's history (WOM names are lower case)
select e.occurred_at, e.kind, e.old_value, e.new_value from member_events e join accounts a on a.id = e.account_id
  where a.username = lower('Some Name') order by e.occurred_at;
-- who left in the last 30 days
select rsn, wom_role, left_at from accounts where status = 'left' and left_at > now() - interval '30 days' order by left_at desc;
-- the latest name changes
select a.rsn, e.old_value, e.new_value, e.occurred_at from member_events e join accounts a on a.id = e.account_id
  where e.kind = 'name_changed' order by e.occurred_at desc limit 20;
```

</details>

<details>
<summary><strong>State files (a copy in the database)</strong></summary>

Some of the bot's small state lives in files in `Tanglebot/data/state/`. With `DATABASE_URL` set, these files are also kept in the `bot_state` table (the key is the file name, the value is its JSON), so a lost or wiped `data/` folder doesn't lose them:

- the leaderboard message IDs (`pethighscores_message.json`, `donationhighscores_message.json`), the check book summary message ID (`checkbook.json`), the `/stalemembers` and `/quietmembers` list message IDs, activity tracking and backfill progress (`member-activity.json`), the LFG start post ID, the open LFG groups (`lfg-groups.json`), the scheduled weekly announcements (`weeklyannounce.json`), the honeypot test mode, the intake URL override and the last accepted submission.

How it works: at startup the bot loads the table. A file that has no row yet is copied into it, and a row whose file is missing is written back to disk (the log says how many). While running, every change is written to the file as before and to the table. The files stay current, so removing `DATABASE_URL` works without any step, and without `DATABASE_URL` nothing changes at all. If the table can't be read at startup, the bot logs it and uses the files.

**The weekly announcements are always read from the file**, not from memory: their "send once" check relies on a running bot and a new one (during a deploy) seeing each other's changes through the shared file. The table is only a copy of them to restore from, so a lost `data/` folder doesn't lose the scheduled posts. Every other mirrored file is read from memory once loaded.

```sql
select key, updated_at, value from bot_state order by key;
```

The intake URL override is stored too, so treat database backups as sensitive.

**Upgrading from a version that kept these files directly in `data/`:** the bot moves them into `data/state/` at startup, after the database migrations. Exports from `data/stalemembers-exports/` and `data/quietmembers-exports/` move into `data/exports/`, and an old folder is removed once empty. Nothing is overwritten. If a state file can't be moved, the bot logs why, alerts the admin log and doesn't start. If a state file is in both places, the one modified last is used and the other is kept in `data/state/` as `*.superseded` (with the database, its saved value is still the one used, except for the weekly announcements). An export that can't be moved stays where it is, with a warning, and is tried again at the next start.

For this upgrade, stop the old bot before starting the new one. The two read the weekly announcements from different places, so running both at once could send one twice. With Docker Compose: `docker compose build <service>`, `docker compose stop <service>`, back up `data/`, then `docker compose up -d <service>`. To go back to the older version, stop the bot and move the files in `data/state/` (not the `*.superseded` ones) back into `data/` before starting it.

</details>

<details>
<summary><strong>Honeypot incidents</strong></summary>

Each time the [honeypot](#honeypot-channel-trap) trips, and each time staff press its buttons, one row is saved in `honeypot_incidents`:

- **`action`:** `timeout` (the automatic one-week timeout when someone posts in the trap), `ban` or `false_positive` (the admin buttons).
- **`outcome`:** `done`, `failed` (the reason is in `details.error`), `skipped` (the poster was not a known server member, so nobody was timed out) or `test` (test mode, nothing happened; `test_mode` is true).
- Who: the person (`discord_id`, `discord_name`), and for button presses who pressed it (`by_discord_id`, `by_discord_name`). There are no foreign keys, so a banned or departed person is still recorded.
- `details`: for the automatic timeout, how many images were attached and whether the trap message was deleted; for a failed ban, how many messages the fallback scan deleted. **The message text and images are never saved.**

Without `DATABASE_URL` nothing is saved (the admin log post is unchanged). `/profile member` shows a person's real (non-test) incidents.

```sql
-- the latest incidents
select created_at, discord_id, coalesce(discord_name, m.display_name) as name, action, outcome, by_discord_name
  from honeypot_incidents h left join members m on m.discord_id = h.discord_id
  where not test_mode order by h.id desc limit 20;
-- repeat offenders
select discord_id, count(*) from honeypot_incidents where action = 'timeout' and not test_mode group by discord_id having count(*) > 1;
```

</details>

<details>
<summary><strong>Competitions</strong></summary>

Finished clan competitions from Wise Old Man are saved in two tables:

- **`competitions`:** one row per competition: its WOM ID, title, metric(s), start and end, how many players took part and the total gained.
- **`competition_results`:** one row per player who gained anything: their place, what they gained, and their account. A tie shares a place and the next place is skipped (a tie for 2nd leaves no 3rd), the same as the weekly winners post.

Run `/memberdata competitions` once by hand to save the history (a preview first, then `confirm:True`; repeat if it says some remain). After that the automatic sync saves each competition that has ended since. Competitions are saved once they have ended, so a running one is never half-saved. `/profile rsn` shows an account's record.

```sql
-- wins by account
select a.rsn, count(*) as wins from competition_results r join accounts a on a.id = r.account_id
  where r.rank = 1 group by a.rsn order by wins desc limit 10;
-- one competition's results
select r.rank, r.rsn, r.gained from competition_results r where r.wom_competition_id = 12345 order by r.rank, r.rsn;
```

</details>

<details>
<summary><strong>Milestones</strong></summary>

When a donation changes someone's highest tier, or a pet change makes them a Pet Master (or stops them being one), the bot records it as a person event in `member_events` (source `bot`):

- **`donation_tier_changed`:** the highest tier before and after (empty means no tier), with the new total.
- **`pet_master_reached`** and **`pet_master_lost`:** with the pet count at the time.

`/profile member` shows the latest ones. Milestones from before this existed are rebuilt from the logs with `/memberdata milestones` (a preview first, then `confirm:True`). Two limits: a tier already held at a member's starting total is dated to that, not to when it was reached (marked `"basis": "import"` in the event's `data`), and a member who was already a Pet Master before their first logged pet change has no known date.

```sql
-- a person's milestones
select occurred_at, kind, old_value, new_value from member_events
  where member_id = '<id>' and kind in ('donation_tier_changed', 'pet_master_reached', 'pet_master_lost') order by occurred_at;
-- who became a Pet Master recently
select m.display_name, e.occurred_at from member_events e join members m on m.discord_id = e.member_id
  where e.kind = 'pet_master_reached' order by e.occurred_at desc limit 10;
```

</details>

<details>
<summary><strong>Member history (Discord)</strong></summary>

While `DATABASE_URL` is set the bot keeps this for every server member (bots excluded), in addition to the high scores. It is stored as events in `member_events`, one row per change, belonging to a person (their Discord ID):

- **`display_name_changed`** (old and new name): live from the server, when a high score command saves the member, and in the leaderboard's display-name refresh.
- **`server_joined` and `server_left`:** being in the Discord server. A person is in the server when their latest one of these is `server_joined`; a rejoin is a `server_joined` after a `server_left`. Join dates come from Discord.
- **While the bot is down:** on startup the bot compares every server member with the database. Members it has never seen are added with their Discord join date, and members recorded as in the server who are gone get a `server_left` dated when the bot noticed. A member who left and rejoined entirely while the bot was down shows as one stay.

These are separate from the clan's own `joined` and `left` events on accounts (see above): leaving the Discord server and leaving the clan are different things.

The `member_overview` view has one row per person: name, donation total, pet count, whether they are in the server, their first server join, and their linked accounts (none yet).

```sql
-- a person's name history
select occurred_at, old_value, new_value from member_events
  where member_id = '<id>' and kind = 'display_name_changed' order by occurred_at;
-- when a person was in the server
select kind, occurred_at from member_events
  where member_id = '<id>' and kind in ('server_joined', 'server_left') order by occurred_at;
-- one place for a person
select * from member_overview where display_name ilike '%name%';
```

</details>

### Run

```bash
npm start
```

The bot registers its slash commands with your server each time it starts. `npm run deploy` registers them without starting the bot.

To run with Docker instead, use `docker compose up -d --build` from the repo root. It reads `Tanglebot/.env` and keeps `Tanglebot/data/` between restarts.

`Tanglebot/data/` is where the bot keeps its files (the database itself lives in PostgreSQL): `state/` (small state files), `exports/` (saved spreadsheet exports), `logs/`, `health.json`, `startup-alert.json`, `lfg-history.jsonl` and, only without `DATABASE_URL`, the command log (`command-log.jsonl`). The state files hold the leaderboard, `/stalemembers`, `/quietmembers` and admin commands post message IDs, open LFG groups, the LFG start post ID, activity tracking and backfill progress, honeypot test mode, the intake URL override, the last accepted submission, and the scheduled weekly announcements. With `DATABASE_URL` set, the state files are also kept in the database, so losing the folder doesn't lose them (see [Database](#database)). The other files are only in `data/`.

**Log files:** everything the running bot logs to the console is also saved to `Tanglebot/data/logs/`, one file per day (`bot-YYYY-MM-DD.log`), with the time, its offset from UTC and the level on each entry. Restarts add to the same day's file. The last `LOG_RETENTION_DAYS` days are kept, including today (default 14, `0` keeps everything); the bot deletes older files at startup and on its first entry of a new day. The value must be a whole number; anything else, such as `1,000`, means 14, and values over 36500 are treated as 36500. If an old file can't be deleted, logging carries on and a `[FileLog]` warning names it. Days and times follow the bot's clock, which is UTC in Docker. The console and `docker logs` output is unchanged. The files also record crashes, Node warnings, Discord connection warnings, errors, disconnects, reconnects and rate limits (lines marked `[Discord]`), the output of `npm run deploy`, and the result of every health check (`[Healthcheck]`, one a minute in Docker). A Discord client error, such as one from an event handler that fails without catching it, is logged and the bot keeps running. Tokens in Discord interaction and webhook URLs are written as `[redacted]` in the files (not in the console). A line inside an entry that starts like a new entry (date, time, offset and `[LEVEL]`) is written with one leading space, so it is not read as a separate entry. Other logged details, including message text in a failed Discord request, are kept as printed, so share log files with care. [`/logs`](#-logs--recent-bot-logs) shows recent entries in Discord. The log files are not copied to the database. Set `LOG_RETENTION_DAYS=-1` to turn them off: nothing more is written, files already there are left, and the console output is unchanged. A changed value applies when the bot restarts. With Docker, run `docker compose up -d`, which recreates the container; `docker compose restart` doesn't reread `.env`.

---

## Built With

- [discord.js](https://discord.js.org/) v14
- [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas) and [gif-encoder-2](https://github.com/benjaminadk/gif-encoder-2) — the `/spinwheel` GIF
- [pg](https://node-postgres.com/) — PostgreSQL for the high score commands and member history
- [@wise-old-man/utils](https://github.com/wise-old-man/wise-old-man) — Wise Old Man API client
- [Claude by Anthropic](https://claude.ai/) — AI-assisted development

---

## License

[MIT](LICENSE)

### PR review regression checks

Run `cd Tanglebot && npm test` with Node 20 or newer. These offline tests use mocked Discord and Supabase clients; no roles, messages, or live accounts are changed. They cover role cleanup, duplicate identities, missing IDs, permission failures, private defaults, command opt-in, URL fallback, safe errors, phase aliases, and image-only intake signaling.

Submission intake accepts `Start`/`Starting` and `End`/`Ending`, including `Start or End:` and `Phase:` labels. Ordinary `Drop:`/`Boss:` chat without an image is ignored. Complete KC or drop submission text in a configured proof channel gets a missing-photo reminder; proof still requires exactly one image. The matching website intake supports loose task/item/monster matching and either task or monster names; its deployment was confirmed by the operator during the PR review. These review fixes require no new website Edge Function or database migration. Keep backend deployment ahead of bot rollout when installing elsewhere.

Linking commands display known actionable account-validation messages from HTTP 400 / `P0001` responses. Authentication, server, and unexpected database errors stay private, and each service failure is logged once. GIM synchronization only checks editability for roles that actually need adding/removing, and overlapping runs receive an explicit already-running reply.
