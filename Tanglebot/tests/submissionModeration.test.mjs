import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { Collection, Embed, MessagePayload, Options } from 'discord.js';

const source = readFileSync(new URL('../src/utils/submissionModeration.js', import.meta.url), 'utf8');
const embedColors = createRequire(import.meta.url)('../src/utils/embedColor');
const submissionId = '00000000-0000-4000-8000-000000000001';
const cycle = '00000000-0000-4000-8000-000000000002';
const proofUrl = 'https://cdn.discordapp.com/attachments/1234/5678/proof.png';

async function runModeration({ action, attachment, image, rpcError, completionApplied = true }) {
  const module = { exports: {} };
  const status = action === 'approve' ? 'approved' : 'rejected';
  const replies = [];
  const logs = [];
  const requests = [];
  runInNewContext(source, {
    module,
    console: { log: (...args) => logs.push(args), warn: (...args) => logs.push(args) },
    require(name) {
      if (name === 'discord.js') return { MessageFlags: { Ephemeral: 64 } };
      if (name === './embedColor') return embedColors;
      assert.equal(name, './http');
      return { post: async (url, body) => {
        requests.push({ url, body });
        if (rpcError) throw rpcError;
        if (action === 'complete') {
          return { data: [{ applied: completionApplied, team_name: 'Team Red', tile_title: 'Boss task', points_awarded: 8 }] };
        }
        return { data: [{ status, applied: true }] };
      } };
    },
  });
  const updates = [];
  const attachments = new Collection([['other', { name: 'other.png', url: 'https://example.test/other.png' }]]);
  if (attachment) attachments.set('proof', attachment);
  const review = {
    id: 'review-post',
    author: { id: 'bot' },
    client: { options: Options.createDefault() },
    embeds: [new Embed({ title: 'Pending Submission', image })],
    attachments,
    components: [{ components: [
      { toJSON: () => ({ custom_id: `submission:approve:${submissionId}:${cycle}` }) },
      { toJSON: () => ({ url: 'https://events.tanglecrew.group' }) },
    ] }],
    edit: async values => updates.push(JSON.parse(JSON.stringify(MessagePayload.create(review, values).resolveBody().body))),
  };
  await module.exports.handleSubmissionModeration({
    customId: action === 'complete' ? `submission:complete:${submissionId}` : `submission:${action}:${submissionId}:${cycle}`,
    client: {
      application: { id: 'bot' }, user: { id: 'bot' },
      submissionConfig: { enabled: true, supabaseUrl: 'https://supabase.example' },
    },
    applicationId: 'bot',
    guildId: 'server',
    channelId: 'review',
    message: review,
    user: { id: 'manager', username: 'Moderator' },
    fields: { getTextInputValue: () => 'Screenshot is missing the item.' },
    inGuild: () => true,
    isButton: () => action === 'approve' || action === 'complete',
    isModalSubmit: () => action === 'deny',
    deferReply: async () => {},
    editReply: async text => replies.push(text),
  });
  return { updates, replies, logs, requests };
}

async function moderate(options) {
  const { updates, logs } = await runModeration(options);
  assert.equal(updates.length, 1);
  assert.equal(logs[0][0], '[Submission] Review result');
  assert.equal(logs[0][1].submissionId, submissionId);
  assert.equal(logs[0][1].status, options.action === 'approve' ? 'approved' : 'rejected');
  return updates[0];
}

test('approval embeds the proof attachment when the pending embed has no image', async () => {
  const edit = await moderate({ action: 'approve', attachment: { name: 'proof.png', url: `${proofUrl}?ex=expired&hm=signature` } });
  assert.equal(edit.embeds[0].title, 'Submission Approved');
  assert.equal(edit.embeds[0].color, 0x2e7d32);
  assert.deepEqual({ ...edit.embeds[0].image }, { url: proofUrl });
  assert.equal(edit.components[0].components[0].disabled, true);
  assert.equal(edit.components[0].components[1].disabled, undefined);
  assert.equal(edit.attachments, undefined);
});

test('the Complete button updates the message with the completed tile, team and points', async () => {
  for (const completionApplied of [true, false]) {
    const { updates, replies, requests } = await runModeration({ action: 'complete', completionApplied });
    assert.equal(requests[0].url, 'https://supabase.example/rest/v1/rpc/complete_discord_drop_tile_with_details');
    assert.deepEqual({ ...requests[0].body }, {
      _completion_id: submissionId, _discord_id: 'manager', _guild_id: 'server',
      _channel_id: 'review', _message_id: 'review-post',
    });
    assert.match(replies[0], completionApplied ? /Tile completed/ : /already completed/);
    assert.deepEqual(updates[0].embeds, [{
      title: 'Tile Completed', color: 0x2e7d32,
      fields: [
        { name: 'Tile', value: 'Boss task', inline: true },
        { name: 'Team', value: 'Team Red', inline: true },
        { name: 'Points Awarded', value: '8', inline: true },
      ],
    }]);
    assert.equal(updates[0].components[0].components[0].label, 'Completed');
    assert.equal(updates[0].components[0].components[0].disabled, true);
  }
});

test('a blocked completion keeps the button available for a later authorized attempt', async () => {
  const rpcError = { name: 'Error', response: { status: 403, data: { code: '42501' } } };
  const { updates, replies } = await runModeration({ action: 'complete', rpcError });
  assert.deepEqual(updates, []);
  assert.match(replies[0], /linked to an event manager/);
});

test('denial keeps the existing proof image even when Discord does not list the embedded attachment', async () => {
  const edit = await moderate({ action: 'deny', image: { url: `${proofUrl}?ex=expired`, proxy_url: 'proxy', width: 400 } });
  assert.equal(edit.embeds[0].title, 'Submission Rejected');
  assert.equal(edit.embeds[0].color, 0xed4245);
  assert.deepEqual({ ...edit.embeds[0].image }, { url: proofUrl });
  assert.equal(edit.embeds[0].fields.find(field => field.name === 'Reason').value, 'Screenshot is missing the item.');
});

test('review messages without a shared proof do not embed a different attachment', async () => {
  const edit = await moderate({ action: 'approve' });
  assert.equal(edit.embeds[0].image, undefined);
});

test('a blocked approval leaves the review card pending and logs the moderation error code', async () => {
  for (const [code, message, expected] of [
    ['42501', 'You cannot approve or reject your own submissions while Approve Own Images is enabled.', /own proof/],
    ['P0001', 'Daily Challenge event must be active.', /must be active/],
    ['PGRST202', 'Function not in schema cache', /check the deployment/],
  ]) {
    const rpcError = { name: 'Error', response: { status: 400, data: { code, message } } };
    const { updates, replies, logs } = await runModeration({ action: 'approve', rpcError });
    assert.deepEqual(updates, []);
    assert.match(replies[0], expected);
    assert.equal(logs[0][0], '[Submission] Review failed');
    assert.equal(logs[0][1].reviewMessageId, 'review-post');
    assert.equal(logs[0][1].code, code);
  }
});
