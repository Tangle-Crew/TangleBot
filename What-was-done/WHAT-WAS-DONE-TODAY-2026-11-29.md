# Work log · 2026-11-29

- Added two-line Discord item and KC proof formats to the existing intake parser and help. Kept labelled and monster-based formats and added checks for invalid KC numbers and conflicting fields.
- Updated the README and added parser regression cases. All five targeted intake tests passed.
- The full bot suite reported missing local dependencies. No environment files changed and nothing was pushed or deployed.
- Discord moderation remains pending until the board backend has transactional moderation and scoring regression coverage.

## Review controls follow-up

- Routed submission review buttons and the required denial reason modal through the existing bot interaction handler. The backend validates event management access, Discord identity, and the originating review message before decisions.
- Manual and drop approvals and denials have an opt-in implementation. KC approvals, durable Discord message retries, and staging verification remain open.

## Daily log files

- The bot now copies its console output to `Tanglebot/data/logs/bot-YYYY-MM-DD.log`, one file per day, and keeps the last 14 days. Crash errors are saved too. Added tests and updated the README.
- Added `LOG_RETENTION_DAYS` (default 14, 0 keeps everything). The log files now also include health check results, `npm run deploy` output, Node warnings and Discord connection and rate limit events.
- `LOG_RETENTION_DAYS=-1` turns the log files off. The health check now loads `.env`.
- Fixed review findings in the log files: a stuck old file no longer stops logging, bad or huge `LOG_RETENTION_DAYS` values no longer delete logs, Discord URL tokens are redacted, `npm run deploy` no longer deletes old logs, and an event discord.js never sends is no longer listened for.
- After an audit: log entries show the UTC offset, the log tests ignore a shell `LOG_RETENTION_DAYS`, added tests for the Discord logging, and the README covers applying the setting in Docker and Discord client errors.

## Data folder tidy-up

- The state files now live in `data/state/`, and `/stalemembers` and `/quietmembers` save their exports to `data/exports/`. Files in the old places move at startup without overwriting anything. A state file that can't be moved stops startup and alerts the admin log. Added tests and updated the README, DATABASE.md, KNOWN-ISSUES.md and `.env.example`. Not yet deployed; the upgrade needs the old bot stopped first.
- After a code review: a failed move now puts the current state file back, and the README and two comments were corrected. Added tests for the failed move.
