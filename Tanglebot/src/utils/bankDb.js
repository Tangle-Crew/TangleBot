const database = require('./database');
const highScoresDb = require('./highScoresDb');
const { databaseConfigured } = require('./commandAvailability');
const { formatNumber } = require('./common');

const { MAX_TOTAL_GP } = highScoresDb;

// Advisory lock key held by every ledger write.
const BANK_LOCK_KEY = 7_265_012;
const PAGE_SIZE = 10;
const REASON_MAX = 200;
const NAME_MAX = 100;
// Competitions offered for a payout: the newest saved.
const RECENT_COMPETITIONS = 5;

// Kinds a command can record (void rows are written only by voidTransaction).
// sign: 1 money in, -1 money out, 0 either. member/pot: 'required', 'none', or optional when unset.
const KIND_RULES = {
  donation:   { sign: 1, member: 'required', pot: 'none' },
  buy_in:     { sign: 1, member: 'required', pot: 'required' },
  income:     { sign: 1 },
  payout:     { sign: -1, member: 'required' },
  expense:    { sign: -1 },
  adjustment: { sign: 0, member: 'none', pot: 'none' },
};
const KINDS = [...Object.keys(KIND_RULES), 'void'];

// A refusal whose message is shown to the person who ran the command.
class BankError extends Error {}

// The trimmed text, or a BankError if it is blank or longer than max.
function cleanText(value, label, max) {
  const text = String(value ?? '').trim();
  if (!text) throw new BankError(`${label} is required.`);
  if (text.length > max) throw new BankError(`${label} can be at most ${max} characters.`);
  return text;
}

const cleanReason = reason => cleanText(reason, 'A reason', REASON_MAX);

// Throws a BankError if the entry breaks its kind's rules (the table checks the same).
function checkEntry({ kind, amountGp, memberId, potId }) {
  const rule = KIND_RULES[kind];
  if (!rule) throw new BankError(`Unknown kind "${kind}".`);
  if (Math.abs(amountGp) > MAX_TOTAL_GP) {
    throw new BankError(`One entry can be at most ${formatNumber(MAX_TOTAL_GP)} GP, so that is probably a typo.`);
  }
  if (!Number.isSafeInteger(amountGp) || amountGp === 0) throw new BankError('The amount must be a whole number of GP, not 0.');
  if (rule.sign === 1 && amountGp < 0) throw new BankError('This kind of entry is money in, so the amount must be positive.');
  if (rule.sign === -1 && amountGp > 0) throw new BankError('This kind of entry is money out, so the amount must be negative.');
  if (rule.member === 'required' && !memberId) throw new BankError('This kind of entry needs a member.');
  if (rule.member === 'none' && memberId) throw new BankError('This kind of entry has no member.');
  if (rule.pot === 'required' && !potId) throw new BankError('This kind of entry needs a pot.');
  if (rule.pot === 'none' && potId) throw new BankError('This kind of entry has no pot.');
}

// Why a transaction can't be voided, or null if it can.
function voidRefusal(tx) {
  if (!tx) return 'There is no entry with that ID.';
  if (tx.kind === 'void') return `#${tx.id} is itself a void. Record a new entry instead.`;
  if (tx.voidedById) return `#${tx.id} was already voided by #${tx.voidedById}.`;
  return null;
}

// Why voiding donation tx would take the member's total below their base, or null. breakdown is
// donationBreakdown's result for the member.
function baseRefusal(tx, breakdown) {
  if (breakdown.total - tx.amountGp >= breakdown.base) return null;
  return `Voiding #${tx.id} would take <@${tx.memberId}>'s donation total below their base of ${formatNumber(breakdown.base)} GP (from before the bank).`;
}

const num = value => (value == null ? 0 : Number(value));
const idOrNull = value => (value == null ? null : Number(value));

// The columns every transaction read returns (never proof bytes).
const TX_SELECT = `
  select t.id, t.kind, t.amount_gp, t.member_id, t.pot_id, t.wom_competition_id, t.paid_to, t.reason,
    t.donation_log_id, t.voids_id, t.by_discord_id, t.occurred_at, t.recorded_at, t.checkbook_message_id,
    m.display_name as member_name, p.name as pot_name, p.status as pot_status,
    c.title as competition_title, o.kind as original_kind, v.id as voided_by_id,
    (select count(*) from transaction_proofs tp where tp.transaction_id = t.id) as proof_count
  from clan_transactions t
  left join members m on m.discord_id = t.member_id
  left join event_pots p on p.id = t.pot_id
  left join competitions c on c.wom_competition_id = t.wom_competition_id
  left join clan_transactions o on o.id = t.voids_id
  left join clan_transactions v on v.voids_id = t.id`;

function mapTx(r) {
  return {
    id: Number(r.id),
    kind: r.kind,
    amountGp: Number(r.amount_gp),
    memberId: r.member_id ?? null,
    memberName: r.member_name ?? null,
    potId: idOrNull(r.pot_id),
    potName: r.pot_name ?? null,
    potStatus: r.pot_status ?? null,
    womCompetitionId: r.wom_competition_id ?? null,
    competitionTitle: r.competition_title ?? null,
    paidTo: r.paid_to ?? null,
    reason: r.reason,
    donationLogId: idOrNull(r.donation_log_id),
    voidsId: idOrNull(r.voids_id),
    originalKind: r.original_kind ?? null,
    voidedById: idOrNull(r.voided_by_id),
    byDiscordId: r.by_discord_id,
    occurredAt: r.occurred_at,
    recordedAt: r.recorded_at,
    checkbookMessageId: r.checkbook_message_id ?? null,
    proofCount: num(r.proof_count),
    ...(r.balance_after !== undefined ? { balanceAfter: num(r.balance_after) } : {}),
  };
}

function mapPot(r) {
  return {
    id: Number(r.id),
    name: r.name,
    status: r.status,
    reason: r.reason,
    closeReason: r.close_reason ?? null,
    byDiscordId: r.by_discord_id,
    closedBy: r.closed_by ?? null,
    createdAt: r.created_at,
    closedAt: r.closed_at ?? null,
  };
}

// Builds the store on top of getDb() (a pg Pool or anything with connect/query). donations is the
// donation store whose touchMember and applyDonationChange run inside the bank's transactions.
function createStore(getDb, donations = highScoresDb) {
  const transaction = fn => database.withTransaction(fn, getDb());
  const query = (sql, params) => getDb().query(sql, params);
  const lock = client => client.query('select pg_advisory_xact_lock($1)', [BANK_LOCK_KEY]);
  const balanceOn = async db => num((await db.query('select coalesce(sum(amount_gp), 0) as balance from clan_transactions')).rows[0]?.balance);

  // A member's donation total split into its base (the total before /bank recorded donations) and
  // what was recorded through the bank (donations and their voids, which carry a donation_log_id).
  async function donationBreakdownOn(db, memberId) {
    const { rows } = await db.query(
      `select coalesce((select total_gp from donations where discord_id = $1), 0) as total,
         coalesce((select sum(amount_gp) from clan_transactions where member_id = $1 and donation_log_id is not null), 0) as via_bank`,
      [memberId]
    );
    const total = num(rows[0]?.total);
    const viaBank = num(rows[0]?.via_bank);
    return { total, viaBank, base: total - viaBank };
  }

  async function requireOpenPot(client, potId) {
    const { rows } = await client.query('select id, name, status from event_pots where id = $1 for update', [potId]);
    if (!rows.length) throw new BankError('That pot does not exist.');
    if (rows[0].status !== 'open') throw new BankError(`The pot "${rows[0].name}" is closed.`);
  }

  // Saves proofs ({ filename, contentType, sizeBytes, sha256, data }) for a transaction, skipping an
  // image it already has. Returns { saved, skipped, ids } (ids of the rows inserted).
  async function insertProofs(client, transactionId, proofs, reason, byDiscordId) {
    const ids = [];
    const seen = new Set();
    for (const p of proofs) {
      if (seen.has(p.sha256)) continue;
      seen.add(p.sha256);
      const res = await client.query(
        `insert into transaction_proofs (transaction_id, filename, content_type, size_bytes, sha256, data, reason, by_discord_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (transaction_id, sha256) do nothing
         returning id`,
        [transactionId, p.filename, p.contentType, p.sizeBytes, p.sha256, p.data, reason, byDiscordId]
      );
      ids.push(...res.rows.map(r => Number(r.id)));
    }
    return { saved: ids.length, skipped: proofs.length - ids.length, ids };
  }

  // ── Ledger ─────────────────────────────────────────────────────────────────

  async function getBalance() {
    return balanceOn({ query });
  }

  async function donationBreakdown(memberId) {
    return donationBreakdownOn({ query }, memberId);
  }

  // Records one entry with its proofs. member is { discordId, displayName, joinedAt } or null. A
  // donation also changes the member's donation total and writes its donation_log row.
  // Returns { id, balanceAfter, donation (the total's before/after, or null), proofs: { saved, skipped, ids } }.
  async function recordTransaction({
    kind, amountGp, member = null, potId = null, womCompetitionId = null, paidTo = null,
    reason, byDiscordId, occurredAt = null, proofs = [],
  }) {
    const text = cleanReason(reason);
    const paidToText = paidTo == null || String(paidTo).trim() === '' ? null : cleanText(paidTo, 'Paid to', NAME_MAX);
    checkEntry({ kind, amountGp, memberId: member?.discordId, potId });

    return transaction(async client => {
      await lock(client);
      if (potId) await requireOpenPot(client, potId);

      let donation = null;
      let donationLogId = null;
      if (kind === 'donation') {
        const change = await donations.applyDonationChange(client, {
          ...member, amount: amountGp, action: 'add', byDiscordId,
        }).catch(err => {
          throw err instanceof highScoresDb.DonationCapError ? new BankError(err.message) : err;
        });
        donation = { before: change.currentAmount, after: change.newAmount };
        donationLogId = change.donationLogId;
      } else if (member) {
        await donations.touchMember(client, member);
      }

      const inserted = await client.query(
        `insert into clan_transactions
           (kind, amount_gp, member_id, pot_id, wom_competition_id, paid_to, reason, donation_log_id, by_discord_id, occurred_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::timestamptz, now()))
         returning id`,
        [kind, amountGp, member?.discordId ?? null, potId, womCompetitionId, paidToText, text, donationLogId, byDiscordId, occurredAt]
      );
      const id = Number(inserted.rows[0].id);
      const proofResult = await insertProofs(client, id, proofs, text, byDiscordId);
      return { id, balanceAfter: await balanceOn(client), donation, proofs: proofResult };
    });
  }

  // Cancels entry id with a void row of the opposite amount, copying its member, pot, competition and
  // paid_to. A donation also comes off the member's total. Refuses a void, an entry already voided, and
  // a donation whose void would take the member's total below their base.
  // Returns { id, original, balanceAfter, donation (before/after, or null) }.
  async function voidTransaction({ id, reason, byDiscordId }) {
    const text = cleanReason(reason);
    return transaction(async client => {
      await lock(client);
      const found = await client.query(`${TX_SELECT} where t.id = $1`, [id]);
      const original = found.rows.length ? mapTx(found.rows[0]) : null;
      const refusal = voidRefusal(original);
      if (refusal) throw new BankError(refusal);

      let donation = null;
      let donationLogId = null;
      if (original.kind === 'donation') {
        const baseProblem = baseRefusal(original, await donationBreakdownOn(client, original.memberId));
        if (baseProblem) throw new BankError(baseProblem);
        const change = await donations.applyDonationChange(client, {
          discordId: original.memberId,
          displayName: original.memberName,
          joinedAt: null,
          amount: original.amountGp,
          action: 'remove',
          byDiscordId,
        });
        if (change.noDonationsLogged || change.clamped) {
          throw new BankError(`<@${original.memberId}>'s donation total is less than this donation, so it can't be voided.`);
        }
        donation = { before: change.currentAmount, after: change.newAmount };
        donationLogId = change.donationLogId;
      }

      const inserted = await client.query(
        `insert into clan_transactions
           (kind, amount_gp, member_id, pot_id, wom_competition_id, paid_to, reason, donation_log_id, voids_id, by_discord_id)
         values ('void', $1, $2, $3, $4, $5, $6, $7, $8, $9)
         returning id`,
        [-original.amountGp, original.memberId, original.potId, original.womCompetitionId, original.paidTo, text, donationLogId, original.id, byDiscordId]
      );
      return { id: Number(inserted.rows[0].id), original, balanceAfter: await balanceOn(client), donation };
    });
  }

  // Adds proofs to an existing entry. Returns { saved, skipped, ids }.
  async function addProofs({ transactionId, reason, byDiscordId, proofs }) {
    const text = cleanReason(reason);
    return transaction(async client => {
      const found = await client.query('select id from clan_transactions where id = $1', [transactionId]);
      if (!found.rows.length) throw new BankError('There is no entry with that ID.');
      return insertProofs(client, transactionId, proofs, text, byDiscordId);
    });
  }

  // One entry with the balance after it, or null. withProofs adds its proofs' bytes.
  async function getTransaction(id, { withProofs = false } = {}) {
    const { rows } = await query(
      `select x.*, (select coalesce(sum(b.amount_gp), 0) from clan_transactions b where b.id <= x.id) as balance_after
       from (${TX_SELECT} where t.id = $1) x`,
      [id]
    );
    if (!rows.length) return null;
    const tx = mapTx(rows[0]);
    if (withProofs) tx.proofs = await getProofs(id);
    return tx;
  }

  // A transaction's proofs, oldest first, with their bytes.
  async function getProofs(transactionId, { ids = null } = {}) {
    const { rows } = await query(
      `select id, filename, content_type, size_bytes, data, reason, by_discord_id, created_at
       from transaction_proofs
       where transaction_id = $1 and ($2::bigint[] is null or id = any($2::bigint[]))
       order by id`,
      [transactionId, ids]
    );
    return rows.map(r => ({
      id: Number(r.id),
      filename: r.filename,
      contentType: r.content_type,
      sizeBytes: Number(r.size_bytes),
      data: r.data,
      reason: r.reason,
      byDiscordId: r.by_discord_id,
      createdAt: r.created_at,
    }));
  }

  // Entries most recently recorded first, PAGE_SIZE a page. kind matches the entry or the entry a void
  // cancels.
  // Returns { rows, total, page, pages }.
  async function listTransactions({ memberId = null, kind = null, potId = null, page = 1, pageSize = PAGE_SIZE } = {}) {
    const where = `where ($1::text is null or t.member_id = $1)
        and ($2::text is null or t.kind = $2 or o.kind = $2)
        and ($3::bigint is null or t.pot_id = $3)`;
    const params = [memberId, kind, potId];
    const count = await query(
      `select count(*) as n from clan_transactions t left join clan_transactions o on o.id = t.voids_id ${where}`,
      params
    );
    const total = num(count.rows[0]?.n);
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const current = Math.min(Math.max(1, page), pages);
    const { rows } = await query(
      `${TX_SELECT} ${where} order by t.id desc limit $4 offset $5`,
      [...params, pageSize, (current - 1) * pageSize]
    );
    return { rows: rows.map(mapTx), total, page: current, pages };
  }

  // The newest count entries, without the page count.
  async function recentTransactions(count) {
    const { rows } = await query(`${TX_SELECT} order by t.id desc limit $1`, [count]);
    return rows.map(mapTx);
  }

  // The balance, GP held in open pots, the free balance, and the net GP by kind this month (UTC) and
  // all time. A void counts toward the kind it cancels.
  async function balanceSummary() {
    const totals = await query(
      `select coalesce(sum(t.amount_gp), 0) as balance,
         coalesce(sum(t.amount_gp) filter (where p.status = 'open'), 0) as held
       from clan_transactions t left join event_pots p on p.id = t.pot_id`
    );
    const byKind = await query(
      `select coalesce(o.kind, t.kind) as kind,
         coalesce(sum(t.amount_gp) filter (
           where t.occurred_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'), 0) as month,
         sum(t.amount_gp) as all_time
       from clan_transactions t left join clan_transactions o on o.id = t.voids_id
       group by 1`
    );
    const balance = num(totals.rows[0]?.balance);
    const held = num(totals.rows[0]?.held);
    return {
      balance,
      held,
      free: balance - held,
      byKind: byKind.rows.map(r => ({ kind: r.kind, month: num(r.month), allTime: num(r.all_time) })),
    };
  }

  // ── Pots ───────────────────────────────────────────────────────────────────

  async function openPot({ name, reason, byDiscordId }) {
    const potName = cleanText(name, 'A pot name', NAME_MAX);
    const text = cleanReason(reason);
    try {
      const { rows } = await query(
        'insert into event_pots (name, reason, by_discord_id) values ($1, $2, $3) returning *',
        [potName, text, byDiscordId]
      );
      return mapPot(rows[0]);
    } catch (err) {
      if (err.code === '23505') throw new BankError(`There is already an open pot named "${potName}".`);
      throw err;
    }
  }

  // Closes an open pot. Returns the pot with held: the GP tagged to it at the moment it closed.
  async function closePot({ potId, reason, byDiscordId }) {
    const text = cleanReason(reason);
    return transaction(async client => {
      await lock(client);
      const { rows } = await client.query(
        `update event_pots set status = 'closed', close_reason = $2, closed_by = $3, closed_at = now()
         where id = $1 and status = 'open'
         returning *`,
        [potId, text, byDiscordId]
      );
      if (!rows.length) throw new BankError('That pot is already closed, or does not exist.');
      const held = await client.query('select coalesce(sum(amount_gp), 0) as held from clan_transactions where pot_id = $1', [potId]);
      return { ...mapPot(rows[0]), held: num(held.rows[0]?.held) };
    });
  }

  async function getPot(potId) {
    const { rows } = await query('select * from event_pots where id = $1', [potId]);
    return rows.length ? mapPot(rows[0]) : null;
  }

  // Pots whose name contains text (any case), open ones first, newest first. At most 25.
  async function searchPots(text = '', { openOnly = false } = {}) {
    const { rows } = await query(
      `select * from event_pots
       where ($1 = '' or position(lower($1) in lower(name)) > 0) and (not $2 or status = 'open')
       order by (status = 'open') desc, created_at desc, id desc
       limit 25`,
      [String(text ?? '').trim(), openOnly]
    );
    return rows.map(mapPot);
  }

  // A pot by exact name (any case), the open one first. null if none.
  async function findPotByName(name) {
    const { rows } = await query(
      `select * from event_pots where lower(btrim(name)) = lower(btrim($1))
       order by (status = 'open') desc, created_at desc, id desc limit 1`,
      [String(name ?? '')]
    );
    return rows.length ? mapPot(rows[0]) : null;
  }

  // A pot's totals, counting voids toward the kind they cancel, and each member's net buy-ins.
  async function potSummary(potId) {
    const pot = await getPot(potId);
    if (!pot) return null;
    const totals = await query(
      `select
         coalesce(sum(x.amount_gp) filter (where x.k in ('buy_in', 'income')), 0) as collected,
         coalesce(sum(x.amount_gp) filter (where x.k = 'payout'), 0) as paid_out,
         coalesce(sum(x.amount_gp) filter (where x.k = 'expense'), 0) as expenses,
         coalesce(sum(x.amount_gp), 0) as held,
         count(*) as entries
       from (
         select t.amount_gp, coalesce(o.kind, t.kind) as k
         from clan_transactions t left join clan_transactions o on o.id = t.voids_id
         where t.pot_id = $1
       ) x`,
      [potId]
    );
    const payers = await query(
      `select t.member_id, m.display_name, sum(t.amount_gp) as paid
       from clan_transactions t
       left join clan_transactions o on o.id = t.voids_id
       left join members m on m.discord_id = t.member_id
       where t.pot_id = $1 and coalesce(o.kind, t.kind) = 'buy_in'
       group by t.member_id, m.display_name
       having sum(t.amount_gp) <> 0
       order by paid desc, m.display_name`,
      [potId]
    );
    const r = totals.rows[0] ?? {};
    return {
      pot,
      collected: num(r.collected),
      paidOut: num(r.paid_out),
      expenses: num(r.expenses),
      held: num(r.held),
      entries: num(r.entries),
      payers: payers.rows.map(p => ({ memberId: p.member_id, displayName: p.display_name, paid: num(p.paid) })),
    };
  }

  // Each open pot with the GP it holds, oldest first.
  async function openPotsWithHeld() {
    const { rows } = await query(
      `select p.id, p.name, coalesce(sum(t.amount_gp), 0) as held
       from event_pots p left join clan_transactions t on t.pot_id = p.id
       where p.status = 'open'
       group by p.id, p.name, p.created_at
       order by p.created_at, p.id`
    );
    return rows.map(r => ({ id: Number(r.id), name: r.name, held: num(r.held) }));
  }

  // ── Other ──────────────────────────────────────────────────────────────────

  // The newest saved competitions (at most RECENT_COMPETITIONS), those whose title contains text.
  async function searchCompetitions(text = '') {
    const { rows } = await query(
      `select * from (
         select wom_competition_id, title, ends_at from competitions order by ends_at desc limit $2
       ) recent
       where $1 = '' or position(lower($1) in lower(title)) > 0
       order by ends_at desc`,
      [String(text ?? '').trim(), RECENT_COMPETITIONS]
    );
    return rows.map(r => ({ id: Number(r.wom_competition_id), title: r.title, endsAt: r.ends_at }));
  }

  // A competition { id, title, endsAt } if it is one of the RECENT_COMPETITIONS newest saved, or null.
  async function getRecentCompetition(womCompetitionId) {
    const { rows } = await query(
      `select * from (
         select wom_competition_id, title, ends_at from competitions order by ends_at desc limit $2
       ) recent
       where wom_competition_id = $1`,
      [womCompetitionId, RECENT_COMPETITIONS]
    );
    return rows.length ? { id: Number(rows[0].wom_competition_id), title: rows[0].title, endsAt: rows[0].ends_at } : null;
  }

  async function setCheckbookMessageId(id, messageId) {
    await query('update clan_transactions set checkbook_message_id = $2 where id = $1', [id, messageId]);
  }

  // Entries (oldest first) and pots for the export. from and to are Dates or null (to is exclusive).
  // With a range, only pots with entries in it are listed, and their totals count only those entries.
  async function exportData({ from = null, to = null } = {}) {
    const range = [from, to];
    const { rows } = await query(
      `${TX_SELECT}
       where ($1::timestamptz is null or t.occurred_at >= $1) and ($2::timestamptz is null or t.occurred_at < $2)
       order by t.occurred_at, t.id`,
      range
    );
    const pots = await query(
      `select p.*,
         coalesce(sum(t.amount_gp) filter (where coalesce(o.kind, t.kind) in ('buy_in', 'income')), 0) as collected,
         coalesce(sum(t.amount_gp) filter (where coalesce(o.kind, t.kind) = 'payout'), 0) as paid_out,
         coalesce(sum(t.amount_gp) filter (where coalesce(o.kind, t.kind) = 'expense'), 0) as expenses,
         coalesce(sum(t.amount_gp), 0) as held,
         count(t.id) as entries
       from event_pots p
       left join clan_transactions t on t.pot_id = p.id
         and ($1::timestamptz is null or t.occurred_at >= $1) and ($2::timestamptz is null or t.occurred_at < $2)
       left join clan_transactions o on o.id = t.voids_id
       group by p.id
       having ($1::timestamptz is null and $2::timestamptz is null) or count(t.id) > 0
       order by p.created_at, p.id`,
      range
    );
    return {
      transactions: rows.map(mapTx),
      pots: pots.rows.map(r => ({
        pot: mapPot(r),
        collected: num(r.collected),
        paidOut: num(r.paid_out),
        expenses: num(r.expenses),
        held: num(r.held),
        entries: num(r.entries),
      })),
    };
  }

  // Stored display names (from members) for Discord IDs, as a Map.
  async function storedNames(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return new Map();
    const { rows } = await query('select discord_id, display_name from members where discord_id = any($1::text[])', [unique]);
    return new Map(rows.map(r => [r.discord_id, r.display_name]));
  }

  return {
    getBalance,
    donationBreakdown,
    recordTransaction,
    voidTransaction,
    addProofs,
    getTransaction,
    getProofs,
    listTransactions,
    recentTransactions,
    balanceSummary,
    openPot,
    closePot,
    getPot,
    searchPots,
    findPotByName,
    potSummary,
    openPotsWithHeld,
    searchCompetitions,
    getRecentCompetition,
    setCheckbookMessageId,
    exportData,
    storedNames,
  };
}

module.exports = {
  createStore,
  BankError,
  KINDS,
  KIND_RULES,
  PAGE_SIZE,
  REASON_MAX,
  NAME_MAX,
  checkEntry,
  voidRefusal,
  baseRefusal,
  RECENT_COMPETITIONS,
  usingDatabase: databaseConfigured,
  ...createStore(() => database.getPool()),
};
