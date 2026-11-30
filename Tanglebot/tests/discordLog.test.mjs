import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Client, Events, RESTEvents } = require('discord.js');
const { registerDiscordLog } = require('../src/utils/discordLog.js');

// A real client that never logs in, so nothing is sent to Discord.
function setup(t) {
  const lines = [];
  for (const method of ['log', 'warn', 'error']) {
    t.mock.method(console, method, (...args) => lines.push([method, args.map(String).join(' ')]));
  }
  const client = new Client({ intents: [] });
  t.after(() => client.destroy());
  registerDiscordLog(client);
  return { client, lines };
}

test('connection events are logged', (t) => {
  const { client, lines } = setup(t);
  client.emit(Events.Warn, 'careful');
  client.emit(Events.ShardError, new Error('socket broke'), 0);
  client.emit(Events.ShardDisconnect, { code: 4004 }, 0);
  client.emit(Events.ShardReconnecting, 0);
  client.emit(Events.ShardResume, 0, 12);
  client.emit(Events.ShardReady, 0);

  assert.deepEqual(lines, [
    ['warn', '[Discord] Warning: careful'],
    ['error', '[Discord] Shard 0 connection error: Error: socket broke'],
    ['error', '[Discord] Shard 0 disconnected and will not reconnect (code 4004).'],
    ['warn', '[Discord] Shard 0 reconnecting.'],
    ['log', '[Discord] Shard 0 resumed, 12 events replayed.'],
    ['log', '[Discord] Shard 0 ready.'],
  ]);
});

test('a client error is logged and does not throw', (t) => {
  const { client, lines } = setup(t);
  // Without a listener, emitting "error" throws.
  assert.doesNotThrow(() => client.emit(Events.Error, new Error('handler failed')));
  assert.deepEqual(lines, [['error', '[Discord] Client error: Error: handler failed']]);
});

test('a rate limit is logged with its route, not its URL', (t) => {
  const { client, lines } = setup(t);
  const info = {
    method: 'PATCH',
    route: '/webhooks/:id/:token/messages/:id',
    url: 'https://discord.com/api/v10/webhooks/1/SECRET/messages/2',
    retryAfter: 500,
    global: false,
  };
  client.rest.emit(RESTEvents.RateLimited, info);
  client.rest.emit(RESTEvents.RateLimited, { ...info, global: true });

  assert.deepEqual(lines, [
    ['warn', '[Discord] Rate limited: PATCH /webhooks/:id/:token/messages/:id, retry in 500ms.'],
    ['warn', '[Discord] Rate limited: PATCH /webhooks/:id/:token/messages/:id, retry in 500ms (global).'],
  ]);
});
