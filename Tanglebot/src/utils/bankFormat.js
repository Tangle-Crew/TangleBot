const { EmbedBuilder } = require('discord.js');
const { ALERT_COLOR, SUCCESS_COLOR } = require('./embedColor');
const { formatNumber, discordTimestamp, truncate } = require('./common');

// How bank entries, amounts and times are shown in replies, previews and the check book.

const VOID_COLOR = 0x95a5a6;
const BACKDATED_AFTER_MS = 60 * 60 * 1000;

const KIND_LABELS = {
  donation: '💰 Donation',
  buy_in: '🎟️ Buy-in',
  income: '📥 Income',
  payout: '🏆 Payout',
  expense: '🧾 Expense',
  adjustment: '⚖️ Adjustment',
  void: '❌ Void',
};

const kindLabel = kind => KIND_LABELS[kind] ?? kind;

// 10000000 -> "+10,000,000 GP", -5 -> "-5 GP".
function signedGp(amount) {
  const n = Number(amount);
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}${formatNumber(Math.abs(n))} GP`;
}

// A balance, with a red marker when it is below 0.
function balanceText(amount) {
  const n = Number(amount);
  return `${n < 0 ? '🔴 -' : ''}${formatNumber(Math.abs(n))} GP`;
}

// A Discord timestamp with how long ago it was, in each viewer's time zone.
function when(date) {
  return `${discordTimestamp(date, 'f')} (${discordTimestamp(date, 'R')})`;
}

// One line for a list of entries. Voided entries are struck through.
function entryLine(tx, { reasonMax = 80 } = {}) {
  const parts = [`\`#${tx.id}\``, discordTimestamp(tx.occurredAt, 'R'), `**${signedGp(tx.amountGp)}**`, kindLabel(tx.kind)];
  if (tx.kind === 'void') parts.push(`of #${tx.voidsId}`);
  if (tx.memberId) parts.push(`<@${tx.memberId}>`);
  if (tx.potName) parts.push(`🏷️ ${tx.potName}`);
  if (tx.paidTo) parts.push(`to ${tx.paidTo}`);
  const line = `${parts.join(' · ')} — ${truncate(tx.reason, reasonMax)}`;
  return tx.voidedById ? `~~${line}~~ (voided by #${tx.voidedById})` : line;
}

// The embed for one entry, as posted in the check book and shown by /bank view.
function entryEmbed(tx) {
  const voided = Boolean(tx.voidedById);
  const amount = `**${signedGp(tx.amountGp)}**`;
  const embed = new EmbedBuilder()
    .setTitle(`#${tx.id} · ${kindLabel(tx.kind)}${voided ? ' (voided)' : ''}`)
    .setDescription(voided ? `~~${amount}~~\n❌ Voided by #${tx.voidedById}` : amount)
    .setColor(voided || tx.kind === 'void' ? VOID_COLOR : tx.amountGp > 0 ? SUCCESS_COLOR : ALERT_COLOR);

  const fields = [];
  if (tx.kind === 'void') fields.push({ name: 'Cancels', value: `#${tx.voidsId}`, inline: true });
  if (tx.memberId) fields.push({ name: 'Member', value: `<@${tx.memberId}>`, inline: true });
  if (tx.potName) fields.push({ name: 'Pot', value: tx.potName, inline: true });
  if (tx.womCompetitionId) {
    fields.push({ name: 'Competition', value: tx.competitionTitle ?? `WOM #${tx.womCompetitionId}`, inline: true });
  }
  if (tx.paidTo) fields.push({ name: 'Paid to', value: tx.paidTo, inline: true });
  fields.push({ name: 'Reason', value: tx.reason });
  fields.push({ name: 'Recorded by', value: `<@${tx.byDiscordId}>`, inline: true });
  fields.push({ name: 'When', value: when(tx.occurredAt), inline: true });
  if (Math.abs(new Date(tx.recordedAt) - new Date(tx.occurredAt)) > BACKDATED_AFTER_MS) {
    fields.push({ name: 'Recorded', value: when(tx.recordedAt), inline: true });
  }
  if (tx.balanceAfter !== undefined) fields.push({ name: 'Balance after', value: balanceText(tx.balanceAfter), inline: true });
  if (tx.proofCount) fields.push({ name: 'Proof', value: `${tx.proofCount} image${tx.proofCount === 1 ? '' : 's'}`, inline: true });
  return embed.addFields(fields);
}

module.exports = { KIND_LABELS, kindLabel, signedGp, balanceText, when, entryLine, entryEmbed };
