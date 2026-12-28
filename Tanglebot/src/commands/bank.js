const crypto = require('crypto');
const {
  SlashCommandBuilder, MessageFlags, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder,
} = require('discord.js');
const bankDb = require('../utils/bankDb');
const bankProof = require('../utils/bankProof');
const checkbook = require('../utils/checkbook');
const donationBoard = require('../utils/donationBoard');
const { kindLabel, signedGp, balanceText, when, entryLine, entryEmbed, KIND_LABELS } = require('../utils/bankFormat');
const { parseGpAmount, formatNumber, truncate, hasAnyRole, discordTimestamp } = require('../utils/common');
const { refuseWithoutRole } = require('../utils/roleCheck');
const { notifyAdminLog } = require('../utils/adminLog');
const { DEFAULT_EMBED_COLOR, ALERT_COLOR, SUCCESS_COLOR } = require('../utils/embedColor');
const { buildXlsx } = require('../utils/xlsx');
const commandLog = require('../utils/commandLog');
const dbHealth = require('../utils/dbHealth');

const { BankError, KIND_RULES, REASON_MAX, NAME_MAX } = bankDb;

const BUTTON_PREFIX = 'bank:';
const PREVIEW_TTL_MS = 5 * 60 * 1000;
const NO_PINGS = { parse: [] };
const DAY_MS = 24 * 60 * 60 * 1000;
const PROOF_OPTIONS = ['proof', 'proof2', 'proof3'];

// Owner, Templar or Coordinator; adjust and void are Owner or Templar only.
const staffRoles = () => [process.env.OWNER_ROLE_ID, process.env.TEMPLAR_ROLE_ID, process.env.COORDINATOR_ROLE_ID];
const seniorRoles = () => [process.env.OWNER_ROLE_ID, process.env.TEMPLAR_ROLE_ID];
const SENIOR_PATHS = new Set(['adjust', 'void']);

// Subcommand -> the kind of entry it records.
const ENTRY_KINDS = { donation: 'donation', buyin: 'buy_in', payout: 'payout', expense: 'expense', income: 'income', adjust: 'adjustment' };

// ── Options ──────────────────────────────────────────────────────────────────

const playerOption = (required, description) => o => o.setName('player').setDescription(description).setRequired(required);
const amountOption = description => o => o.setName('amount').setDescription(description).setRequired(true).setMaxLength(30);
const reasonOption = o => o.setName('reason').setDescription('Why (required, up to 200 characters)').setRequired(true).setMaxLength(REASON_MAX);
const potOption = (required, description = 'Event pot (open pots)') => o =>
  o.setName('pot').setDescription(description).setRequired(required).setAutocomplete(true);
const dateOption = o => o.setName('date').setDescription('When it happened, YYYY-MM-DD (UTC). Leave empty for now').setMaxLength(10);
const idOption = o => o.setName('id').setDescription('Entry ID, e.g. 42').setRequired(true).setMinValue(1);

function addProofOptions(sub) {
  sub.addAttachmentOption(o => o.setName('proof').setDescription('Proof image (PNG, JPEG, WEBP or GIF, up to 8 MB)'));
  sub.addAttachmentOption(o => o.setName('proof2').setDescription('Another proof image'));
  sub.addAttachmentOption(o => o.setName('proof3').setDescription('Another proof image'));
  return sub;
}

// ── Pending previews ─────────────────────────────────────────────────────────

// token -> { userId, draft, expiresAt }, in memory.
const pending = new Map();

function savePending(userId, draft, now = Date.now()) {
  for (const [token, entry] of pending) if (entry.expiresAt <= now) pending.delete(token);
  const token = crypto.randomBytes(8).toString('hex');
  const expiresAt = now + PREVIEW_TTL_MS;
  pending.set(token, { userId, draft, expiresAt });
  return { token, expiresAt };
}

function buttonsRow(token, { confirmLabel = 'Confirm', danger = false } = {}) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${BUTTON_PREFIX}confirm:${token}`).setLabel(confirmLabel)
      .setStyle(danger ? ButtonStyle.Danger : ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`${BUTTON_PREFIX}cancel:${token}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary)
  );
}

// "donation", "pot close", ...
function commandPath(interaction) {
  const group = interaction.options.getSubcommandGroup(false);
  const sub = interaction.options.getSubcommand();
  return group ? `${group} ${sub}` : sub;
}

// ── Parsing ──────────────────────────────────────────────────────────────────

// "YYYY-MM-DD" -> that day at 00:00 UTC (ms), or null if it isn't a real date.
function parseDay(raw) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw ?? '').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const date = new Date(ms);
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d || y < 2000) return null;
  return ms;
}

// The entry's date: null (now) when unset, now for today, otherwise noon UTC that day.
function occurredAtFrom(raw, now = new Date()) {
  if (!raw) return null;
  const day = parseDay(raw);
  if (day === null) throw new BankError('Write the date as YYYY-MM-DD, e.g. 2026-12-14.');
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (day > today) throw new BankError("The date can't be in the future.");
  return day === today ? now : new Date(day + DAY_MS / 2);
}

// The amount for a kind, signed (money out is negative). Throws a BankError if unreadable.
function amountFor(kind, raw) {
  const signed = kind === 'adjustment';
  const parsed = parseGpAmount(raw, { allowNegative: signed });
  if (parsed === null || parsed === 0) {
    throw new BankError(
      `Couldn't read an amount from "${truncate(String(raw).replace(/[`*_~|]/g, ''), 40)}". Use a number or shorthand like \`10m\`, \`250k\` or \`1.5b\`` +
      (signed ? ', with a leading `-` to take GP off.' : '.')
    );
  }
  return KIND_RULES[kind].sign === -1 ? -parsed : parsed;
}

// The pot picked from the list ("id:<n>"). Throws if it was typed, is missing, or is closed.
async function resolvePot(raw, { openOnly }) {
  const idMatch = /^id:(\d{1,15})$/.exec(String(raw ?? '').trim());
  const pot = idMatch ? await bankDb.getPot(Number(idMatch[1])) : null;
  if (!pot) throw new BankError('Pick a pot from the list.');
  if (openOnly && pot.status !== 'open') throw new BankError(`The pot "${pot.name}" is closed.`);
  return pot;
}

// The competition picked from the list ("comp:<id>"). Throws if it was typed or isn't one of the newest listed.
async function resolveCompetition(raw) {
  const idMatch = /^comp:(\d{1,9})$/.exec(String(raw ?? '').trim());
  const competition = idMatch ? await bankDb.getRecentCompetition(Number(idMatch[1])) : null;
  if (!competition) throw new BankError('Pick a competition from the list.');
  return competition;
}

// "Donation total: before → after GP (base … + … through the bank)" for a change of amount.
function donationTotalLine(breakdown, amount) {
  const after = breakdown.total + amount;
  return `**Donation total:** ${formatNumber(breakdown.total)} → ${formatNumber(after)} GP ` +
    `(base ${formatNumber(breakdown.base)} + ${formatNumber(breakdown.viaBank + amount)} through the bank)`;
}

// The member behind a user option: { discordId, displayName, joinedAt }.
async function memberInfo(interaction, user) {
  const member = await interaction.guild?.members.fetch(user.id).catch(() => null);
  return { discordId: user.id, displayName: member?.displayName || user.globalName || user.username, joinedAt: member?.joinedAt ?? null };
}

// The proof attachments given, checked. Throws a BankError naming the first problem.
function proofAttachments(interaction, names = PROOF_OPTIONS) {
  const attachments = names.map(n => interaction.options.getAttachment(n)).filter(Boolean);
  for (const a of attachments) {
    const problem = bankProof.proofProblem(a);
    if (problem) throw new BankError(problem);
  }
  return attachments.map(bankProof.describeAttachment);
}

async function downloadAll(attachments) {
  try {
    return await Promise.all(attachments.map(a => bankProof.downloadProof(a)));
  } catch (err) {
    throw new BankError(`${err.message} Nothing was saved.`);
  }
}

// ── Replies ──────────────────────────────────────────────────────────────────

async function respond(interaction, payload) {
  const body = typeof payload === 'string' ? { content: payload } : payload;
  if (interaction.deferred || interaction.replied) return interaction.editReply({ allowedMentions: NO_PINGS, ...body });
  return interaction.reply({ flags: MessageFlags.Ephemeral, allowedMentions: NO_PINGS, ...body });
}

function previewEmbed(title, lines, expiresAt, color = DEFAULT_EMBED_COLOR) {
  const text = [...lines, '', `Nothing is saved until you press the button. This preview expires ${discordTimestamp(expiresAt, 'R')}.`];
  return new EmbedBuilder().setTitle(title).setDescription(truncate(text.join('\n'), 4096)).setColor(color);
}

async function sendPreview(interaction, draft, title, lines, { confirmLabel, danger = false, color } = {}) {
  const { token, expiresAt } = savePending(interaction.user.id, { ...draft, path: commandPath(interaction) });
  await respond(interaction, {
    embeds: [previewEmbed(title, lines, expiresAt, color)],
    components: [buttonsRow(token, { confirmLabel, danger })],
  });
}

// The person's current server name, or their account name.
function nameOf(interaction) {
  return interaction.member?.displayName ?? interaction.user.globalName ?? interaction.user.username;
}

// "Name (id)", for console logs.
const who = interaction => `${nameOf(interaction)} (${interaction.user.id})`;

// "<@id> (Name, ID id)", for the admin log.
const whoMention = interaction => `<@${interaction.user.id}> (${nameOf(interaction)}, ID ${interaction.user.id})`;

function adminLog(client, title, description, color = DEFAULT_EMBED_COLOR) {
  return notifyAdminLog(client, title, truncate(description, 4000), [], color);
}

// The trimmed reason option. Throws a BankError if it is blank.
function readReason(interaction) {
  const reason = String(interaction.options.getString('reason', true)).trim();
  if (!reason) throw new BankError('A reason is required.');
  return reason;
}

// Runs the steps after a save at the same time. Each one logs its own failures; a rejection is logged
// here. Returns their results (null for a rejection).
async function afterSave(label, steps) {
  const results = await Promise.allSettled(steps);
  return results.map(r => {
    if (r.status === 'fulfilled') return r.value;
    console.error(`[Bank] ${label}:`, r.reason);
    return null;
  });
}

const typedAmount = raw => `\`${truncate(String(raw).replace(/`/g, ''), 30)}\``;

// ── Recording entries ────────────────────────────────────────────────────────

async function previewEntry(interaction, sub) {
  const kind = ENTRY_KINDS[sub];
  const amountRaw = interaction.options.getString('amount', true);
  const amountGp = amountFor(kind, amountRaw);
  const reason = readReason(interaction);
  const user = interaction.options.getUser('player');
  const potRaw = interaction.options.getString('pot');
  const competitionRaw = interaction.options.getString('competition');
  const paidTo = interaction.options.getString('paid_to')?.trim() || null;
  const occurredAt = occurredAtFrom(interaction.options.getString('date'));
  const attachments = proofAttachments(interaction);

  const [member, pot, competition, balance, breakdown] = await Promise.all([
    user ? memberInfo(interaction, user) : null,
    potRaw ? resolvePot(potRaw, { openOnly: true }) : null,
    competitionRaw ? resolveCompetition(competitionRaw) : null,
    bankDb.getBalance(),
    kind === 'donation' && user ? bankDb.donationBreakdown(user.id) : null,
  ]);
  bankDb.checkEntry({ kind, amountGp, memberId: member?.discordId, potId: pot?.id });

  const draft = {
    action: 'record', kind, amountGp, member, potId: pot?.id ?? null, potName: pot?.name ?? null,
    womCompetitionId: competition?.id ?? null, paidTo, reason, occurredAt, attachments,
  };
  const lines = [`**Amount:** ${signedGp(amountGp)} (you typed ${typedAmount(amountRaw)})`];
  if (member) lines.push(`**Member:** <@${member.discordId}>`);
  if (pot) lines.push(`**Pot:** ${pot.name}`);
  if (competition) lines.push(`**Competition:** ${competition.title}`);
  if (paidTo) lines.push(`**Paid to:** ${paidTo}`);
  lines.push(`**Reason:** ${reason}`);
  lines.push(`**Date:** ${occurredAt ? when(occurredAt) : 'Now'}`);
  lines.push(`**Proof:** ${attachments.length ? attachments.map(a => a.name).join(', ') : 'None'}`);
  lines.push(`**Balance:** ${balanceText(balance)} → ${balanceText(balance + amountGp)}`);
  if (kind === 'donation') {
    lines.push(donationTotalLine(breakdown, amountGp));
    lines.push('', `Also adds it to <@${member.discordId}>'s donation total and updates the leaderboard.`);
  }
  await sendPreview(interaction, draft, `Confirm ${kindLabel(kind)}`, lines, { color: amountGp > 0 ? SUCCESS_COLOR : ALERT_COLOR });
}

// Each first-seen image once, as the database saves them.
function uniqueProofs(proofs) {
  const seen = new Set();
  return proofs.filter(p => !seen.has(p.sha256) && seen.add(p.sha256));
}

// The steps after a donation's total changed: roles, milestone, leaderboard. Returns the tier line.
function donationFollowUp(interaction, discordId, donation) {
  return donationBoard.afterDonationChange({
    guild: interaction.guild, botUserId: interaction.client.user?.id, discordId,
    before: donation.before, after: donation.after, byDiscordId: interaction.user.id,
  });
}

// Saves the entry. Returns { content, after }: after() runs the admin log, check book and donation
// steps and returns lines to add to the reply.
async function confirmRecord(interaction, draft) {
  const proofs = await downloadAll(draft.attachments);
  const result = await bankDb.recordTransaction({ ...draft, byDiscordId: interaction.user.id, proofs });
  const memberId = draft.member?.discordId ?? null;
  const tx = { ...draft, id: result.id, memberId, voidedById: null, occurredAt: draft.occurredAt ?? new Date() };
  console.log(`[Bank] ${who(interaction)} recorded #${result.id} ${draft.kind} ${draft.amountGp}`);

  const lines = [`✅ Saved **#${result.id}**: **${signedGp(draft.amountGp)}** ${kindLabel(draft.kind)}${memberId ? ` for <@${memberId}>` : ''}. Balance now **${balanceText(result.balanceAfter)}**.`];
  if (result.proofs.skipped) lines.push(`${result.proofs.skipped} duplicate image(s) skipped.`);
  if (result.donation) lines.push(`<@${memberId}>'s donation total is now **${formatNumber(result.donation.after)}** GP.`);

  const after = async () => {
    const [, , tierLine] = await afterSave(`Steps after #${result.id}`, [
      adminLog(interaction.client, '🏦 Bank entry recorded', `${whoMention(interaction)} recorded ${entryLine(tx, { reasonMax: 200 })}\nBalance now **${balanceText(result.balanceAfter)}**.`),
      checkbook.afterRecord(interaction.client, result.id, uniqueProofs(proofs)),
      result.donation ? donationFollowUp(interaction, memberId, result.donation) : null,
    ]);
    return tierLine ? [tierLine] : [];
  };
  return { content: lines.join('\n'), after };
}

// ── Void ─────────────────────────────────────────────────────────────────────

async function previewVoid(interaction) {
  const id = interaction.options.getInteger('id', true);
  const reason = readReason(interaction);
  const [tx, balance] = await Promise.all([bankDb.getTransaction(id), bankDb.getBalance()]);
  const refusal = bankDb.voidRefusal(tx);
  if (refusal) throw new BankError(refusal);

  const lines = [
    `This cancels **#${tx.id}**:`,
    entryLine(tx, { reasonMax: 200 }),
    '',
    `**Original amount:** ${signedGp(tx.amountGp)}`,
    `**The void records:** ${signedGp(-tx.amountGp)}`,
  ];
  if (tx.memberId) lines.push(`**Member:** <@${tx.memberId}>`);
  if (tx.potName) lines.push(`**Pot:** ${tx.potName}`);
  lines.push(`**Void reason:** ${reason}`);
  lines.push(`**Balance:** ${balanceText(balance)} → ${balanceText(balance - tx.amountGp)}`);
  if (tx.kind === 'donation') {
    const breakdown = await bankDb.donationBreakdown(tx.memberId);
    const baseProblem = bankDb.baseRefusal(tx, breakdown);
    if (baseProblem) throw new BankError(baseProblem);
    lines.push(donationTotalLine(breakdown, -tx.amountGp));
    lines.push('', `Also takes **${formatNumber(tx.amountGp)}** GP off <@${tx.memberId}>'s donation total and updates the leaderboard.`);
  }
  await sendPreview(interaction, { action: 'void', id: tx.id, reason }, `Confirm void of #${tx.id}`, lines, {
    confirmLabel: `Void #${tx.id}`, danger: true, color: ALERT_COLOR,
  });
}

async function confirmVoid(interaction, draft) {
  const result = await bankDb.voidTransaction({ id: draft.id, reason: draft.reason, byDiscordId: interaction.user.id });
  const { original } = result;
  console.log(`[Bank] ${who(interaction)} voided #${original.id} with #${result.id}`);

  const lines = [`✅ Voided **#${original.id}** with **#${result.id}** (${signedGp(-original.amountGp)}). Balance now **${balanceText(result.balanceAfter)}**.`];
  if (result.donation) lines.push(`<@${original.memberId}>'s donation total is now **${formatNumber(result.donation.after)}** GP.`);

  const after = async () => {
    const [, , tierLine] = await afterSave(`Steps after void #${result.id}`, [
      adminLog(
        interaction.client, '🏦 Bank entry voided',
        `${whoMention(interaction)} voided ${entryLine(original, { reasonMax: 200 })}\nVoid **#${result.id}**: ${draft.reason}\nBalance now **${balanceText(result.balanceAfter)}**.`,
        ALERT_COLOR
      ),
      checkbook.afterVoid(interaction.client, result.id, original.id),
      result.donation ? donationFollowUp(interaction, original.memberId, result.donation) : null,
    ]);
    return tierLine ? [tierLine] : [];
  };
  return { content: lines.join('\n'), after };
}

// ── Pots ─────────────────────────────────────────────────────────────────────

async function previewPotOpen(interaction) {
  const name = String(interaction.options.getString('name', true)).trim();
  if (!name) throw new BankError('A pot name is required.');
  const reason = readReason(interaction);
  const existing = await bankDb.findPotByName(name);
  if (existing?.status === 'open') throw new BankError(`There is already an open pot named "${existing.name}".`);
  await sendPreview(interaction, { action: 'potOpen', name, reason }, 'Confirm new pot', [
    `**Pot:** ${name}`,
    `**Reason:** ${reason}`,
    '',
    'Buy-ins, payouts, expenses and income can then be tagged to it.',
  ], { confirmLabel: 'Open pot' });
}

async function confirmPotOpen(interaction, draft) {
  const pot = await bankDb.openPot({ name: draft.name, reason: draft.reason, byDiscordId: interaction.user.id });
  console.log(`[Bank] ${who(interaction)} opened pot ${pot.id} "${pot.name}"`);
  const after = async () => {
    await afterSave(`Steps after opening pot ${pot.id}`, [
      adminLog(interaction.client, '🏦 Pot opened', `${whoMention(interaction)} opened the pot **${pot.name}**: ${pot.reason}`),
      checkbook.refreshSummary(interaction.client),
    ]);
    return [];
  };
  return { content: `✅ Opened the pot **${pot.name}**.`, after };
}

function potTotalsLines(s) {
  return [
    `**Collected:** ${signedGp(s.collected)}`,
    `**Paid out:** ${signedGp(s.paidOut)}`,
    `**Expenses:** ${signedGp(s.expenses)}`,
    `**Held:** ${balanceText(s.held)}`,
  ];
}

async function previewPotClose(interaction) {
  const reason = readReason(interaction);
  const pot = await resolvePot(interaction.options.getString('name', true), { openOnly: true });
  const summary = await bankDb.potSummary(pot.id);
  const holds = summary.held !== 0;
  const lines = [`**Pot:** ${pot.name}`, ...potTotalsLines(summary), `**Reason:** ${reason}`, ''];
  if (holds) {
    lines.push(
      `⚠️ **${pot.name} still holds ${balanceText(summary.held)}.** Closing it stops new entries; the GP stays in the bank balance. Pay it out first, or confirm to close anyway.`
    );
  } else {
    lines.push('Closing it stops new entries and removes it from the summary.');
  }
  await sendPreview(interaction, { action: 'potClose', potId: pot.id, reason }, `Confirm closing ${truncate(pot.name, 200)}`, lines, {
    confirmLabel: holds ? 'Close anyway' : 'Close pot', danger: holds, color: holds ? ALERT_COLOR : DEFAULT_EMBED_COLOR,
  });
}

async function confirmPotClose(interaction, draft) {
  const pot = await bankDb.closePot({ potId: draft.potId, reason: draft.reason, byDiscordId: interaction.user.id });
  console.log(`[Bank] ${who(interaction)} closed pot ${pot.id} "${pot.name}"`);
  const heldNote = pot.held !== 0 ? ` It still held **${balanceText(pot.held)}**.` : '';
  const after = async () => {
    await afterSave(`Steps after closing pot ${pot.id}`, [
      adminLog(interaction.client, '🏦 Pot closed', `${whoMention(interaction)} closed the pot **${pot.name}**: ${draft.reason}${heldNote}`),
      checkbook.refreshSummary(interaction.client),
    ]);
    return [];
  };
  return { content: `✅ Closed the pot **${pot.name}**.${heldNote}`, after };
}

async function potView(interaction) {
  const pot = await resolvePot(interaction.options.getString('name', true), { openOnly: false });
  const s = await bankDb.potSummary(pot.id);
  const lines = [
    `**Status:** ${pot.status === 'open' ? 'Open' : `Closed ${when(pot.closedAt)}${pot.closeReason ? ` — ${pot.closeReason}` : ''}`}`,
    `**Opened:** ${when(pot.createdAt)} by <@${pot.byDiscordId}> — ${pot.reason}`,
    '',
    ...potTotalsLines(s),
    `**Entries:** ${s.entries}`,
    '',
    '**Buy-ins by member**',
    ...(s.payers.length ? s.payers.map(p => `• <@${p.memberId}>: ${formatNumber(p.paid)} GP`) : ['None']),
  ];
  const embed = new EmbedBuilder().setTitle(`🏷️ ${truncate(pot.name, 240)}`).setDescription(truncate(lines.join('\n'), 4096)).setColor(DEFAULT_EMBED_COLOR);
  await respond(interaction, { embeds: [embed] });
}

// ── Proof, view, balance, recent, export ─────────────────────────────────────

async function addProof(interaction) {
  const id = interaction.options.getInteger('id', true);
  const reason = readReason(interaction);
  const attachments = proofAttachments(interaction, ['image', 'image2', 'image3']);
  if (!attachments.length) throw new BankError('Attach at least one image.');
  const tx = await bankDb.getTransaction(id);
  if (!tx) throw new BankError('There is no entry with that ID.');

  const proofs = await downloadAll(attachments);
  const { saved, skipped, ids } = await bankDb.addProofs({ transactionId: id, reason, byDiscordId: interaction.user.id, proofs });
  console.log(`[Bank] ${who(interaction)} added ${saved} proof image(s) to #${id}`);
  if (saved) {
    await adminLog(interaction.client, '🏦 Proof added', `${whoMention(interaction)} added ${saved} proof image(s) to **#${id}**: ${reason}`);
    await checkbook.postProofs(interaction.client, id, ids);
  }
  const parts = [saved ? `✅ Added ${saved} image(s) to **#${id}**.` : `Nothing added to **#${id}**.`];
  if (skipped) parts.push(`${skipped} image(s) were already on it.`);
  await respond(interaction, parts.join(' '));
}

async function view(interaction) {
  const id = interaction.options.getInteger('id', true);
  const tx = await bankDb.getTransaction(id, { withProofs: true });
  if (!tx) throw new BankError('There is no entry with that ID.');
  const [first = [], ...rest] = checkbook.packFiles(tx.proofs);
  await respond(interaction, { embeds: [entryEmbed(tx)], files: first });
  for (const files of rest) await interaction.followUp({ files, flags: MessageFlags.Ephemeral });
}

async function balance(interaction) {
  const [summary, pots] = await Promise.all([bankDb.balanceSummary(), bankDb.openPotsWithHeld()]);
  const byKind = new Map(summary.byKind.map(k => [k.kind, k]));
  const kindLines = Object.keys(KIND_RULES)
    .filter(kind => byKind.has(kind))
    .map(kind => `${kindLabel(kind)}: ${signedGp(byKind.get(kind).month)} this month · ${signedGp(byKind.get(kind).allTime)} all time`);
  const lines = [
    `**Balance:** ${balanceText(summary.balance)}`,
    `**Held in open pots:** ${balanceText(summary.held)}`,
    `**Free balance:** ${balanceText(summary.free)}`,
    '',
    '**Open pots**',
    ...(pots.length ? pots.map(p => `• ${p.name}: ${balanceText(p.held)}`) : ['None']),
    '',
    '**By kind** (net, months in UTC)',
    ...(kindLines.length ? kindLines : ['No entries yet']),
  ];
  const embed = new EmbedBuilder().setTitle('🏦 Clan bank balance').setDescription(truncate(lines.join('\n'), 4096)).setColor(DEFAULT_EMBED_COLOR);
  await respond(interaction, { embeds: [embed] });
}

async function recent(interaction) {
  const user = interaction.options.getUser('player');
  const kind = interaction.options.getString('kind');
  const potRaw = interaction.options.getString('pot');
  const pot = potRaw ? await resolvePot(potRaw, { openOnly: false }) : null;
  const page = interaction.options.getInteger('page') ?? 1;
  const result = await bankDb.listTransactions({ memberId: user?.id ?? null, kind, potId: pot?.id ?? null, page });

  const filters = [user && `<@${user.id}>`, kind && kindLabel(kind), pot && `🏷️ ${pot.name}`].filter(Boolean);
  const lines = [
    ...(filters.length ? [`Filtered by ${filters.join(' · ')}`, ''] : []),
    ...(result.rows.length ? result.rows.map(tx => entryLine(tx)) : ['No entries.']),
  ];
  const embed = new EmbedBuilder()
    .setTitle('🏦 Bank entries')
    .setDescription(truncate(lines.join('\n'), 4096))
    .setFooter({ text: `Page ${result.page} of ${result.pages} · ${result.total} entries · newest first` })
    .setColor(DEFAULT_EMBED_COLOR);
  await respond(interaction, { embeds: [embed] });
}

// 2026-12-14T15:05:00Z -> "2026-12-14 15:05" (UTC).
const utcText = date => (date ? new Date(date).toISOString().slice(0, 16).replace('T', ' ') : '');

// Current server names for Discord IDs, as a Map: the server's name where the person is still in it,
// otherwise the name stored in members, otherwise ''.
async function currentNames(guild, ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  const names = await bankDb.storedNames(unique);
  const missing = [];
  for (const id of unique) {
    const cached = guild?.members.cache.get(id);
    if (cached) names.set(id, cached.displayName);
    else missing.push(id);
  }
  for (let i = 0; i < missing.length && guild; i += 100) {
    try {
      const found = await guild.members.fetch({ user: missing.slice(i, i + 100) });
      for (const member of found.values()) names.set(member.id, member.displayName);
    } catch (err) {
      console.warn('[Bank] Could not fetch current names for the export:', err.message);
    }
  }
  return names;
}

// The export's sheets. names maps Discord IDs to current names; about is { by, byId, at, range }.
function exportSheets({ transactions, pots }, names = new Map(), about = null) {
  const nameFor = id => (id ? names.get(id) ?? '' : '');
  const txRows = [
    ['ID', 'Occurred (UTC)', 'Recorded (UTC)', 'Kind', 'Amount (GP)', 'Member ID', 'Member', 'Pot', 'Competition',
      'Paid to', 'Reason', 'Voids', 'Voided by', 'Recorded by ID', 'Recorded by', 'Proof images'],
    ...transactions.map(t => [
      t.id, utcText(t.occurredAt), utcText(t.recordedAt), t.kind, t.amountGp, t.memberId ?? '', nameFor(t.memberId),
      t.potName ?? '', t.competitionTitle ?? (t.womCompetitionId ?? ''), t.paidTo ?? '', t.reason,
      t.voidsId ?? '', t.voidedById ?? '', t.byDiscordId, nameFor(t.byDiscordId), t.proofCount,
    ]),
  ];
  const potRows = [
    ['ID', 'Name', 'Status', 'Opened (UTC)', 'Opened by ID', 'Opened by', 'Closed (UTC)', 'Closed by ID', 'Closed by',
      'Entries', 'Collected', 'Paid out', 'Expenses', 'Held', 'Reason', 'Close reason'],
    ...pots.map(s => [
      s.pot.id, s.pot.name, s.pot.status, utcText(s.pot.createdAt), s.pot.byDiscordId, nameFor(s.pot.byDiscordId),
      utcText(s.pot.closedAt), s.pot.closedBy ?? '', nameFor(s.pot.closedBy),
      s.entries, s.collected, s.paidOut, s.expenses, s.held, s.pot.reason, s.pot.closeReason ?? '',
    ]),
  ];
  const sheets = [
    { name: 'Transactions', rows: txRows, boldRows: [0], widths: [7, 17, 17, 11, 16, 20, 18, 18, 22, 16, 40, 7, 9, 20, 18, 7] },
    { name: 'Pots', rows: potRows, boldRows: [0], widths: [6, 24, 8, 17, 20, 18, 17, 20, 18, 8, 16, 16, 16, 16, 40, 40] },
  ];
  if (about) {
    sheets.push({
      name: 'About',
      rows: [
        ['Exported (UTC)', utcText(about.at)],
        ['Exported by', about.by],
        ['Exported by ID', about.byId],
        ['Range (UTC)', about.range],
        ['Pots', about.range === 'All' ? 'All pots, all-time totals' : 'Pots with entries in the range; totals count only those entries'],
        ['Names', 'Current server names when exported; the stored name for people no longer in the server'],
      ],
      boldRows: [],
      widths: [18, 70],
    });
  }
  return sheets;
}

async function exportCommand(interaction) {
  const fromRaw = interaction.options.getString('from');
  const toRaw = interaction.options.getString('to');
  const fromDay = fromRaw ? parseDay(fromRaw) : null;
  const toDay = toRaw ? parseDay(toRaw) : null;
  if ((fromRaw && fromDay === null) || (toRaw && toDay === null)) throw new BankError('Write dates as YYYY-MM-DD, e.g. 2026-12-14.');
  if (fromDay !== null && toDay !== null && fromDay > toDay) throw new BankError('`from` is after `to`.');
  const data = await bankDb.exportData({
    from: fromDay === null ? null : new Date(fromDay),
    to: toDay === null ? null : new Date(toDay + DAY_MS),
  });
  const ids = [
    ...data.transactions.flatMap(t => [t.memberId, t.byDiscordId]),
    ...data.pots.flatMap(p => [p.pot.byDiscordId, p.pot.closedBy]),
  ];
  const names = await currentNames(interaction.guild, ids);
  const range = fromRaw || toRaw ? `${fromRaw ?? 'the start'} to ${toRaw ?? 'today'}` : 'All';
  const about = { at: new Date(), by: nameOf(interaction), byId: interaction.user.id, range };
  const file = new AttachmentBuilder(buildXlsx(exportSheets(data, names, about)), { name: `clan-bank-${new Date().toISOString().slice(0, 10)}.xlsx` });

  const summary = range === 'All'
    ? `${data.transactions.length} entries and ${data.pots.length} pots`
    : `${data.transactions.length} entries from ${range} (UTC), and the ${data.pots.length} pots with entries in that range (their totals cover that range only)`;
  console.log(`[Bank] ${who(interaction)} exported ${summary}`);
  await adminLog(interaction.client, '🏦 Bank exported', `${whoMention(interaction)} exported ${summary}.`);
  await respond(interaction, { content: `${summary}.`, files: [file] });
}

// ── Command ──────────────────────────────────────────────────────────────────

const HANDLERS = {
  donation: i => previewEntry(i, 'donation'),
  buyin: i => previewEntry(i, 'buyin'),
  payout: i => previewEntry(i, 'payout'),
  expense: i => previewEntry(i, 'expense'),
  income: i => previewEntry(i, 'income'),
  adjust: i => previewEntry(i, 'adjust'),
  void: previewVoid,
  proof: addProof,
  view,
  balance,
  recent,
  export: exportCommand,
  'pot open': previewPotOpen,
  'pot view': potView,
  'pot close': previewPotClose,
};

const CONFIRMERS = { record: confirmRecord, void: confirmVoid, potOpen: confirmPotOpen, potClose: confirmPotClose };

// Shows a refusal or an unexpected error to the person who ran the command.
async function replyWithError(interaction, err, label) {
  if (err instanceof BankError) return respond(interaction, `❌ ${err.message}`).catch(() => {});
  console.error(`[Bank] ${label} failed:`, err);
  interaction.commandError = err; // for the command log
  return respond(interaction, `Something went wrong: ${truncate(err.message, 300)}`).catch(() => {});
}

// Records a button press in the command log as "bank <path> <action>".
function logPress(interaction, path, action, outcome) {
  return commandLog.logCommand(
    { user: interaction.user, member: interaction.member, channelId: interaction.channelId, commandName: `bank ${path} ${action}` },
    outcome
  );
}

// Confirm and Cancel on a preview. Only the person who ran the command can press them.
async function handleBankButton(interaction) {
  const startedAt = Date.now();
  const [action, token] = interaction.customId.slice(BUTTON_PREFIX.length).split(':');
  const entry = pending.get(token);
  if (entry && entry.userId !== interaction.user.id) {
    return interaction.reply({ content: 'Only the person who ran the command can use these buttons.', flags: MessageFlags.Ephemeral });
  }
  if (!entry || entry.expiresAt <= Date.now()) {
    pending.delete(token);
    await interaction.update({ content: 'This preview has expired or was already used. Run the command again.', embeds: [], components: [] });
    return logPress(interaction, entry?.draft.path ?? 'preview', `${action} expired`, { startedAt });
  }
  pending.delete(token);
  const { draft } = entry;
  if (action === 'cancel') {
    await interaction.update({ content: 'Cancelled. Nothing was saved.', embeds: [], components: [] });
    return logPress(interaction, draft.path, 'cancel', { startedAt });
  }

  const senior = draft.action === 'void' || draft.kind === 'adjustment';
  if (!hasAnyRole(interaction.member, senior ? seniorRoles() : staffRoles())) {
    await interaction.update({ content: 'You no longer have the role for this. Nothing was saved.', embeds: [], components: [] });
    return logPress(interaction, draft.path, 'confirm', { startedAt, denied: true });
  }

  await interaction.update({ content: '⏳ Saving…', components: [] });
  let saved;
  try {
    saved = await CONFIRMERS[draft.action](interaction, draft);
  } catch (err) {
    const failure = err instanceof BankError ? null : err;
    if (failure) {
      console.error(`[Bank] ${who(interaction)} confirming /bank ${draft.path} failed:`, err);
      if (dbHealth.isConnectionError(failure)) dbHealth.checkNow();
    }
    const content = failure ? `Something went wrong, nothing was saved: ${truncate(err.message, 300)}` : `❌ ${err.message}`;
    await interaction.editReply({ content, embeds: [], components: [], allowedMentions: NO_PINGS }).catch(() => {});
    return logPress(interaction, draft.path, 'confirm', { startedAt, error: failure });
  }

  // Saved: answer now, then add what the follow-up steps report.
  const reply = content => interaction.editReply({ content, embeds: [], components: [], allowedMentions: NO_PINGS })
    .catch(err => console.warn(`[Bank] Could not update the reply for /bank ${draft.path}:`, err.message));
  await reply(saved.content);
  await logPress(interaction, draft.path, 'confirm', { startedAt });
  const extra = await saved.after();
  if (extra.length) await reply([saved.content, ...extra].join('\n'));
}

// Refreshes the check book summary on startup. Never throws.
async function startCheckbook(client) {
  await checkbook.refreshSummary(client);
}

module.exports = {
  // Shown in the admin commands post.
  help: {
    category: 'Clan bank',
    access: { '': 'Coordinator', adjust: 'Templar', void: 'Templar' },
    examples: {
      donation: '/bank donation player:@Zezima amount:50m reason:Donation for the bingo prize',
      buyin: '/bank buyin player:@Zezima amount:5m pot:Christmas Bingo reason:Bingo buy-in',
      payout: '/bank payout player:@Zezima amount:100m reason:1st place in Bingo pot:Christmas Bingo',
      expense: '/bank expense amount:20m reason:Prize bond for the raffle paid_to:GE',
      income: '/bank income amount:15m reason:Raffle tickets',
      adjust: '/bank adjust amount:1.2b reason:Starting balance',
      void: '/bank void id:42 reason:Wrong amount',
      proof: '/bank proof id:42 reason:Trade screenshot image:<file>',
      view: '/bank view id:42',
      balance: '/bank balance',
      recent: '/bank recent player:@Zezima kind:donation',
      export: '/bank export from:2026-12-01 to:2026-12-31',
      'pot open': '/bank pot open name:Christmas Bingo reason:Buy-ins for the Christmas bingo',
      'pot view': '/bank pot view name:Christmas Bingo',
      'pot close': '/bank pot close name:Christmas Bingo reason:Bingo finished, prizes paid',
    },
    options: {
      amount: 'e.g. 10m, 250k, 1.5b or a raw number (adjust: a leading - takes GP off)',
      reason: 'required, up to 200 characters',
      pot: 'an event pot (pick from the list)',
      competition: 'one of the last 5 finished WOM competitions (pick from the list)',
      proof: 'proof image, up to 8 MB',
      proof2: null,
      proof3: null,
      image2: null,
      image3: null,
      date: 'YYYY-MM-DD (UTC), to backdate',
    },
  },
  requiredEnv: ['DATABASE_URL'],
  requiredEnvAny: ['OWNER_ROLE_ID', 'TEMPLAR_ROLE_ID', 'COORDINATOR_ROLE_ID'],
  handleBankButton,
  startCheckbook,

  data: new SlashCommandBuilder()
    .setName('bank')
    .setDefaultMemberPermissions(0)
    .setDescription('The clan bank: record GP in and out, event pots and proof')
    .addSubcommand(sub => addProofOptions(sub
      .setName('donation').setDescription("Record a member's donation (adds to their donation total)")
      .addUserOption(playerOption(true, 'Member who donated'))
      .addStringOption(amountOption('Amount, e.g. 10m, 250k, 1.5b'))
      .addStringOption(reasonOption))
      .addStringOption(dateOption))
    .addSubcommand(sub => addProofOptions(sub
      .setName('buyin').setDescription('Record a member paying into an event pot')
      .addUserOption(playerOption(true, 'Member who paid'))
      .addStringOption(amountOption('Amount, e.g. 5m'))
      .addStringOption(potOption(true))
      .addStringOption(reasonOption))
      .addStringOption(dateOption))
    .addSubcommand(sub => addProofOptions(sub
      .setName('payout').setDescription('Record GP paid to a member, e.g. a prize or a buy-in refund')
      .addUserOption(playerOption(true, 'Member who was paid'))
      .addStringOption(amountOption('Amount paid, e.g. 100m'))
      .addStringOption(reasonOption)
      .addStringOption(potOption(false))
      .addStringOption(o => o.setName('competition').setDescription('The WOM competition it was for (last 5 finished)').setAutocomplete(true)))
      .addStringOption(dateOption))
    .addSubcommand(sub => addProofOptions(sub
      .setName('expense').setDescription('Record GP the clan spent')
      .addStringOption(amountOption('Amount spent, e.g. 20m'))
      .addStringOption(reasonOption)
      .addStringOption(potOption(false))
      .addStringOption(o => o.setName('paid_to').setDescription('Who or what it was paid to').setMaxLength(NAME_MAX)))
      .addStringOption(dateOption))
    .addSubcommand(sub => addProofOptions(sub
      .setName('income').setDescription('Record other GP coming in, e.g. a raffle')
      .addStringOption(amountOption('Amount, e.g. 15m'))
      .addStringOption(reasonOption)
      .addStringOption(potOption(false))
      .addUserOption(playerOption(false, 'Member it came from')))
      .addStringOption(dateOption))
    .addSubcommand(sub => addProofOptions(sub
      .setName('adjust').setDescription('Owner/Templar: set the starting balance or correct the count')
      .addStringOption(amountOption('Amount, e.g. 1.2b, or -5m to take GP off'))
      .addStringOption(reasonOption))
      .addStringOption(dateOption))
    .addSubcommand(sub => sub
      .setName('void').setDescription('Owner/Templar: cancel a wrong entry (a donation also comes off the total)')
      .addIntegerOption(idOption)
      .addStringOption(reasonOption))
    .addSubcommand(sub => sub
      .setName('proof').setDescription('Add proof images to an existing entry')
      .addIntegerOption(idOption)
      .addStringOption(reasonOption)
      .addAttachmentOption(o => o.setName('image').setDescription('Proof image (PNG, JPEG, WEBP or GIF, up to 8 MB)').setRequired(true))
      .addAttachmentOption(o => o.setName('image2').setDescription('Another proof image'))
      .addAttachmentOption(o => o.setName('image3').setDescription('Another proof image')))
    .addSubcommand(sub => sub
      .setName('view').setDescription('One entry with its proof images')
      .addIntegerOption(idOption))
    .addSubcommand(sub => sub
      .setName('balance').setDescription('Balance, GP held in open pots, and totals by kind'))
    .addSubcommand(sub => sub
      .setName('recent').setDescription('Entries, newest first (10 a page)')
      .addUserOption(playerOption(false, 'Only this member'))
      .addStringOption(o => o.setName('kind').setDescription('Only this kind')
        .addChoices(...Object.entries(KIND_LABELS).map(([value, name]) => ({ name, value }))))
      .addStringOption(potOption(false, 'Only this pot'))
      .addIntegerOption(o => o.setName('page').setDescription('Page number').setMinValue(1)))
    .addSubcommand(sub => sub
      .setName('export').setDescription('Download entries and pots as a spreadsheet')
      .addStringOption(o => o.setName('from').setDescription('First day, YYYY-MM-DD (UTC)').setMaxLength(10))
      .addStringOption(o => o.setName('to').setDescription('Last day, YYYY-MM-DD (UTC)').setMaxLength(10)))
    .addSubcommandGroup(group => group
      .setName('pot').setDescription('Event pots')
      .addSubcommand(sub => sub
        .setName('open').setDescription('Open a pot for an event')
        .addStringOption(o => o.setName('name').setDescription('Pot name, e.g. Christmas Bingo').setRequired(true).setMaxLength(NAME_MAX))
        .addStringOption(reasonOption))
      .addSubcommand(sub => sub
        .setName('view').setDescription("A pot's totals and who paid in")
        .addStringOption(o => o.setName('name').setDescription('The pot').setRequired(true).setAutocomplete(true)))
      .addSubcommand(sub => sub
        .setName('close').setDescription('Close a pot (stops new entries)')
        .addStringOption(o => o.setName('name').setDescription('The pot (open pots)').setRequired(true).setAutocomplete(true))
        .addStringOption(reasonOption))),

  async execute(interaction) {
    const path = commandPath(interaction);
    const senior = SENIOR_PATHS.has(path);
    if (await refuseWithoutRole(interaction, senior ? seniorRoles() : staffRoles(), {
      logPrefix: '[Bank]',
      command: `/bank ${path}`,
      missing: senior ? 'missing Owner or Templar role' : 'missing Owner, Templar or Coordinator role',
      message: senior ? 'You need the Owner or Templar role to use this.' : 'You need the Owner, Templar or Coordinator role to use this command.',
    })) return;

    try {
      // Every reply is private, and lookups can take a moment.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await HANDLERS[path](interaction);
    } catch (err) {
      await replyWithError(interaction, err, `/bank ${path}`);
    }
  },

  async autocomplete(interaction) {
    if (!hasAnyRole(interaction.member, staffRoles())) return interaction.respond([]);
    const focused = interaction.options.getFocused(true);
    const text = String(focused.value ?? '');
    if (focused.name === 'competition') {
      const comps = await bankDb.searchCompetitions(text);
      return interaction.respond(comps.map(c => ({
        name: truncate(`${c.title} (ended ${new Date(c.endsAt).toISOString().slice(0, 10)})`, 100),
        value: `comp:${c.id}`,
      })));
    }
    if (focused.name === 'pot' || focused.name === 'name') {
      const group = interaction.options.getSubcommandGroup(false);
      const sub = interaction.options.getSubcommand();
      const all = (group === 'pot' && sub === 'view') || (!group && sub === 'recent');
      const pots = await bankDb.searchPots(text, { openOnly: !all });
      return interaction.respond(pots.map(p => ({
        name: truncate(p.status === 'open' ? p.name : `${p.name} (closed)`, 100),
        value: `id:${p.id}`,
      })));
    }
    return interaction.respond([]);
  },

  // For tests.
  _internal: { pending, savePending, parseDay, occurredAtFrom, amountFor, resolvePot, exportSheets, currentNames },
};
