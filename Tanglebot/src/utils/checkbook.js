const { EmbedBuilder, AttachmentBuilder } = require('discord.js');
const bankDb = require('./bankDb');
const { readState, writeState } = require('./state');
const { withFileLock, truncate } = require('./common');
const { notifyAdminLog } = require('./adminLog');
const { DEFAULT_EMBED_COLOR } = require('./embedColor');
const { MAX_PROOF_BYTES } = require('./bankProof');
const { databaseConfigured } = require('./commandAvailability');
const { entryEmbed, entryLine, balanceText, when } = require('./bankFormat');

// The check book channel (CHECKBOOK_CHANNEL_ID): a post for each bank entry, and one summary message
// edited in place. Every function here logs its failures and never throws.

const STATE_FILE = 'checkbook.json';
const SUMMARY_LOCK_KEY = 'checkbook-summary';
// Most bytes and files sent in one message; the rest go in replies.
const UPLOAD_LIMIT_BYTES = MAX_PROOF_BYTES;
const FILES_PER_MESSAGE = 10;
const RECENT_COUNT = 10;
const NO_PINGS = { parse: [] };
const DISCORD_UNKNOWN_MESSAGE = 10008;

const configured = () => Boolean(process.env.CHECKBOOK_CHANNEL_ID?.trim()) && databaseConfigured();

async function channelOf(client) {
  return client.channels.fetch(process.env.CHECKBOOK_CHANNEL_ID.trim());
}

// Proofs ({ filename, data, sizeBytes }) as attachment batches that each fit in one message.
function packFiles(proofs) {
  const batches = [];
  let batch = [];
  let bytes = 0;
  for (const p of proofs) {
    if (batch.length && (bytes + p.sizeBytes > UPLOAD_LIMIT_BYTES || batch.length >= FILES_PER_MESSAGE)) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(new AttachmentBuilder(Buffer.from(p.data), { name: p.filename }));
    bytes += p.sizeBytes;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

// Runs fn; a failure is logged and noted in the admin log. Returns fn's result, or null.
async function safely(client, label, fn) {
  try {
    return await fn();
  } catch (err) {
    console.error(`[Checkbook] ${label}:`, err);
    await notifyAdminLog(client, '⚠️ Check book not updated', `${label}: ${truncate(err.message, 1500)}`);
    return null;
  }
}

// Sends file batches as replies to messageId (or plain messages without one).
async function sendFileReplies(channel, batches, messageId, content) {
  for (const files of batches) {
    await channel.send({
      ...(content ? { content } : {}),
      files,
      allowedMentions: NO_PINGS,
      ...(messageId ? { reply: { messageReference: messageId, failIfNotExists: false } } : {}),
    });
  }
}

// Posts entry id with its proof images, and saves the post's message ID on the entry. proofs are the
// images just saved ({ filename, data, sizeBytes }); without them they are read from the database.
async function postEntry(client, id, proofs = null) {
  if (!configured()) return null;
  return safely(client, `Could not post entry #${id}`, async () => {
    const tx = await bankDb.getTransaction(id, { withProofs: !proofs });
    if (!tx) return null;
    const channel = await channelOf(client);
    const [first = [], ...rest] = packFiles(proofs ?? tx.proofs ?? []);
    const message = await channel.send({ embeds: [entryEmbed(tx)], files: first, allowedMentions: NO_PINGS });
    await bankDb.setCheckbookMessageId(id, message.id);
    await sendFileReplies(channel, rest, message.id, null);
    return message;
  });
}

// Re-renders an entry's post (e.g. struck through once voided). Does nothing if it was never posted.
async function updateEntryPost(client, id) {
  if (!configured()) return;
  await safely(client, `Could not mark entry #${id} as voided`, async () => {
    const tx = await bankDb.getTransaction(id);
    if (!tx?.checkbookMessageId) return;
    const channel = await channelOf(client);
    const message = await channel.messages.fetch(tx.checkbookMessageId).catch(err => {
      if (err.code === DISCORD_UNKNOWN_MESSAGE) return null;
      throw err;
    });
    if (message) await message.edit({ embeds: [entryEmbed(tx)], allowedMentions: NO_PINGS });
  });
}

// Posts proofs just added to an entry, as replies to its post.
async function postProofs(client, id, proofIds) {
  if (!configured() || !proofIds.length) return;
  await safely(client, `Could not post the new proof for entry #${id}`, async () => {
    const tx = await bankDb.getTransaction(id);
    if (!tx) return;
    const proofs = await bankDb.getProofs(id, { ids: proofIds });
    if (!proofs.length) return;
    const channel = await channelOf(client);
    const content = `📎 Proof added to #${id}: ${truncate(proofs[0].reason, 300)}`;
    await sendFileReplies(channel, packFiles(proofs), tx.checkbookMessageId, content);
  });
}

function buildSummaryEmbed(summary, pots, recent) {
  const lines = [
    `**Balance:** ${balanceText(summary.balance)}`,
    `**Held in open pots:** ${balanceText(summary.held)}`,
    `**Free balance:** ${balanceText(summary.free)}`,
    '',
    '**Open pots**',
    ...(pots.length ? pots.map(p => `• ${p.name}: ${balanceText(p.held)}`) : ['None']),
    '',
    `**Last ${RECENT_COUNT} entries**`,
    ...(recent.length ? recent.map(tx => entryLine(tx, { reasonMax: 60 })) : ['None yet']),
    '',
    `Updated ${when(new Date())}`,
  ];
  return new EmbedBuilder()
    .setTitle('🏦 Clan bank')
    .setDescription(truncate(lines.join('\n'), 4096))
    .setColor(DEFAULT_EMBED_COLOR);
}

// Edits the summary message, or posts a new one if it is missing or the channel changed.
async function refreshSummary(client) {
  if (!configured()) return;
  await withFileLock(SUMMARY_LOCK_KEY, () => safely(client, 'Could not update the summary message', async () => {
    const [summary, pots, recent] = await Promise.all([
      bankDb.balanceSummary(),
      bankDb.openPotsWithHeld(),
      bankDb.recentTransactions(RECENT_COUNT),
    ]);
    const payload = { embeds: [buildSummaryEmbed(summary, pots, recent)], allowedMentions: NO_PINGS };
    const channel = await channelOf(client);
    const saved = readState(STATE_FILE);
    if (saved.summaryMessageId && saved.channelId === channel.id) {
      const message = await channel.messages.fetch(saved.summaryMessageId).catch(err => {
        if (err.code === DISCORD_UNKNOWN_MESSAGE) return null;
        throw err;
      });
      if (message) {
        await message.edit(payload);
        return;
      }
    }
    const message = await channel.send(payload);
    writeState(STATE_FILE, { channelId: channel.id, summaryMessageId: message.id });
    console.log(`[Checkbook] Posted a new summary message ${message.id}`);
  }));
}

// After an entry is recorded: its post (with the proofs just saved), then the summary.
async function afterRecord(client, id, proofs = []) {
  await postEntry(client, id, proofs);
  await refreshSummary(client);
}

// After a void: the void's post, the original struck through, then the summary.
async function afterVoid(client, voidId, originalId) {
  await postEntry(client, voidId);
  await updateEntryPost(client, originalId);
  await refreshSummary(client);
}

module.exports = {
  STATE_FILE,
  configured,
  packFiles,
  postEntry,
  postProofs,
  refreshSummary,
  afterRecord,
  afterVoid,
};
