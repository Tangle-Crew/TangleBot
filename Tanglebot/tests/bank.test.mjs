import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mockPg } from './helpers/mockPg.mjs';

const require = createRequire(import.meta.url);

Object.assign(process.env, {
  DATABASE_URL: 'postgres://u:p@host:5432/db',
  OWNER_ROLE_ID: 'owner',
  TEMPLAR_ROLE_ID: 'templar',
  COORDINATOR_ROLE_ID: 'coord',
});
delete process.env.ADMIN_LOG_CHANNEL_ID;
delete process.env.DONATIONS_CHANNEL_ID;
delete process.env.CHECKBOOK_CHANNEL_ID;

// State files in memory, set before the modules that read them load.
const stateFiles = new Map();
const state = require('../src/utils/state.js');
state.readState = name => structuredClone(stateFiles.get(name) ?? {});
state.writeState = (name, value) => { stateFiles.set(name, structuredClone(value)); };

const { parseGpAmount } = require('../src/utils/common.js');
const bankDb = require('../src/utils/bankDb.js');
const bankProof = require('../src/utils/bankProof.js');
const checkbook = require('../src/utils/checkbook.js');
const donationBoard = require('../src/utils/donationBoard.js');
const commandLog = require('../src/utils/commandLog.js');
const dbHealth = require('../src/utils/dbHealth.js');
const bank = require('../src/commands/bank.js');

const { BankError, createStore } = bankDb;

let saved;
let logged;
let healthChecks;
beforeEach(() => {
  saved = {
    bankDb: { ...bankDb }, checkbook: { ...checkbook }, donationBoard: { ...donationBoard }, bankProof: { ...bankProof },
    commandLog: { ...commandLog }, dbHealth: { ...dbHealth },
  };
  stateFiles.clear();
  bank._internal.pending.clear();
  logged = [];
  healthChecks = 0;
  commandLog.logCommand = async (interaction, outcome) => {
    logged.push({ id: interaction.user.id, name: interaction.member?.displayName, command: interaction.commandName, error: outcome.error ?? null, denied: outcome.denied ?? false });
  };
  dbHealth.checkNow = () => { healthChecks += 1; };
});
afterEach(() => {
  Object.assign(commandLog, saved.commandLog);
  Object.assign(dbHealth, saved.dbHealth);
  delete process.env.ADMIN_LOG_CHANNEL_ID;
  Object.assign(bankDb, saved.bankDb);
  Object.assign(checkbook, saved.checkbook);
  Object.assign(donationBoard, saved.donationBoard);
  Object.assign(bankProof, saved.bankProof);
  delete process.env.CHECKBOOK_CHANNEL_ID;
});

// ── Amounts ──────────────────────────────────────────────────────────────────

test('parseGpAmount reads shorthand, and a minus only when allowed', () => {
  assert.equal(parseGpAmount('10m'), 10_000_000);
  assert.equal(parseGpAmount('1.5b'), 1_500_000_000);
  assert.equal(parseGpAmount('250K'), 250_000);
  assert.equal(parseGpAmount('75,000,000'), 75_000_000);
  assert.equal(parseGpAmount('1,5m'), null);
  assert.equal(parseGpAmount('1.2.3m'), null);
  assert.equal(parseGpAmount('-5m'), null);
  assert.equal(parseGpAmount('-5m', { allowNegative: true }), -5_000_000);
  assert.equal(parseGpAmount('-0', { allowNegative: true }), 0);
});

// ── Store ────────────────────────────────────────────────────────────────────

const MEMBER = { discordId: '111', displayName: 'Snow', joinedAt: null };

// A store on mockPg whose donation store is recorded instead of run.
function bankStore(respond = () => undefined, donationChange = null) {
  const touched = [];
  const donationCalls = [];
  const db = mockPg((sql, params) => {
    const answer = respond(sql, params);
    if (answer) return answer;
    if (/insert into clan_transactions/.test(sql)) return { rows: [{ id: '5' }] };
    if (/select coalesce\(sum\(amount_gp\), 0\) as balance from clan_transactions/.test(sql)) return { rows: [{ balance: '900' }] };
    if (/from event_pots where id = \$1 for update/.test(sql)) return { rows: [{ id: '3', name: 'Bingo', status: 'open' }] };
    if (/insert into transaction_proofs/.test(sql)) return { rows: [{ id: '1' }] };
  });
  const donations = {
    touchMember: async (client, member) => { touched.push(member); },
    applyDonationChange: async (client, args) => {
      donationCalls.push(args);
      return donationChange ?? { currentAmount: 10, newAmount: 10 + args.amount, clamped: false, noDonationsLogged: false, donationLogId: '77' };
    },
  };
  return { db, touched, donationCalls, store: createStore(() => db.pool, donations) };
}

test('a payout is written in one locked transaction with the trimmed reason, and returns the balance', async () => {
  const { db, touched, store } = bankStore();
  const result = await store.recordTransaction({
    kind: 'payout', amountGp: -100, member: MEMBER, potId: 3, reason: '  1st place ', byDiscordId: '9',
  });
  assert.deepEqual(result, { id: 5, balanceAfter: 900, donation: null, proofs: { saved: 0, skipped: 0, ids: [] } });
  assert.equal(db.calls[0].sql, 'begin');
  assert.match(db.calls[1].sql, /pg_advisory_xact_lock/);
  assert.equal(db.calls.at(-1).sql, 'commit');
  assert.deepEqual(touched, [MEMBER]);
  const [insert] = db.find(/insert into clan_transactions/);
  assert.deepEqual(insert.params, ['payout', -100, '111', 3, null, null, '1st place', null, '9', null]);
});

test('entries that break their kind rules are refused before anything is written', async () => {
  const cases = [
    { kind: 'payout', amountGp: 100, member: MEMBER, reason: 'x' },
    { kind: 'donation', amountGp: -100, member: MEMBER, reason: 'x' },
    { kind: 'buy_in', amountGp: 100, member: MEMBER, reason: 'x' },
    { kind: 'payout', amountGp: -100, reason: 'x' },
    { kind: 'adjustment', amountGp: 100, member: MEMBER, reason: 'x' },
    { kind: 'income', amountGp: 0, reason: 'x' },
    { kind: 'income', amountGp: 10_000_000_000_001, reason: 'x' },
    { kind: 'income', amountGp: 5, reason: '   ' },
    { kind: 'income', amountGp: 5, reason: 'x'.repeat(201) },
  ];
  for (const entry of cases) {
    const { db, store } = bankStore();
    await assert.rejects(store.recordTransaction({ byDiscordId: '9', ...entry }), BankError, JSON.stringify(entry));
    assert.equal(db.calls.length, 0);
  }
});

test('a closed pot is refused and the transaction rolled back', async () => {
  const { db, store } = bankStore(sql => {
    if (/from event_pots where id = \$1 for update/.test(sql)) return { rows: [{ id: '3', name: 'Bingo', status: 'closed' }] };
  });
  await assert.rejects(
    store.recordTransaction({ kind: 'buy_in', amountGp: 5, member: MEMBER, potId: 3, reason: 'in', byDiscordId: '9' }),
    /The pot "Bingo" is closed/
  );
  assert.equal(db.find(/insert into clan_transactions/).length, 0);
  assert.ok(db.calls.some(c => c.sql === 'rollback'));
});

test('a donation changes the donation total in the same transaction and links its log row', async () => {
  const { db, touched, donationCalls, store } = bankStore();
  const result = await store.recordTransaction({ kind: 'donation', amountGp: 20, member: MEMBER, reason: 'Gift', byDiscordId: '9' });
  assert.deepEqual(result.donation, { before: 10, after: 30 });
  assert.deepEqual(donationCalls, [{ ...MEMBER, amount: 20, action: 'add', byDiscordId: '9' }]);
  assert.deepEqual(touched, [], 'the donation store records the member');
  const [insert] = db.find(/insert into clan_transactions/);
  assert.equal(insert.params[7], '77');
  assert.ok(db.calls.findIndex(c => /insert into clan_transactions/.test(c.sql)) < db.calls.findIndex(c => c.sql === 'commit'));
});

test('proof images are saved with the entry, and the same image twice only once', async () => {
  const { db, store } = bankStore();
  const proof = { filename: 'a.png', contentType: 'image/png', sizeBytes: 3, sha256: 'abc', data: Buffer.from('abc') };
  const result = await store.recordTransaction({
    kind: 'income', amountGp: 5, reason: 'Raffle', byDiscordId: '9', proofs: [proof, { ...proof, filename: 'b.png' }],
  });
  assert.deepEqual(result.proofs, { saved: 1, skipped: 1, ids: [1] });
  const inserts = db.find(/insert into transaction_proofs/);
  assert.equal(inserts.length, 1);
  assert.deepEqual(inserts[0].params, [5, 'a.png', 'image/png', 3, 'abc', proof.data, 'Raffle', '9']);
});

const txRow = over => ({
  id: '5', kind: 'payout', amount_gp: '-100', member_id: '111', member_name: 'Snow', pot_id: '3', pot_name: 'Bingo',
  wom_competition_id: null, paid_to: null, reason: 'Prize', donation_log_id: null, voids_id: null,
  by_discord_id: '9', occurred_at: new Date(), recorded_at: new Date(), voided_by_id: null, proof_count: '0', ...over,
});

test('a void writes the opposite amount and copies the member and pot', async () => {
  const { db, store } = bankStore((sql, params) => {
    if (/from clan_transactions t/.test(sql) && /where t\.id = \$1/.test(sql)) return { rows: [txRow()] };
    if (/insert into clan_transactions/.test(sql)) return { rows: [{ id: '6' }] };
  });
  const result = await store.voidTransaction({ id: 5, reason: 'Wrong amount', byDiscordId: '9' });
  assert.equal(result.id, 6);
  assert.equal(result.original.id, 5);
  const [insert] = db.find(/insert into clan_transactions/);
  assert.match(insert.sql, /'void'/);
  assert.deepEqual(insert.params, [100, '111', 3, null, null, 'Wrong amount', null, 5, '9']);
  assert.match(db.calls[1].sql, /pg_advisory_xact_lock/);
});

test('a void is refused for a void, an entry already voided, and a missing entry', async () => {
  const rows = [[txRow({ kind: 'void', voids_id: '4', amount_gp: '100' })], [txRow({ voided_by_id: '8' })], []];
  const messages = [/itself a void/, /already voided by #8/, /no entry with that ID/];
  for (let i = 0; i < rows.length; i++) {
    const { db, store } = bankStore(sql => (/where t\.id = \$1/.test(sql) ? { rows: rows[i] } : undefined));
    await assert.rejects(store.voidTransaction({ id: 5, reason: 'x', byDiscordId: '9' }), messages[i]);
    assert.equal(db.find(/insert into clan_transactions/).length, 0);
  }
});

test('voiding a donation takes it off the total, and is refused if the total is smaller', async () => {
  const donationRow = txRow({ kind: 'donation', amount_gp: '50', pot_id: null, pot_name: null, donation_log_id: '70' });
  const breakdown = { rows: [{ total: '80', via_bank: '50' }] };
  const ok = bankStore(sql => {
    if (/as via_bank/.test(sql)) return breakdown;
    if (/where t\.id = \$1/.test(sql)) return { rows: [donationRow] };
    if (/insert into clan_transactions/.test(sql)) return { rows: [{ id: '6' }] };
  }, { currentAmount: 80, newAmount: 30, clamped: false, noDonationsLogged: false, donationLogId: '78' });
  const result = await ok.store.voidTransaction({ id: 5, reason: 'Typo', byDiscordId: '9' });
  assert.deepEqual(result.donation, { before: 80, after: 30 });
  assert.deepEqual(ok.donationCalls[0], { discordId: '111', displayName: 'Snow', joinedAt: null, amount: 50, action: 'remove', byDiscordId: '9' });
  assert.equal(ok.db.find(/insert into clan_transactions/)[0].params[6], '78');

  const clamped = bankStore(sql => {
    if (/as via_bank/.test(sql)) return breakdown;
    if (/where t\.id = \$1/.test(sql)) return { rows: [donationRow] };
  },
    { currentAmount: 20, newAmount: 0, clamped: true, noDonationsLogged: false, donationLogId: '79' });
  await assert.rejects(clamped.store.voidTransaction({ id: 5, reason: 'Typo', byDiscordId: '9' }), /less than this donation/);
  assert.ok(clamped.db.calls.some(c => c.sql === 'rollback'));
  assert.equal(clamped.db.find(/insert into clan_transactions/).length, 0);
});

test('a donation void that would take a total below its base is refused', async () => {
  const donationRow = txRow({ kind: 'donation', amount_gp: '50', pot_id: null, pot_name: null, donation_log_id: '70' });
  // Base 100 (from before the bank), 20 through the bank: voiding 50 would leave 70.
  const { db, donationCalls, store } = bankStore(sql => {
    if (/as via_bank/.test(sql)) return { rows: [{ total: '120', via_bank: '20' }] };
    if (/where t\.id = \$1/.test(sql)) return { rows: [donationRow] };
  });
  await assert.rejects(store.voidTransaction({ id: 5, reason: 'x', byDiscordId: '9' }), /below their base of 100 GP/);
  assert.deepEqual(donationCalls, []);
  assert.ok(db.calls.some(c => c.sql === 'rollback'));
});

test('the donation breakdown splits a total into its base and what came through the bank', async () => {
  const db = mockPg(sql => (/as via_bank/.test(sql) ? { rows: [{ total: '150', via_bank: '50' }] } : undefined));
  assert.deepEqual(await createStore(() => db.pool).donationBreakdown('111'), { total: 150, viaBank: 50, base: 100 });
  assert.match(db.calls[0].sql, /donation_log_id is not null/);
});

test('a donation over the total cap is a refusal, not a crash', async () => {
  const highScoresDb = require('../src/utils/highScoresDb.js');
  const db = mockPg(sql => (/insert into clan_transactions/.test(sql) ? { rows: [{ id: '5' }] } : undefined));
  const store = createStore(() => db.pool, {
    touchMember: async () => {},
    applyDonationChange: async () => { throw new highScoresDb.DonationCapError('That would take the total over 10,000,000,000,000 GP, which is probably a typo.'); },
  });
  await assert.rejects(
    store.recordTransaction({ kind: 'donation', amountGp: 5, member: MEMBER, reason: 'x', byDiscordId: '9' }),
    err => err instanceof BankError && /probably a typo/.test(err.message)
  );
});

test('a second open pot with the same name, and closing a closed pot, are refused', async () => {
  const dup = mockPg(sql => {
    if (/insert into event_pots/.test(sql)) throw Object.assign(new Error('duplicate'), { code: '23505' });
  });
  await assert.rejects(createStore(() => dup.pool).openPot({ name: 'Bingo', reason: 'x', byDiscordId: '9' }), /already an open pot named "Bingo"/);
  const closed = mockPg(() => ({ rows: [] }));
  await assert.rejects(createStore(() => closed.pool).closePot({ potId: 3, reason: 'done', byDiscordId: '9' }), /already closed/);
});

test('the entry list pages 10 at a time and keeps the page in range', async () => {
  const db = mockPg(sql => (/count\(\*\) as n/.test(sql) ? { rows: [{ n: '25' }] } : { rows: [] }));
  const result = await createStore(() => db.pool).listTransactions({ kind: 'donation', page: 9 });
  assert.deepEqual([result.page, result.pages, result.total], [3, 3, 25]);
  const list = db.calls.at(-1);
  assert.deepEqual(list.params, [null, 'donation', null, 10, 20]);
  assert.doesNotMatch(list.sql, /\bdata\b/, 'never reads proof bytes');
});

test('the balance summary gives the free balance after open pots', async () => {
  const db = mockPg(sql => {
    if (/as held/.test(sql)) return { rows: [{ balance: '1000', held: '300' }] };
    if (/group by 1/.test(sql)) return { rows: [{ kind: 'donation', month: '50', all_time: '700' }] };
  });
  assert.deepEqual(await createStore(() => db.pool).balanceSummary(), {
    balance: 1000, held: 300, free: 700, byKind: [{ kind: 'donation', month: 50, allTime: 700 }],
  });
});

// ── Proof images ─────────────────────────────────────────────────────────────

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);

test('proof attachments must be images up to 10 MB', () => {
  assert.equal(bankProof.proofProblem({ name: 'a.png', contentType: 'image/png', size: 100 }), null);
  assert.equal(bankProof.proofProblem({ name: 'a.jpg', contentType: 'image/jpeg; charset=x', size: 100 }), null);
  assert.match(bankProof.proofProblem({ name: 'a.pdf', contentType: 'application/pdf', size: 100 }), /isn't a PNG/);
  assert.match(bankProof.proofProblem({ name: 'a.png', contentType: 'image/png', size: 8 * 1024 * 1024 + 1 }), /over 8 MB/);
  assert.equal(bankProof.proofProblem({ name: 'a.png', contentType: 'image/png', size: 8 * 1024 * 1024 }), null);
  assert.match(bankProof.proofProblem({ name: 'a.png', contentType: 'image/png', size: 0 }), /empty/);
});

test('a downloaded proof is hashed and typed from its bytes, and a non-image is refused', async () => {
  const attachment = { name: 'trade.png', url: 'https://cdn/x', contentType: 'image/png', size: PNG.length };
  const proof = await bankProof.downloadProof(attachment, { get: async () => ({ data: PNG }) });
  assert.equal(proof.contentType, 'image/png');
  assert.equal(proof.sizeBytes, PNG.length);
  assert.match(proof.sha256, /^[0-9a-f]{64}$/);
  await assert.rejects(bankProof.downloadProof(attachment, { get: async () => ({ data: Buffer.from('<html>not an image</html>') }) }), /isn't a PNG/);
  await assert.rejects(bankProof.downloadProof(attachment, { get: async () => { throw new Error('404'); } }), /Could not download trade\.png/);
});

// ── Check book ───────────────────────────────────────────────────────────────

function fakeChannel({ existing = new Map(), fetchError = null } = {}) {
  const sent = [];
  const edited = [];
  let next = 1;
  return {
    sent, edited, existing,
    id: 'cb',
    send: async payload => { const msg = { id: `m${next++}`, payload }; sent.push(msg); return msg; },
    messages: {
      fetch: async id => {
        if (fetchError) throw fetchError;
        if (!existing.has(id)) throw Object.assign(new Error('Unknown Message'), { code: 10008 });
        return { id, edit: async payload => { edited.push({ id, payload }); } };
      },
    },
  };
}
const clientWith = channel => ({ channels: { fetch: async () => channel } });

function stubSummaryReads() {
  Object.assign(bankDb, {
    balanceSummary: async () => ({ balance: 1000, held: 300, free: 700, byKind: [] }),
    openPotsWithHeld: async () => [{ id: 3, name: 'Bingo', held: 300 }],
    recentTransactions: async () => [{ id: 5, kind: 'income', amountGp: 1000, reason: 'Raffle', occurredAt: new Date(), byDiscordId: '9' }],
    listTransactions: async () => { throw new Error('the summary does not count pages'); },
  });
}

test('the summary is posted once, then edited in place, and reposted if deleted', async () => {
  process.env.CHECKBOOK_CHANNEL_ID = 'cb';
  stubSummaryReads();
  const channel = fakeChannel();
  await checkbook.refreshSummary(clientWith(channel));
  assert.equal(channel.sent.length, 1);
  const description = channel.sent[0].payload.embeds[0].toJSON().description;
  assert.match(description, /Balance:\*\* 1,000 GP/);
  assert.match(description, /Free balance:\*\* 700 GP/);
  assert.match(description, /Bingo: 300 GP/);
  assert.match(description, /Updated <t:\d+:f> \(<t:\d+:R>\)/);
  assert.deepEqual(stateFiles.get('checkbook.json'), { channelId: 'cb', summaryMessageId: 'm1' });

  channel.existing.set('m1', true);
  await checkbook.refreshSummary(clientWith(channel));
  assert.equal(channel.sent.length, 1);
  assert.equal(channel.edited.length, 1);

  channel.existing.clear();
  await checkbook.refreshSummary(clientWith(channel));
  assert.equal(channel.sent.length, 2);
  assert.equal(stateFiles.get('checkbook.json').summaryMessageId, 'm2');
});

test('the check book never throws, and does nothing without its channel', async () => {
  stubSummaryReads();
  const channel = fakeChannel();
  await checkbook.refreshSummary(clientWith(channel));
  assert.equal(channel.sent.length, 0);

  process.env.CHECKBOOK_CHANNEL_ID = 'cb';
  await checkbook.refreshSummary({ channels: { fetch: async () => { throw new Error('Missing Access'); } } });
  bankDb.getTransaction = async () => { throw new Error('db down'); };
  assert.equal(await checkbook.postEntry(clientWith(channel), 5), null);
});

test('an entry is posted with its images, saves its message ID, and images that do not fit go in replies', async () => {
  process.env.CHECKBOOK_CHANNEL_ID = 'cb';
  const big = { filename: 'a.png', sizeBytes: 6 * 1024 * 1024, data: Buffer.from('a') };
  bankDb.getTransaction = async () => ({
    id: 5, kind: 'payout', amountGp: -100, memberId: '111', potName: 'Bingo', reason: 'Prize', byDiscordId: '9',
    occurredAt: new Date(), recordedAt: new Date(), balanceAfter: 900, proofCount: 2, voidedById: null,
    proofs: [big, { ...big, filename: 'b.png' }],
  });
  const savedIds = [];
  bankDb.setCheckbookMessageId = async (id, messageId) => { savedIds.push([id, messageId]); };
  const channel = fakeChannel();
  await checkbook.postEntry(clientWith(channel), 5);
  assert.equal(channel.sent.length, 2);
  const embed = channel.sent[0].payload.embeds[0].toJSON();
  assert.equal(embed.title, '#5 · 🏆 Payout');
  assert.equal(embed.description, '**-100 GP**');
  assert.ok(embed.fields.some(f => f.name === 'When' && /<t:\d+:f> \(<t:\d+:R>\)/.test(f.value)));
  assert.equal(channel.sent[0].payload.files.length, 1);
  assert.deepEqual(channel.sent[0].payload.allowedMentions, { parse: [] });
  assert.equal(channel.sent[1].payload.reply.messageReference, 'm1');
  assert.deepEqual(savedIds, [[5, 'm1']]);
});

test('a voided entry is shown struck through', () => {
  const { entryEmbed, entryLine } = require('../src/utils/bankFormat.js');
  const tx = { id: 5, kind: 'income', amountGp: 100, reason: 'Raffle', byDiscordId: '9', occurredAt: new Date(), recordedAt: new Date(), voidedById: 6 };
  assert.equal(entryEmbed(tx).toJSON().description, '~~**+100 GP**~~\n❌ Voided by #6');
  assert.equal(entryEmbed(tx).toJSON().title, '#5 · 📥 Income (voided)');
  assert.match(entryLine(tx), /^~~.*~~ \(voided by #6\)$/);
});

// ── The command ──────────────────────────────────────────────────────────────

function fakeInteraction({ path = 'donation', values = {}, roles = ['coord'], userId = '999', attachments = {} } = {}) {
  const [group, sub] = path.includes(' ') ? path.split(' ') : [null, path];
  const replies = [];
  const interaction = {
    user: { id: userId, tag: 'staff', toString: () => `<@${userId}>` },
    member: { roles: { cache: { has: id => roles.includes(id) } } },
    guild: { members: { cache: new Map(), fetch: async () => ({ displayName: 'Snow', joinedAt: null }) } },
    client: { user: { id: 'bot' }, channels: { fetch: async () => { throw new Error('no channels in tests'); } } },
    options: {
      getSubcommand: () => sub,
      getSubcommandGroup: () => group,
      getString: name => values[name] ?? null,
      getInteger: name => values[name] ?? null,
      getUser: name => values[name] ?? null,
      getAttachment: name => attachments[name] ?? null,
      getFocused: () => values.focused,
    },
    deferred: false,
    replied: false,
    reply: async r => { interaction.replied = true; replies.push(r); },
    deferReply: async () => { interaction.deferred = true; },
    editReply: async r => { replies.push(r); },
    followUp: async r => { replies.push(r); },
    respond: async choices => { replies.push(choices); },
  };
  return { interaction, replies };
}

function fakeButton(customId, { userId = '999', roles = ['coord'] } = {}) {
  const updates = [];
  const button = {
    customId,
    user: { id: userId, tag: 'staff', toString: () => `<@${userId}>` },
    member: { roles: { cache: { has: id => roles.includes(id) } } },
    guild: { members: { fetch: async () => null } },
    client: { user: { id: 'bot' }, channels: { fetch: async () => { throw new Error('no channels in tests'); } } },
    update: async r => { updates.push(r); },
    editReply: async r => { updates.push(r); },
    reply: async r => { updates.push(r); },
  };
  return { button, updates };
}

const buttonIds = reply => reply.components[0].toJSON().components.map(c => c.custom_id);
const descriptionOf = reply => reply.embeds[0].toJSON().description;

// Stubs every write so a test can see whether anything was saved.
function stubWrites() {
  const writes = [];
  const after = [];
  Object.assign(bankDb, {
    getBalance: async () => 1000,
    donationBreakdown: async () => ({ total: 150_000_000, viaBank: 50_000_000, base: 100_000_000 }),
    recordTransaction: async args => { writes.push(['record', args]); return { id: 42, balanceAfter: 2000, donation: args.kind === 'donation' ? { before: 0, after: args.amountGp } : null, proofs: { saved: 0, skipped: 0 } }; },
    voidTransaction: async args => { writes.push(['void', args]); return { id: 43, original: { id: args.id, kind: 'income', amountGp: 100, reason: 'x', occurredAt: new Date(), byDiscordId: '9' }, balanceAfter: 900, donation: null }; },
    openPot: async args => { writes.push(['openPot', args]); return { id: 3, name: args.name, reason: args.reason }; },
    closePot: async args => { writes.push(['closePot', args]); return { id: 3, name: 'Bingo', held: 0 }; },
  });
  Object.assign(checkbook, {
    afterRecord: async (client, id) => { after.push(['record', id]); },
    afterVoid: async (client, id, originalId) => { after.push(['void', id, originalId]); },
    refreshSummary: async () => { after.push(['summary']); },
  });
  donationBoard.afterDonationChange = async args => { after.push(['donation', args.discordId, args.before, args.after]); return ''; };
  return { writes, after };
}

const PLAYER = { id: '123', username: 'snow' };

test('coordinators can record but not adjust or void; adjust and void need Owner or Templar', async () => {
  stubWrites();
  for (const path of ['adjust', 'void']) {
    const { interaction, replies } = fakeInteraction({ path, values: { amount: '5m', reason: 'x', id: 1 } });
    await bank.execute(interaction);
    assert.equal(interaction.commandDenied, true, path);
    assert.match(replies[0].content, /Owner or Templar/);
  }
  const { interaction } = fakeInteraction({ path: 'balance', roles: [] });
  await bank.execute(interaction);
  assert.equal(interaction.commandDenied, true);
});

test('a donation shows a preview with the full amount and saves nothing until confirmed', async () => {
  const { writes, after } = stubWrites();
  const { interaction, replies } = fakeInteraction({ values: { player: PLAYER, amount: '10m', reason: 'Gift' } });
  await bank.execute(interaction);
  assert.equal(writes.length, 0);
  const preview = replies[0];
  assert.equal(interaction.deferred, true, 'answered privately');
  const description = descriptionOf(preview);
  assert.match(description, /\*\*Amount:\*\* \+10,000,000 GP \(you typed `10m`\)/);
  assert.match(description, /\*\*Balance:\*\* 1,000 GP → 10,001,000 GP/);
  assert.match(description, /\*\*Donation total:\*\* 150,000,000 → 160,000,000 GP \(base 100,000,000 \+ 60,000,000 through the bank\)/);
  assert.match(description, /expires <t:\d+:R>/);

  const [confirmId, cancelId] = buttonIds(preview);
  assert.match(confirmId, /^bank:confirm:/);
  assert.match(cancelId, /^bank:cancel:/);

  // Someone else can't press it.
  const other = fakeButton(confirmId, { userId: '555' });
  await bank.handleBankButton(other.button);
  assert.match(other.updates[0].content, /Only the person/);
  assert.equal(writes.length, 0);

  const mine = fakeButton(confirmId);
  await bank.handleBankButton(mine.button);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][1].kind, 'donation');
  assert.equal(writes[0][1].amountGp, 10_000_000);
  assert.equal(writes[0][1].reason, 'Gift');
  assert.equal(writes[0][1].byDiscordId, '999');
  assert.deepEqual(after, [['record', 42], ['donation', '123', 0, 10_000_000]]);
  assert.match(mine.updates.at(-1).content, /Saved \*\*#42\*\*/);

  // Pressing it again saves nothing more.
  const again = fakeButton(confirmId);
  await bank.handleBankButton(again.button);
  assert.equal(writes.length, 1);
  assert.match(again.updates[0].content, /expired or was already used/);
});

test('cancel and an expired preview save nothing', async () => {
  const { writes } = stubWrites();
  const first = fakeInteraction({ path: 'income', values: { amount: '5m', reason: 'Raffle' } });
  await bank.execute(first.interaction);
  const cancel = fakeButton(buttonIds(first.replies[0])[1]);
  await bank.handleBankButton(cancel.button);
  assert.match(cancel.updates[0].content, /Cancelled/);

  const second = fakeInteraction({ path: 'income', values: { amount: '5m', reason: 'Raffle' } });
  await bank.execute(second.interaction);
  for (const entry of bank._internal.pending.values()) entry.expiresAt = Date.now() - 1;
  const late = fakeButton(buttonIds(second.replies[0])[0]);
  await bank.handleBankButton(late.button);
  assert.match(late.updates[0].content, /expired/);
  assert.equal(writes.length, 0);
});

test('payouts and expenses are recorded as money out, and only adjust accepts a minus', async () => {
  assert.equal(bank._internal.amountFor('payout', '100m'), -100_000_000);
  assert.equal(bank._internal.amountFor('expense', '2.5k'), -2_500);
  assert.equal(bank._internal.amountFor('adjustment', '-5m'), -5_000_000);
  assert.equal(bank._internal.amountFor('adjustment', '1.2b'), 1_200_000_000);
  assert.throws(() => bank._internal.amountFor('donation', '-5m'), /Couldn't read an amount/);
  assert.throws(() => bank._internal.amountFor('income', '0'), BankError);
});

test('dates are YYYY-MM-DD in UTC, not in the future, and shown as Discord timestamps', async () => {
  const now = new Date('2026-12-14T15:00:00Z');
  const { occurredAtFrom } = bank._internal;
  assert.equal(occurredAtFrom(null, now), null);
  assert.equal(occurredAtFrom('2026-12-14', now), now);
  assert.equal(occurredAtFrom('2026-12-01', now).toISOString(), '2026-12-01T12:00:00.000Z');
  assert.throws(() => occurredAtFrom('2026-12-15', now), /future/);
  assert.throws(() => occurredAtFrom('2026-02-30', now), /YYYY-MM-DD/);
  assert.throws(() => occurredAtFrom('14/12/2026', now), /YYYY-MM-DD/);

  stubWrites();
  const { interaction, replies } = fakeInteraction({ path: 'income', values: { amount: '5m', reason: 'Raffle', date: '2026-01-02' } });
  await bank.execute(interaction);
  assert.match(descriptionOf(replies[0]), /\*\*Date:\*\* <t:\d+:f> \(<t:\d+:R>\)/);

  const future = fakeInteraction({ path: 'income', values: { amount: '5m', reason: 'Raffle', date: '2999-01-01' } });
  await bank.execute(future.interaction);
  assert.match(future.replies[0].content, /can't be in the future/);
});

test('an unreadable amount or a non-image proof is refused before any preview', async () => {
  stubWrites();
  const bad = fakeInteraction({ path: 'income', values: { amount: 'lots', reason: 'x' } });
  await bank.execute(bad.interaction);
  assert.match(bad.replies[0].content, /Couldn't read an amount from "lots"/);
  const pdf = fakeInteraction({
    path: 'income', values: { amount: '5m', reason: 'x' },
    attachments: { proof: { name: 'a.pdf', contentType: 'application/pdf', size: 10, url: 'u' } },
  });
  await bank.execute(pdf.interaction);
  assert.match(pdf.replies[0].content, /a\.pdf isn't a PNG/);
  assert.equal(bank._internal.pending.size, 0);
});

test('proof images are downloaded only when the entry is confirmed', async () => {
  const { writes } = stubWrites();
  const downloads = [];
  bankProof.downloadProof = async a => { downloads.push(a.name); return { filename: a.name, contentType: 'image/png', sizeBytes: 3, sha256: 'x', data: Buffer.from('abc') }; };
  const { interaction, replies } = fakeInteraction({
    path: 'income', values: { amount: '5m', reason: 'x' },
    attachments: { proof: { name: 'trade.png', contentType: 'image/png', size: 3, url: 'u' } },
  });
  await bank.execute(interaction);
  assert.match(descriptionOf(replies[0]), /\*\*Proof:\*\* trade\.png/);
  assert.deepEqual(downloads, []);
  await bank.handleBankButton(fakeButton(buttonIds(replies[0])[0]).button);
  assert.deepEqual(downloads, ['trade.png']);
  assert.equal(writes[0][1].proofs.length, 1);
});

test('a void previews the entry it cancels with a red button', async () => {
  const { writes, after } = stubWrites();
  bankDb.getTransaction = async id => ({ id, kind: 'donation', amountGp: 50_000_000, memberId: '123', reason: 'Gift', occurredAt: new Date(), byDiscordId: '9', voidedById: null });
  const { interaction, replies } = fakeInteraction({ path: 'void', roles: ['templar'], values: { id: 5, reason: 'Typo' } });
  await bank.execute(interaction);
  const preview = replies[0];
  const description = descriptionOf(preview);
  assert.match(description, /\*\*Original amount:\*\* \+50,000,000 GP/);
  assert.match(description, /\*\*The void records:\*\* -50,000,000 GP/);
  assert.match(description, /off <@123>'s donation total/);
  assert.match(description, /\*\*Donation total:\*\* 150,000,000 → 100,000,000 GP \(base 100,000,000 \+ 0 through the bank\)/);
  const confirm = preview.components[0].toJSON().components[0];
  assert.equal(confirm.label, 'Void #5');
  assert.equal(confirm.style, 4);

  await bank.handleBankButton(fakeButton(confirm.custom_id, { roles: ['templar'] }).button);
  assert.deepEqual(writes, [['void', { id: 5, reason: 'Typo', byDiscordId: '999' }]]);
  assert.deepEqual(after[0], ['void', 43, 5]);

  bankDb.getTransaction = async id => ({ id, kind: 'income', amountGp: 5, reason: 'x', voidedById: 9 });
  const refused = fakeInteraction({ path: 'void', roles: ['owner'], values: { id: 5, reason: 'Typo' } });
  await bank.execute(refused.interaction);
  assert.match(refused.replies[0].content, /already voided by #9/);

  // The preview refuses a void that would go below the base, before any button.
  bankDb.getTransaction = async id => ({ id, kind: 'donation', amountGp: 60_000_000, memberId: '123', reason: 'Gift', voidedById: null });
  const belowBase = fakeInteraction({ path: 'void', roles: ['owner'], values: { id: 5, reason: 'Typo' } });
  await bank.execute(belowBase.interaction);
  assert.match(belowBase.replies[0].content, /below their base of 100,000,000 GP/);
  assert.equal(belowBase.replies[0].components, undefined);
});

test('pots and competitions must be picked from the list, not typed', async () => {
  stubWrites();
  bankDb.getPot = async id => ({ id, name: 'Bingo', status: 'open' });
  bankDb.getRecentCompetition = async id => (id === 5 ? { id: 5, title: 'Zulrah week', endsAt: new Date() } : null);

  const typedPot = fakeInteraction({ path: 'buyin', values: { player: PLAYER, amount: '5m', pot: 'Bingo', reason: 'In' } });
  await bank.execute(typedPot.interaction);
  assert.equal(typedPot.replies[0].content, '❌ Pick a pot from the list.');

  for (const competition of ['5', 'Zulrah week', 'comp:99999999999', 'comp:6']) {
    const typed = fakeInteraction({ path: 'payout', values: { player: PLAYER, amount: '5m', reason: 'Win', competition } });
    await bank.execute(typed.interaction);
    assert.equal(typed.replies[0].content, '❌ Pick a competition from the list.', competition);
  }

  const picked = fakeInteraction({ path: 'payout', values: { player: PLAYER, amount: '5m', reason: 'Win', competition: 'comp:5', pot: 'id:3' } });
  await bank.execute(picked.interaction);
  const description = descriptionOf(picked.replies[0]);
  assert.match(description, /\*\*Competition:\*\* Zulrah week/);
  assert.match(description, /\*\*Pot:\*\* Bingo/);
  assert.match(description, /\*\*Amount:\*\* -5,000,000 GP/);
});

test('competition autocomplete lists the last 5 finished competitions', async () => {
  const calls = [];
  bankDb.searchCompetitions = async text => { calls.push(text); return [{ id: 5, title: 'Zulrah week', endsAt: new Date('2026-12-07T00:00:00Z') }]; };
  const { interaction, replies } = fakeInteraction({ path: 'payout', values: { focused: { name: 'competition', value: 'zul' } } });
  await bank.autocomplete(interaction);
  assert.deepEqual(calls, ['zul']);
  assert.deepEqual(replies[0], [{ name: 'Zulrah week (ended 2026-12-07)', value: 'comp:5' }]);

  // The search and the pick both stay within the 5 newest saved.
  const db = mockPg(() => ({ rows: [] }));
  const store = createStore(() => db.pool);
  await store.searchCompetitions('zul');
  assert.deepEqual(db.calls[0].params, ['zul', 5]);
  assert.match(db.calls[0].sql, /order by ends_at desc limit \$2\s*\) recent\s*where/);
  assert.equal(await store.getRecentCompetition(9), null);
  assert.deepEqual(db.calls[1].params, [9, 5]);
  assert.match(db.calls[1].sql, /limit \$2\s*\) recent\s*where wom_competition_id = \$1/);
});

test('opening a pot asks first, and closing one that holds GP warns', async () => {
  const { writes } = stubWrites();
  bankDb.findPotByName = async () => null;
  const open = fakeInteraction({ path: 'pot open', values: { name: 'Christmas Bingo', reason: 'Buy-ins' } });
  await bank.execute(open.interaction);
  assert.equal(writes.length, 0);
  assert.equal(open.replies[0].components[0].toJSON().components[0].label, 'Open pot');
  await bank.handleBankButton(fakeButton(buttonIds(open.replies[0])[0]).button);
  assert.deepEqual(writes[0], ['openPot', { name: 'Christmas Bingo', reason: 'Buy-ins', byDiscordId: '999' }]);

  bankDb.findPotByName = async () => ({ id: 3, name: 'Christmas Bingo', status: 'open' });
  const dup = fakeInteraction({ path: 'pot open', values: { name: 'christmas bingo', reason: 'x' } });
  await bank.execute(dup.interaction);
  assert.match(dup.replies[0].content, /already an open pot/);

  bankDb.getPot = async () => ({ id: 3, name: 'Christmas Bingo', status: 'open' });
  bankDb.potSummary = async () => ({ collected: 50_000_000, paidOut: -5_000_000, expenses: 0, held: 45_000_000, entries: 3, payers: [] });
  const close = fakeInteraction({ path: 'pot close', values: { name: 'id:3', reason: 'Done' } });
  await bank.execute(close.interaction);
  assert.match(descriptionOf(close.replies[0]), /⚠️ \*\*Christmas Bingo still holds 45,000,000 GP\.\*\*/);
  const button = close.replies[0].components[0].toJSON().components[0];
  assert.deepEqual([button.label, button.style], ['Close anyway', 4]);

  bankDb.potSummary = async () => ({ collected: 0, paidOut: 0, expenses: 0, held: 0, entries: 0, payers: [] });
  const empty = fakeInteraction({ path: 'pot close', values: { name: 'id:3', reason: 'Done' } });
  await bank.execute(empty.interaction);
  assert.equal(empty.replies[0].components[0].toJSON().components[0].label, 'Close pot');
  assert.equal(writes.length, 1, 'closing still waits for the button');
});

test('a buy-in needs an open pot', async () => {
  stubWrites();
  bankDb.getPot = async () => ({ id: 3, name: 'Old Bingo', status: 'closed' });
  const { interaction, replies } = fakeInteraction({ path: 'buyin', values: { player: PLAYER, amount: '5m', pot: 'id:3', reason: 'In' } });
  await bank.execute(interaction);
  assert.match(replies[0].content, /"Old Bingo" is closed/);
});

test('pot autocomplete lists open pots for entries and all pots for pot view', async () => {
  const calls = [];
  bankDb.searchPots = async (text, opts) => { calls.push([text, opts.openOnly]); return [{ id: 3, name: 'Bingo', status: 'open' }, { id: 1, name: 'Old', status: 'closed' }]; };
  const entry = fakeInteraction({ path: 'buyin', values: { focused: { name: 'pot', value: 'bin' } } });
  await bank.autocomplete(entry.interaction);
  const viewPot = fakeInteraction({ path: 'pot view', values: { focused: { name: 'name', value: '' } } });
  await bank.autocomplete(viewPot.interaction);
  assert.deepEqual(calls, [['bin', true], ['', false]]);
  assert.deepEqual(viewPot.replies[0], [{ name: 'Bingo', value: 'id:3' }, { name: 'Old (closed)', value: 'id:1' }]);

  const outsider = fakeInteraction({ path: 'buyin', roles: [], values: { focused: { name: 'pot', value: '' } } });
  await bank.autocomplete(outsider.interaction);
  assert.deepEqual(outsider.replies[0], []);
});

test('the export has a transactions sheet and a pots sheet with plain UTC times', () => {
  const sheets = bank._internal.exportSheets({
    transactions: [{ id: 5, kind: 'income', amountGp: 100, reason: 'Raffle', occurredAt: new Date('2026-12-14T15:05:00Z'), recordedAt: new Date('2026-12-14T15:05:00Z'), byDiscordId: '9', proofCount: 0 }],
    pots: [{ pot: { id: 3, name: 'Bingo', status: 'open', reason: 'x', createdAt: new Date('2026-12-01T00:00:00Z') }, collected: 5, paidOut: 0, expenses: 0, held: 5 }],
  });
  assert.deepEqual(sheets.map(s => s.name), ['Transactions', 'Pots']);
  assert.equal(sheets[0].rows[1][1], '2026-12-14 15:05');
  assert.equal(sheets[0].rows[1][4], 100);
  assert.equal(sheets[1].rows[1][13], 5);
});

test('the export names people by ID and current name, says who exported it, and is logged', async () => {
  process.env.ADMIN_LOG_CHANNEL_ID = 'al';
  const sent = [];
  Object.assign(bankDb, {
    exportData: async () => ({
      transactions: [{ id: 5, kind: 'payout', amountGp: -100, memberId: '123', reason: 'Prize', occurredAt: new Date(), recordedAt: new Date(), byDiscordId: '999', proofCount: 0 }],
      pots: [{ pot: { id: 3, name: 'Bingo', status: 'closed', reason: 'x', byDiscordId: '777', closedBy: '999', createdAt: new Date(), closedAt: new Date() }, collected: 5, paidOut: -100, expenses: 0, held: -95, entries: 2 }],
    }),
    storedNames: async ids => new Map(ids.includes('777') ? [['777', 'Old Name'], ['123', 'Stale Snow']] : []),
  });
  const built = [];
  const { buildXlsx } = require('../src/utils/xlsx.js');
  const { interaction, replies } = fakeInteraction({ path: 'export', values: { from: '2026-12-01', to: '2026-12-31' } });
  interaction.member.displayName = 'Pauli';
  interaction.guild.members.fetch = async ({ user }) => new Map(user.filter(id => id !== '777').map(id => [id, { id, displayName: id === '123' ? 'Snow' : 'Pauli' }]));
  interaction.client.channels.fetch = async () => ({ send: async payload => { sent.push(payload.embeds[0].toJSON()); } });
  await bank.execute(interaction);

  assert.match(replies[0].content, /the 1 pots with entries in that range \(their totals cover that range only\)/);
  assert.equal(replies[0].files.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, '🏦 Bank exported');
  assert.match(sent[0].description, /^<@999> \(Pauli, ID 999\) exported 1 entries from 2026-12-01 to 2026-12-31/);

  const sheets = bank._internal.exportSheets(await bankDb.exportData(), new Map([['123', 'Snow'], ['999', 'Pauli'], ['777', 'Old Name']]),
    { at: new Date('2026-12-14T15:05:00Z'), by: 'Pauli', byId: '999', range: '2026-12-01 to 2026-12-31' });
  const [txHeader, tx] = sheets[0].rows;
  assert.deepEqual([tx[txHeader.indexOf('Member ID')], tx[txHeader.indexOf('Member')]], ['123', 'Snow']);
  assert.deepEqual([tx[txHeader.indexOf('Recorded by ID')], tx[txHeader.indexOf('Recorded by')]], ['999', 'Pauli']);
  const [potHeader, pot] = sheets[1].rows;
  assert.deepEqual([pot[potHeader.indexOf('Opened by ID')], pot[potHeader.indexOf('Opened by')]], ['777', 'Old Name']);
  assert.deepEqual([pot[potHeader.indexOf('Closed by ID')], pot[potHeader.indexOf('Closed by')]], ['999', 'Pauli']);
  const about = Object.fromEntries(sheets[2].rows);
  assert.deepEqual([about['Exported by'], about['Exported by ID'], about['Exported (UTC)']], ['Pauli', '999', '2026-12-14 15:05']);
  assert.ok(buildXlsx(sheets).length > 0);
});

test('current names come from the server, then the stored name for people who left', async () => {
  bankDb.storedNames = async () => new Map([['1', 'Stored One'], ['2', 'Stored Two']]);
  const fetched = [];
  const guild = {
    members: {
      cache: new Map([['3', { id: '3', displayName: 'Cached Three' }]]),
      fetch: async ({ user }) => { fetched.push(...user); return new Map(user.filter(id => id === '1').map(id => [id, { id, displayName: 'Now One' }])); },
    },
  };
  const names = await bank._internal.currentNames(guild, ['1', '2', null, '1', '3']);
  assert.deepEqual([...names.entries()].sort(), [['1', 'Now One'], ['2', 'Stored Two'], ['3', 'Cached Three']]);
  assert.deepEqual(fetched, ['1', '2'], 'only people not in the cache are fetched');

  const offline = { members: { cache: new Map(), fetch: async () => { throw new Error('timed out'); } } };
  assert.equal((await bank._internal.currentNames(offline, ['1'])).get('1'), 'Stored One');
});

test('every Confirm press is logged with who pressed it; a failed save is an error and a connection error checks the database', async () => {
  stubWrites();
  const first = fakeInteraction({ path: 'income', values: { amount: '5m', reason: 'Raffle' } });
  await bank.execute(first.interaction);
  const ok = fakeButton(buttonIds(first.replies[0])[0]);
  ok.button.member.displayName = 'Pauli';
  await bank.handleBankButton(ok.button);
  assert.deepEqual(logged, [{ id: '999', name: 'Pauli', command: 'bank income confirm', error: null, denied: false }]);
  assert.equal(healthChecks, 0);

  bankDb.recordTransaction = async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' }); };
  const second = fakeInteraction({ path: 'income', values: { amount: '5m', reason: 'Raffle' } });
  await bank.execute(second.interaction);
  const failed = fakeButton(buttonIds(second.replies[0])[0]);
  await bank.handleBankButton(failed.button);
  assert.equal(logged[1].command, 'bank income confirm');
  assert.match(logged[1].error.message, /ECONNREFUSED/);
  assert.equal(healthChecks, 1);
  assert.match(failed.updates.at(-1).content, /nothing was saved/);

  // A refusal is not an error.
  bankDb.recordTransaction = async () => { throw new BankError('The pot "Bingo" is closed.'); };
  const third = fakeInteraction({ path: 'income', values: { amount: '5m', reason: 'Raffle' } });
  await bank.execute(third.interaction);
  await bank.handleBankButton(fakeButton(buttonIds(third.replies[0])[0]).button);
  assert.equal(logged[2].error, null);
});

test('the admin log names who did it by mention, current name and ID', async () => {
  process.env.ADMIN_LOG_CHANNEL_ID = 'al';
  stubWrites();
  const sent = [];
  const first = fakeInteraction({ path: 'pot open', values: { name: 'Bingo', reason: 'Buy-ins' } });
  bankDb.findPotByName = async () => null;
  await bank.execute(first.interaction);
  const press = fakeButton(buttonIds(first.replies[0])[0]);
  press.button.member.displayName = 'Pauli';
  press.button.client.channels.fetch = async () => ({ send: async payload => { sent.push(payload.embeds[0].toJSON()); } });
  await bank.handleBankButton(press.button);
  assert.equal(sent[0].title, '🏦 Pot opened');
  assert.match(sent[0].description, /^<@999> \(Pauli, ID 999\) opened the pot \*\*Bingo\*\*/);
});

test('/bank proof posts exactly the images it saved', async () => {
  const posted = [];
  Object.assign(bankDb, {
    getTransaction: async id => ({ id }),
    addProofs: async () => ({ saved: 2, skipped: 0, ids: [7, 8] }),
  });
  bankProof.downloadProof = async a => ({ filename: a.name, contentType: 'image/png', sizeBytes: 3, sha256: a.name, data: Buffer.from('abc') });
  checkbook.postProofs = async (client, id, ids) => { posted.push([id, ids]); };
  const { interaction, replies } = fakeInteraction({
    path: 'proof', values: { id: 42, reason: 'Trade' },
    attachments: { image: { name: 'a.png', contentType: 'image/png', size: 3, url: 'u' }, image2: { name: 'b.png', contentType: 'image/png', size: 3, url: 'u' } },
  });
  await bank.execute(interaction);
  assert.deepEqual(posted, [[42, [7, 8]]]);
  assert.match(replies[0].content, /Added 2 image\(s\) to \*\*#42\*\*/);
});

test('closing a pot reports what it held at the moment it closed', async () => {
  const { writes } = stubWrites();
  bankDb.getPot = async () => ({ id: 3, name: 'Bingo', status: 'open' });
  bankDb.potSummary = async () => ({ collected: 0, paidOut: 0, expenses: 0, held: 0, entries: 0, payers: [] });
  bankDb.closePot = async args => { writes.push(['closePot', args]); return { id: 3, name: 'Bingo', held: 50_000_000 }; };
  const { interaction, replies } = fakeInteraction({ path: 'pot close', values: { name: 'id:3', reason: 'Done' } });
  await bank.execute(interaction);
  const press = fakeButton(buttonIds(replies[0])[0]);
  await bank.handleBankButton(press.button);
  assert.match(press.updates.at(-1).content, /Closed the pot \*\*Bingo\*\*\. It still held \*\*50,000,000 GP\*\*/);
});

test('closing a pot locks the bank and reads the held amount in the same transaction', async () => {
  const db = mockPg(sql => {
    if (/update event_pots/.test(sql)) return { rows: [{ id: '3', name: 'Bingo', status: 'closed', reason: 'x', by_discord_id: '9', created_at: new Date(), closed_at: new Date() }] };
    if (/as held from clan_transactions where pot_id/.test(sql)) return { rows: [{ held: '45' }] };
  });
  const pot = await createStore(() => db.pool).closePot({ potId: 3, reason: 'Done', byDiscordId: '9' });
  assert.equal(pot.held, 45);
  const order = db.calls.map(c => c.sql.split(' ')[0]);
  assert.equal(order[0], 'begin');
  assert.match(db.calls[1].sql, /pg_advisory_xact_lock/);
  assert.equal(order.at(-1), 'commit');
});

test('a ranged export lists only pots with entries in the range, from one grouped query', async () => {
  const db = mockPg(sql => (/from event_pots p/.test(sql)
    ? { rows: [{ id: '3', name: 'Bingo', status: 'open', reason: 'x', by_discord_id: '9', created_at: new Date(), collected: '5', paid_out: '0', expenses: '0', held: '5', entries: '1' }] }
    : { rows: [] }));
  const from = new Date('2026-12-01T00:00:00Z');
  const to = new Date('2027-01-01T00:00:00Z');
  const data = await createStore(() => db.pool).exportData({ from, to });
  assert.deepEqual(data.pots.map(p => [p.pot.id, p.held, p.entries]), [[3, 5, 1]]);
  const potQueries = db.find(/from event_pots/);
  assert.equal(potQueries.length, 1);
  assert.match(potQueries[0].sql, /having/);
  assert.deepEqual(potQueries[0].params, [from, to]);
});

test('the reply says saved as soon as the entry is saved, and a failed follow-up step never says nothing was saved', async () => {
  const { writes } = stubWrites();
  let release;
  const steps = [];
  checkbook.afterRecord = async (client, id, proofs) => { steps.push(['checkbook', id, proofs.length]); await new Promise(resolve => { release = resolve; }); };
  donationBoard.afterDonationChange = async () => { throw new Error('roles broke'); };
  const { interaction, replies } = fakeInteraction({ values: { player: PLAYER, amount: '10m', reason: 'Gift' } });
  await bank.execute(interaction);
  const press = fakeButton(buttonIds(replies[0])[0]);
  const done = bank.handleBankButton(press.button);
  while (!release) await new Promise(resolve => setImmediate(resolve));

  // The check book is still posting, and the reply already says saved.
  assert.equal(writes.length, 1);
  assert.match(press.updates.at(-1).content, /✅ Saved \*\*#42\*\*/);
  assert.equal(logged.length, 1);
  release();
  await done;
  assert.deepEqual(steps, [['checkbook', 42, 0]]);
  assert.ok(press.updates.every(u => !/nothing was saved/.test(u.content ?? '')));
});

test('the tier line is added to the reply once the donation steps finish', async () => {
  stubWrites();
  donationBoard.afterDonationChange = async () => '🎉 Reached a new tier.';
  const { interaction, replies } = fakeInteraction({ values: { player: PLAYER, amount: '10m', reason: 'Gift' } });
  await bank.execute(interaction);
  const press = fakeButton(buttonIds(replies[0])[0]);
  await bank.handleBankButton(press.button);
  const contents = press.updates.map(u => u.content);
  assert.match(contents.at(-2), /Saved \*\*#42\*\*/);
  assert.doesNotMatch(contents.at(-2), /new tier/);
  assert.match(contents.at(-1), /Saved \*\*#42\*\*[\s\S]*🎉 Reached a new tier\./);
});

test('a new entry is posted to the check book with the images just saved, each once', async () => {
  stubWrites();
  const posted = [];
  checkbook.afterRecord = async (client, id, proofs) => { posted.push(proofs.map(p => p.filename)); };
  bankProof.downloadProof = async a => ({ filename: a.name, contentType: 'image/png', sizeBytes: 3, sha256: a.url, data: Buffer.from('abc') });
  const { interaction, replies } = fakeInteraction({
    path: 'income', values: { amount: '5m', reason: 'x' },
    attachments: {
      proof: { name: 'a.png', contentType: 'image/png', size: 3, url: 'same' },
      proof2: { name: 'b.png', contentType: 'image/png', size: 3, url: 'same' },
      proof3: { name: 'c.png', contentType: 'image/png', size: 3, url: 'other' },
    },
  });
  await bank.execute(interaction);
  await bank.handleBankButton(fakeButton(buttonIds(replies[0])[0]).button);
  assert.deepEqual(posted, [['a.png', 'c.png']]);

  // Given the images, postEntry doesn't read them back.
  process.env.CHECKBOOK_CHANNEL_ID = 'cb';
  const reads = [];
  bankDb.getTransaction = async (id, opts) => { reads.push(opts); return { id, kind: 'income', amountGp: 5, reason: 'x', byDiscordId: '9', occurredAt: new Date(), recordedAt: new Date(), balanceAfter: 5, proofCount: 1 }; };
  bankDb.setCheckbookMessageId = async () => {};
  const channel = fakeChannel();
  await checkbook.postEntry(clientWith(channel), 5, [{ filename: 'a.png', sizeBytes: 3, data: Buffer.from('abc') }]);
  assert.deepEqual(reads, [{ withProofs: false }]);
  assert.equal(channel.sent[0].payload.files.length, 1);
});

test('cancel, an expired preview and a press without the role are logged', async () => {
  stubWrites();
  const first = fakeInteraction({ path: 'income', values: { amount: '5m', reason: 'Raffle' } });
  await bank.execute(first.interaction);
  await bank.handleBankButton(fakeButton(buttonIds(first.replies[0])[1]).button);

  const second = fakeInteraction({ path: 'income', values: { amount: '5m', reason: 'Raffle' } });
  await bank.execute(second.interaction);
  for (const entry of bank._internal.pending.values()) entry.expiresAt = Date.now() - 1;
  await bank.handleBankButton(fakeButton(buttonIds(second.replies[0])[0]).button);
  await bank.handleBankButton(fakeButton('bank:confirm:gone').button);

  const third = fakeInteraction({ path: 'income', values: { amount: '5m', reason: 'Raffle' } });
  await bank.execute(third.interaction);
  await bank.handleBankButton(fakeButton(buttonIds(third.replies[0])[0], { roles: [] }).button);

  assert.deepEqual(logged.map(l => [l.command, l.denied]), [
    ['bank income cancel', false],
    ['bank income confirm expired', false],
    ['bank preview confirm expired', false],
    ['bank income confirm', true],
  ]);
});

test('a huge amount gets the cap message, not the whole-number one', async () => {
  assert.throws(() => bankDb.checkEntry({ kind: 'income', amountGp: 1e30 }), /at most 10,000,000,000,000 GP/);
  stubWrites();
  const { interaction, replies } = fakeInteraction({ path: 'income', values: { amount: '99999999999999999999999t', reason: 'x' } });
  await bank.execute(interaction);
  assert.match(replies[0].content, /at most 10,000,000,000,000 GP/);
});

test('the donation leaderboard asks people to reach out to staff', () => {
  const description = donationBoard._internal.buildHeaderEmbed().toJSON().description;
  assert.match(description, /reach out to staff \(<@&owner>, <@&templar>, <@&coord>\)/);
  delete process.env.COORDINATOR_ROLE_ID;
  try {
    assert.match(donationBoard._internal.buildHeaderEmbed().toJSON().description, /staff \(<@&owner>, <@&templar>\)/);
  } finally {
    process.env.COORDINATOR_ROLE_ID = 'coord';
  }
});
