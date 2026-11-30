# Work log · 2026-11-29

- Added two-line Discord item and KC proof formats to the existing intake parser and help. Kept labelled and monster-based formats and added checks for invalid KC numbers and conflicting fields.
- Updated the README and added parser regression cases. All five targeted intake tests passed.
- The full bot suite reported missing local dependencies. No environment files changed and nothing was pushed or deployed.
- Discord moderation remains pending until the board backend has transactional moderation and scoring regression coverage.

## Review controls follow-up

- Routed submission review buttons and the required denial reason modal through the existing bot interaction handler. The backend validates event management access, Discord identity, and the originating review message before decisions.
- Manual and drop approvals and denials have an opt-in implementation. KC approvals, durable Discord message retries, and staging verification remain open.
