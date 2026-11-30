import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { Collection, Embed, MessagePayload, Options } from 'discord.js';

const source = readFileSync(new URL('../src/utils/submissionModeration.js', import.meta.url), 'utf8');
const submissionId = '00000000-0000-4000-8000-000000000001';
const cycle = '00000000-0000-4000-8000-000000000002';
const proofUrl = 'https://cdn.discordapp.com/attachments/1234/5678/proof.png';

async function moderate({ action, attachment, image }) {
  const module = { exports: {} };
  const status = action === 'approve' ? 'approved' : 'rejected';
  runInNewContext(source, {
    module,
    require(name) {
      if (name === 'discord.js') return { MessageFlags: { Ephemeral: 64 } };
      assert.equal(name, './http');
      return { post: async () => ({ data: [{ status, applied: true }] }) };
    },
  });
  const updates = [];
  const attachments = new Collection([['other', { name: 'other.png', url: 'https://example.test/other.png' }]]);
  if (attachment) attachments.set('proof', attachment);
  const review = {
    author: { id: 'bot' },
    client: { options: Options.createDefault() },
    embeds: [new Embed({ title: 'Pending Submission', image })],
    attachments,
    components: [{ components: [
      { toJSON: () => ({ custom_id: `submission:approve:${submissionId}:${cycle}` }) },
      { toJSON: () => ({ url: 'https://events.tanglecrew.group' }) },
    ] }],
    edit: async values => updates.push(MessagePayload.create(review, values).resolveBody().body),
  };
  await module.exports.handleSubmissionModeration({
    customId: `submission:${action}:${submissionId}:${cycle}`,
    client: { application: { id: 'bot' }, user: { id: 'bot' }, submissionConfig: { enabled: true } },
    applicationId: 'bot',
    message: review,
    user: { username: 'Moderator' },
    fields: { getTextInputValue: () => 'Screenshot is missing the item.' },
    inGuild: () => true,
    isButton: () => action === 'approve',
    isModalSubmit: () => action === 'deny',
    deferReply: async () => {},
    editReply: async () => {},
  });
  assert.equal(updates.length, 1);
  return updates[0];
}

test('approval embeds the proof attachment when the pending embed has no image', async () => {
  const edit = await moderate({ action: 'approve', attachment: { name: 'proof.png', url: `${proofUrl}?ex=expired&hm=signature` } });
  assert.equal(edit.embeds[0].title, 'Submission Approved');
  assert.deepEqual({ ...edit.embeds[0].image }, { url: proofUrl });
  assert.equal(edit.components[0].components[0].disabled, true);
  assert.equal(edit.components[0].components[1].disabled, undefined);
  assert.equal(edit.attachments, undefined);
});

test('denial keeps the existing proof image even when Discord does not list the embedded attachment', async () => {
  const edit = await moderate({ action: 'deny', image: { url: `${proofUrl}?ex=expired`, proxy_url: 'proxy', width: 400 } });
  assert.equal(edit.embeds[0].title, 'Submission Rejected');
  assert.deepEqual({ ...edit.embeds[0].image }, { url: proofUrl });
  assert.equal(edit.embeds[0].fields.find(field => field.name === 'Reason').value, 'Screenshot is missing the item.');
});

test('review messages without a shared proof do not embed a different attachment', async () => {
  const edit = await moderate({ action: 'approve' });
  assert.equal(edit.embeds[0].image, undefined);
});
