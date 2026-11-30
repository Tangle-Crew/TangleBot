const { ALERT_COLOR } = require('./embedColor');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const http = require('./http');
const { truncate, hasAnyRole, discordTimestamp } = require('./common');
const { readState, writeState } = require('./state');
const honeypotLog = require('./honeypotLog');

const RUNTIME_CONFIG_FILE = 'honeypot-runtime-config.json';
const TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000; // 1 week
const TRAP_MESSAGE_FETCH_LIMIT = 100;
const DELETE_SCAN_FETCH_LIMIT = 100;
// Discord's maximum for deleting a banned user's messages.
const BAN_DELETE_MESSAGE_SECONDS = 7 * 24 * 60 * 60;


const CUSTOM_ID_PREFIX = 'hp';

function loadHoneypotConfig(env = process.env) {
  const channelId = env.HONEYPOT_CHANNEL_ID?.trim() || null;
  const voiceChannelId = env.HONEYPOT_VOICE_CHANNEL_ID?.trim() || null;
  const trapChannelIds = [channelId, voiceChannelId].filter(Boolean);
  return {
    enabled: trapChannelIds.length > 0,
    channelId,
    voiceChannelId,
    trapChannelIds,
  };
}

function getRuntimeConfig() {
  const config = readState(RUNTIME_CONFIG_FILE);
  return config && typeof config === 'object' ? config : {};
}

function isTestModeEnabled() {
  return getRuntimeConfig().testMode === true;
}

function setTestModeEnabled(enabled) {
  console.log(`[Honeypot] Setting test mode to ${!!enabled}`);
  const runtimeConfig = getRuntimeConfig();
  runtimeConfig.testMode = !!enabled;
  writeState(RUNTIME_CONFIG_FILE, runtimeConfig);
  return runtimeConfig.testMode;
}

function hasHoneypotAdminAccess(member, env = process.env) {
  return hasAnyRole(member, [env.OWNER_ROLE_ID, env.TEMPLAR_ROLE_ID]);
}

async function clearHoneypotChannel(channel) {
  let totalDeleted = 0;
  // Bounded; a trap channel should be nearly empty.
  for (let i = 0; i < 20; i += 1) {
    const messages = await channel.messages.fetch({ limit: TRAP_MESSAGE_FETCH_LIMIT });
    if (messages.size === 0) break;

    const deleted = await channel.bulkDelete(messages, true);
    totalDeleted += deleted.size;

    if (deleted.size < messages.size) {
      // Messages over 14 days old can't be bulk-deleted.
      const remaining = messages.filter(msg => !deleted.has(msg.id));
      for (const msg of remaining.values()) {
        try {
          await msg.delete();
          totalDeleted += 1;
        } catch (err) {
          console.error('[Honeypot] Failed to delete individual old message:', err);
        }
      }
    }

    if (messages.size < TRAP_MESSAGE_FETCH_LIMIT) break;
  }
  return totalDeleted;
}

function buildWarningEmbed() {
  return new EmbedBuilder()
    .setColor(ALERT_COLOR)
    .setTitle('⚠️ Do Not Post In This Channel')
    .setDescription(
      'This channel is monitored. Sending **any** message here will result in an ' +
      'automatic **1 week timeout** and/or a **permanent ban**.'
    );
}

async function sendHoneypotStartupMessage(client, config) {
  if (!config.enabled) return;

  for (const channelId of config.trapChannelIds) {
    try {
      const channel = await client.channels.fetch(channelId);
      const cleared = await clearHoneypotChannel(channel);
      await channel.send({ embeds: [buildWarningEmbed()] });
      console.log(`[Honeypot] Reset trap channel ${channelId}: cleared ${cleared} message(s) and posted the warning.`);
    } catch (err) {
      console.error(`[Honeypot] Failed to reset honeypot channel ${channelId} on startup:`, err);
    }
  }
}

const MAX_GALLERY_IMAGES = 10; // Discord's per-message attachment cap.

const IMAGE_EXTENSIONS_BY_CONTENT_TYPE = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
};

function findImageAttachments(message) {
  return [...message.attachments.values()]
    .filter(attachment => attachment.contentType?.startsWith('image/'))
    .slice(0, MAX_GALLERY_IMAGES);
}

async function downloadImageAttachment(attachment, index) {
  try {
    const response = await http.get(attachment.url, { responseType: 'arraybuffer', timeout: 10000 });
    // Unique, ASCII-safe names, since several images can share a filename.
    const ext = IMAGE_EXTENSIONS_BY_CONTENT_TYPE[attachment.contentType] || 'png';
    const name = `honeypot-image-${index}.${ext}`;
    return new AttachmentBuilder(Buffer.from(response.data), { name });
  } catch (err) {
    console.error('[Honeypot] Failed to download trap message image attachment:', err);
    return null;
  }
}

async function downloadImageAttachments(attachments) {
  console.log(`[Honeypot] Downloading ${attachments.length} trap message image attachment(s)`);
  const files = await Promise.all(attachments.map((attachment, index) => downloadImageAttachment(attachment, index)));
  return files.filter(Boolean);
}

function buildAdminLogEmbeds({ message, testMode }) {
  const isVoiceChannel = message.channel?.type === ChannelType.GuildVoice;

  const embed = new EmbedBuilder()
    .setColor(ALERT_COLOR)
    .setTitle('🍯 Honeypot Triggered')
    .addFields(
      { name: 'User', value: `${message.author} (${message.author.tag})`, inline: true },
      { name: 'User ID', value: message.author.id, inline: true },
      { name: 'Trap Channel', value: isVoiceChannel ? `🔊 Voice channel chat (${message.channel})` : `${message.channel}`, inline: true },
      { name: 'Message Content', value: truncate(message.content, 1024) || '*(no text content)*' },
    )
    .setTimestamp(message.createdAt);

  embed.addFields({
    name: 'Button Guide',
    value: [
      '🔨 **Ban & Delete Messages** — bans the account and deletes their messages from the last 7 days across the server.',
      '✅ **False Positive (Un-Timeout)** — dismisses this alert and lifts the timeout applied to this user.',
    ].join('\n'),
  });

  if (testMode) {
    embed.addFields({
      name: '🧪 Testing Mode',
      value: 'Testing mode is enabled — the user was **not** timed out, banned, or had messages deleted.',
    });
  }

  // Images go as plain attachments (see handleHoneypotMessage), not in the embed.
  return [embed];
}

const ACTION_LABELS = {
  bandelete: 'Ban & Delete Messages',
  falsepositive: 'False Positive (Un-Timeout)',
};

function buildAdminLogComponents({ userId, testMode }) {
  const mode = testMode ? 't' : 'l';

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${CUSTOM_ID_PREFIX}:bandelete:${userId}:${mode}`)
      .setLabel('Ban & Delete Messages')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`${CUSTOM_ID_PREFIX}:falsepositive:${userId}:${mode}`)
      .setLabel('False Positive (Un-Timeout)')
      .setStyle(ButtonStyle.Secondary),
  );

  return [row];
}

async function handleHoneypotMessage(message, config, client) {
  if (!config.enabled) return;
  if (message.author.bot) return;
  if (!config.trapChannelIds.includes(message.channelId)) return;

  const testMode = isTestModeEnabled();
  console.log(`[Honeypot] Triggered by ${message.author.tag} (${message.author.id}) in ${message.channelId}${testMode ? ' (test mode)' : ''}.`);

  // How the timeout went, for the incident log.
  let outcome = testMode ? 'test' : 'skipped';
  let timeoutError = null;
  if (!testMode) {
    try {
      if (message.member) {
        await message.member.timeout(TIMEOUT_MS, 'Posted in honeypot channel');
        outcome = 'done';
        console.log(`[Honeypot] Timed out ${message.author.tag} for 1 week.`);
      } else {
        console.warn(`[Honeypot] ${message.author.tag} isn't a known server member, so they weren't timed out.`);
      }
    } catch (err) {
      outcome = 'failed';
      timeoutError = err.message;
      console.error('[Honeypot] Failed to timeout user:', err);
    }
  }

  // Download first; the CDN links may stop working once the message is deleted.
  const imageAttachments = findImageAttachments(message);
  const imageFiles = imageAttachments.length ? await downloadImageAttachments(imageAttachments) : [];

  let messageDeleted = false;
  try {
    await message.delete();
    messageDeleted = true;
  } catch (err) {
    console.error('[Honeypot] Failed to delete trap message:', err);
  }

  await honeypotLog.recordIncident({
    discordId: message.author.id,
    discordName: message.member?.displayName ?? message.author.username,
    action: 'timeout',
    outcome,
    testMode,
    channelId: message.channelId,
    details: { attachments: imageAttachments.length, messageDeleted, error: timeoutError },
  });

  const adminLogChannelId = process.env.ADMIN_LOG_CHANNEL_ID;
  if (!adminLogChannelId) return;

  try {
    const adminChannel = await client.channels.fetch(adminLogChannelId);
    await adminChannel.send({
      embeds: buildAdminLogEmbeds({ message, testMode }),
      components: buildAdminLogComponents({ userId: message.author.id, testMode }),
      files: imageFiles,
    });
  } catch (err) {
    console.error('[Honeypot] Failed to send admin log message:', err);
  }
}

const REQUIRED_DELETE_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.ManageMessages,
];

// Missing Access / Missing Permissions: expected for channels the bot can't use.
const ACCESS_DENIED_CODES = new Set([50001, 50013]);

function canScanChannel(channel, botMember) {
  if (!botMember) return true; // can't check; let the API decide
  const perms = channel.permissionsFor(botMember);
  const allowed = !!perms && perms.has(REQUIRED_DELETE_PERMISSIONS);
  if (!allowed) {
    console.log(`[Honeypot] Skipping #${channel.name ?? channel.id} (${channel.id}) for message deletion - missing permissions.`);
  }
  return allowed;
}

async function deleteAllUserMessages(guild, userId) {
  const botMember = guild.members.me;
  const textChannels = guild.channels.cache.filter(channel => [
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
    ChannelType.PublicThread,
    ChannelType.PrivateThread,
    ChannelType.AnnouncementThread,
    ChannelType.GuildVoice,
    ChannelType.GuildStageVoice,
  ].includes(channel.type) && canScanChannel(channel, botMember));

  let deletedCount = 0;

  for (const channel of textChannels.values()) {
    try {
      const messages = await channel.messages.fetch({ limit: DELETE_SCAN_FETCH_LIMIT });
      const userMessages = messages.filter(msg => msg.author.id === userId);
      if (userMessages.size === 0) continue;

      const deleted = await channel.bulkDelete(userMessages, true);
      deletedCount += deleted.size;
    } catch (err) {
      if (ACCESS_DENIED_CODES.has(err?.code)) {
        console.log(`[Honeypot] Skipping #${channel.name ?? channel.id} (${channel.id}) for message deletion - access denied (${err.code}).`);
        continue;
      }
      console.error(`[Honeypot] Failed to scan/delete messages in channel ${channel.id}:`, err);
    }
  }

  return deletedCount;
}

function parseCustomId(customId) {
  const [prefix, action, userId, mode] = customId.split(':');
  if (prefix !== CUSTOM_ID_PREFIX) return null;
  return { action, userId, testMode: mode === 't' };
}

async function handleHoneypotButtonInteraction(interaction) {
  const parsed = parseCustomId(interaction.customId);
  if (!parsed) return;

  if (!hasHoneypotAdminAccess(interaction.member)) {
    console.log(`[Honeypot] ${interaction.user.tag} was denied the ${parsed.action} button (missing Owner/Templar role)`);
    await interaction.reply({
      content: 'You do not have permission to use this action.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const { action, userId, testMode } = parsed;
  await interaction.deferUpdate();

  let resultText;
  // What happened, for the incident log.
  let outcome = testMode ? 'test' : 'done';
  const details = {};

  if (action === 'bandelete') {
    if (testMode) {
      resultText = `🧪 Testing mode: would have banned <@${userId}> and deleted their recent messages.`;
    } else {
      const outcomes = [];
      try {
        // Discord deletes their messages from every channel and thread as part of the ban.
        await interaction.guild.members.ban(userId, {
          reason: 'Honeypot: banned via admin action',
          deleteMessageSeconds: BAN_DELETE_MESSAGE_SECONDS,
        });
        outcomes.push(`Banned <@${userId}> and deleted their messages from the last 7 days.`);
      } catch (err) {
        console.error('[Honeypot] Failed to ban user:', err);
        outcome = 'failed';
        details.error = err.message;
        outcomes.push(`Failed to ban <@${userId}>: ${err.message.replace(/\.?$/, '.')}`);
        // The ban didn't delete anything, so clean up what we can by scanning channels.
        try {
          const count = await deleteAllUserMessages(interaction.guild, userId);
          details.fallbackDeleted = count;
          outcomes.push(`Deleted ${count} recent message(s) by scanning channels instead.`);
        } catch (scanErr) {
          console.error('[Honeypot] Failed to delete user messages:', scanErr);
          outcomes.push(`Failed to delete messages: ${scanErr.message}`);
        }
      }
      resultText = outcomes.join(' ');
    }
  } else if (action === 'falsepositive') {
    if (testMode) {
      resultText = `🧪 Testing mode: no timeout was applied to <@${userId}>.`;
    } else {
      try {
        const member = await interaction.guild.members.fetch(userId);
        await member.timeout(null, 'Honeypot: marked as false positive via admin action');
        resultText = `Removed the timeout for <@${userId}>.`;
      } catch (err) {
        console.error('[Honeypot] Failed to remove timeout:', err);
        outcome = 'failed';
        details.error = err.message;
        resultText = `Failed to remove the timeout for <@${userId}>: ${err.message}`;
      }
    }
  } else {
    return;
  }

  console.log(`[Honeypot] ${interaction.user.tag} clicked ${ACTION_LABELS[action]} for ${userId}: ${resultText}`);

  await honeypotLog.recordIncident({
    discordId: userId,
    discordName: interaction.guild?.members?.cache?.get(userId)?.displayName ?? null,
    action: action === 'bandelete' ? 'ban' : 'false_positive',
    outcome,
    testMode,
    channelId: interaction.channelId ?? null,
    byDiscordId: interaction.user.id,
    byDiscordName: interaction.member?.displayName ?? interaction.user.username,
    details,
  });

  const resolvedAt = Date.now();
  const actionField = {
    name: 'Action Taken',
    value: [
      `**${ACTION_LABELS[action]}**`,
      `By: ${interaction.user} (${interaction.user.tag})`,
      `When: ${discordTimestamp(resolvedAt, 'F')} (${discordTimestamp(resolvedAt, 'R')})`,
      resultText,
    ].join('\n'),
  };

  const [originalEmbed, ...restEmbeds] = interaction.message.embeds;
  const updatedEmbed = originalEmbed
    ? EmbedBuilder.from(originalEmbed).setColor(ALERT_COLOR).addFields(actionField)
    : new EmbedBuilder().setColor(ALERT_COLOR).addFields(actionField);

  await interaction.editReply({
    embeds: [updatedEmbed, ...restEmbeds.map(embed => EmbedBuilder.from(embed))],
    components: [],
  });

  await interaction.followUp({ content: resultText, flags: MessageFlags.Ephemeral });
}

module.exports = {
  handleHoneypotButtonInteraction,
  handleHoneypotMessage,
  hasHoneypotAdminAccess,
  isTestModeEnabled,
  loadHoneypotConfig,
  sendHoneypotStartupMessage,
  setTestModeEnabled,
};
