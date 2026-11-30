// Logs discord.js connection problems and rate limits, which are otherwise not printed.
const { Events, RESTEvents } = require('discord.js');

function registerDiscordLog(client) {
  client.on(Events.Warn, (message) => console.warn('[Discord] Warning:', message));
  // With a listener, a client error is logged instead of stopping the bot.
  client.on(Events.Error, (err) => console.error('[Discord] Client error:', err));
  client.on(Events.ShardError, (err, shardId) => console.error(`[Discord] Shard ${shardId} connection error:`, err));
  client.on(Events.ShardDisconnect, (event, shardId) => console.error(`[Discord] Shard ${shardId} disconnected and will not reconnect (code ${event.code}).`));
  client.on(Events.ShardReconnecting, (shardId) => console.warn(`[Discord] Shard ${shardId} reconnecting.`));
  client.on(Events.ShardResume, (shardId, replayed) => console.log(`[Discord] Shard ${shardId} resumed, ${replayed} events replayed.`));
  client.on(Events.ShardReady, (shardId) => console.log(`[Discord] Shard ${shardId} ready.`));
  // The route has placeholders for IDs and tokens, unlike the URL.
  client.rest.on(RESTEvents.RateLimited, (info) => console.warn(
    `[Discord] Rate limited: ${info.method} ${info.route}, retry in ${info.retryAfter}ms${info.global ? ' (global)' : ''}.`,
  ));
}

module.exports = { registerDiscordLog };
