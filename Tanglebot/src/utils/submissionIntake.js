const http = require('./http');
const { readState, writeState } = require('./state');

const LAST_SUBMISSION_FILE = 'last-submission.json';
const SUBMISSION_RUNTIME_CONFIG_FILE = 'submission-runtime-config.json';
const CHANNEL_EVENT_CACHE_TTL_MS = 60 * 1000;

const REQUIRED_ENV_KEYS = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_DISCORD_KC_INTAKE_URL',
  'DISCORD_KC_INTAKE_SECRET',
];

const channelEventCache = new Map();

const SUBMISSION_FORMAT_MESSAGE = [
  '**Drop proof format**',
  '```',
  '<tile title>',
  '<item name>',
  '```',
  '**KC proof format**',
  '```',
  '<tile title>',
  'Starting KC: 1234',
  '```',
  'Use `Ending KC: 1256` for ending proof. Include exactly one image attachment.',
  'Labelled formats still work. Add a monster name when the tile has more than one eligible monster.',
  '```',
  'Task name on Board: <tile title>',
  'Monster being Killed: <monster name>',
  'Starting or Ending: Starting',
  'Starting Kill Count: 1234',
  '```',
  '```',
  'Monster being Killed: <monster name>',
  '',
  'Starting or Ending: Starting',
  'Starting Kill Count: 1234',
  '```',
  '**Labelled drop format**',
  'A monster name can replace the task name when it identifies one configured drop task.',
  '```',
  'Task name on Board: <tile title>',
  'Item Dropped: <item name>',
  '```',
  'Include exactly one image attachment. For ending KC submissions, `Starting or Ending: Ending`, `Ending Kill Count: 1234`, or `Kill Count: 1234` are accepted.',
].join('\n');

function normalizeLabel(value) {
  return value.trim().toLowerCase().replace(/[*_`]/g, '').replace(/\s+/g, ' ');
}

function getDiscordIdentity(user) {
  const username = user?.username?.trim() ?? '';
  const discriminator = user?.discriminator?.trim() ?? '';
  if (!username) return '';
  if (!discriminator || discriminator === '0') return username;
  return `${username}#${discriminator}`;
}

function buildResubmitMessage(extraReason) {
  return [
    extraReason,
    'Please resubmit using one of these formats (names can contain minor typos or a distinctive partial name):',
    SUBMISSION_FORMAT_MESSAGE,
  ].join('\n');
}

function getSubmissionRuntimeConfig() {
  const config = readState(SUBMISSION_RUNTIME_CONFIG_FILE);
  return config && typeof config === 'object' ? config : {};
}

function getConfiguredIntakeUrl(env = process.env) {
  const runtimeConfig = getSubmissionRuntimeConfig();
  const runtimeValue = typeof runtimeConfig.intakeUrl === 'string' ? runtimeConfig.intakeUrl.trim() : '';
  if (runtimeValue) {
    return runtimeValue;
  }

  return env.SUPABASE_DISCORD_KC_INTAKE_URL?.trim() ?? '';
}

function setConfiguredIntakeUrl(url) {
  console.log(`[Submission] Submission intake URL override updated to: ${url}`);
  const runtimeConfig = getSubmissionRuntimeConfig();
  runtimeConfig.intakeUrl = url;
  writeState(SUBMISSION_RUNTIME_CONFIG_FILE, runtimeConfig);
  return runtimeConfig.intakeUrl;
}

function parseSubmissionBody(content) {
  const lines = content
    .split(/\r\n|\r|\n/)
    .map(line => line.trim())
    .filter(Boolean);

  const result = {
    itemDropped: null,
    kcValue: null,
    monsterName: null,
    phase: null,
    taskName: null,
  };

  const unlabelled = [];
  const assign = (field, value) => {
    if (result[field] !== null && result[field] !== value) return false;
    result[field] = value;
    return true;
  };
  const invalid = () => ({ ...result, invalid: true });

  for (const line of lines) {
    const separatorIndex = line.indexOf(':');
    if (separatorIndex === -1) {
      unlabelled.push(line);
      continue;
    }

    const label = normalizeLabel(line.slice(0, separatorIndex));
    const value = line.slice(separatorIndex + 1).replace(/^[\s*_`]+|[\s*_`]+$/g, '').trim();

    if (/^(?:task(?: name)?(?: on (?:the )?board)?|tile(?: name)?|board task)$/.test(label)) {
      if (!value || !assign('taskName', value)) return invalid();
      continue;
    }

    if (/^(?:monster(?: being killed| name)?|boss(?: name)?)$/.test(label)) {
      if (!value || !assign('monsterName', value)) return invalid();
      continue;
    }

    if (/^(?:item(?: dropped| name)?|drop(?: name)?)$/.test(label)) {
      if (!value || !assign('itemDropped', value)) return invalid();
      continue;
    }

    if (/^(?:starting or ending|start or end|phase)$/.test(label)) {
      const phaseValue = normalizeLabel(value);
      const normalizedValue = { start: 'starting', end: 'ending' }[phaseValue] ?? phaseValue;
      if (normalizedValue !== 'starting' && normalizedValue !== 'ending') return invalid();
      if (!assign('phase', normalizedValue)) return invalid();
      continue;
    }

    if (/^(?:(?:starting|ending|start|end) )?(?:kill count|kc)$/.test(label)) {
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)) return invalid();
      const parsed = Number(value.replaceAll(',', ''));
      if (!Number.isSafeInteger(parsed) || !assign('kcValue', parsed)) return invalid();
      if (/^(?:ending|end) /.test(label) && !assign('phase', 'ending')) return invalid();
      if (/^(?:starting|start) /.test(label) && !assign('phase', 'starting')) return invalid();
      continue;
    }
    unlabelled.push(line);
  }

  const hasKc = result.phase !== null || result.kcValue !== null;
  if (hasKc && result.itemDropped) return invalid();
  const hasLabelledIdentity = Boolean(result.taskName || result.monsterName);
  const hasLabelledProof = hasKc || Boolean(result.itemDropped);
  if (!(hasLabelledIdentity && hasLabelledProof)) {
    if (!result.taskName && (!result.monsterName || unlabelled.length === 2)) {
      result.taskName = unlabelled.shift() ?? null;
    }
    if (!hasKc && !result.itemDropped) result.itemDropped = unlabelled.shift() ?? null;
    if (unlabelled.length) return invalid();
  }
  return result;
}

function isKcSubmission(parsed) {
  return !parsed.invalid && !!(parsed.taskName || parsed.monsterName) && !!parsed.phase && parsed.kcValue !== null;
}

function isDropSubmission(parsed) {
  return !parsed.invalid && !!(parsed.taskName || parsed.monsterName) && !!parsed.itemDropped;
}

function loadSubmissionConfig(env = process.env) {
  const effectiveIntakeUrl = getConfiguredIntakeUrl(env);
  const missing = REQUIRED_ENV_KEYS.filter(key => {
    if (key === 'SUPABASE_DISCORD_KC_INTAKE_URL') {
      return !effectiveIntakeUrl;
    }

    return !env[key];
  });
  if (missing.length === REQUIRED_ENV_KEYS.length) {
    console.log('[Submission] Submission intake is disabled — none of the required config is set.');
    return { enabled: false, missing };
  }

  if (missing.length > 0) {
    throw new Error(`Submission intake is partially configured. Missing: ${missing.join(', ')}`);
  }

  console.log('[Submission] Submission intake is enabled.');
  return {
    enabled: true,
    intakeSecret: env.DISCORD_KC_INTAKE_SECRET,
    intakeUrl: effectiveIntakeUrl,
    supabaseServiceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    supabaseUrl: env.SUPABASE_URL.replace(/\/+$/, ''),
  };
}

function getCachedChannelEvent(channelId) {
  const cached = channelEventCache.get(channelId);
  if (!cached) return undefined;
  if (cached.expiresAt <= Date.now()) {
    channelEventCache.delete(channelId);
    return undefined;
  }
  return cached.eventId;
}

function setCachedChannelEvent(channelId, eventId) {
  channelEventCache.set(channelId, {
    eventId,
    expiresAt: Date.now() + CHANNEL_EVENT_CACHE_TTL_MS,
  });
}

async function resolveEventIdForChannel(channelId, config) {
  const cached = getCachedChannelEvent(channelId);
  if (cached !== undefined) {
    return cached;
  }

  try {
    const response = await http.get(`${config.supabaseUrl}/rest/v1/event_discord_channels`, {
      headers: {
        apikey: config.supabaseServiceRoleKey,
        Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
      },
      params: {
        select: 'event_id',
        channel_id: `eq.${channelId}`,
        channel_kind: 'eq.submission',
        limit: 1,
      },
      timeout: 10000,
    });

    const eventId = response.data?.[0]?.event_id ?? null;
    setCachedChannelEvent(channelId, eventId);
    return eventId;
  } catch (error) {
    const details = error.response?.data ?? error.message;
    console.error('[Submission] Failed to resolve Discord submission channel via Supabase event_discord_channels:', {
      channelId,
      details,
    });
    throw new Error('Unable to verify whether this channel is configured for submissions right now.');
  }
}

async function forwardSubmission({ attachment, config, eventId, message, parsed }) {
  console.log(`[Submission] Forwarding submission for message=${message.id} channel=${message.channelId} event=${eventId} to intake URL`);
  const response = await fetch(config.intakeUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.intakeSecret}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      channelId: message.channelId,
      discordMessageId: message.id,
      discordName: getDiscordIdentity(message.author),
      eventId,
      imageUrl: attachment.url,
      imageContentType: attachment.contentType ?? 'image/png',
      imageFilename: attachment.name ?? `discord-${message.id}.png`,
      itemDropped: parsed.itemDropped,
      kcValue: parsed.kcValue,
      monsterName: parsed.monsterName,
      phase: parsed.phase,
      taskName: parsed.taskName,
    }),
  });

  const responseText = await response.text();
  let payload = {};
  if (responseText) {
    try {
      payload = JSON.parse(responseText);
    } catch {
      payload = {};
    }
  }

  if (!response.ok) {
    const messageText =
      typeof payload?.error === 'string'
        ? payload.error
        : responseText.trim() || `Intake request failed with status ${response.status}.`;
    throw new Error(messageText);
  }

  return payload;
}

function getMessageUrl(message) {
  if (!message.guildId) return null;
  return `https://discord.com/channels/${message.guildId}/${message.channelId}/${message.id}`;
}

function getLastAcceptedSubmission() {
  return readState(LAST_SUBMISSION_FILE);
}

function saveLastAcceptedSubmission({ attachment, eventId, isDrop, message, parsed }) {
  console.log(`[Submission] Saving last accepted submission: type=${isDrop ? 'drop' : 'kc'} message=${message.id}`);
  const submission = {
    acceptedAt: new Date().toISOString(),
    channelId: message.channelId,
    discordMessageId: message.id,
    discordName: getDiscordIdentity(message.author),
    eventId,
    imageUrl: attachment.url,
    itemDropped: parsed.itemDropped,
    kcValue: parsed.kcValue,
    messageUrl: getMessageUrl(message),
    monsterName: parsed.monsterName,
    phase: parsed.phase,
    taskName: parsed.taskName,
    type: isDrop ? 'drop' : 'kc',
  };

  writeState(LAST_SUBMISSION_FILE, submission);
  return submission;
}

async function handleSubmissionMessage(message, config) {
  if (!config.enabled || message.author.bot) return;
  // Ignore casual chat, but tell complete proof submissions when a photo is missing.
  const imageAttachments = [...message.attachments.values()]
    .filter(attachment => attachment.contentType?.startsWith('image/'));
  const parsed = parseSubmissionBody(message.content);
  const isKc = isKcSubmission(parsed);
  const isDrop = isDropSubmission(parsed);
  if (message.attachments.size === 0 && !(isKc !== isDrop)) return;

  let eventId;
  try {
    eventId = await resolveEventIdForChannel(message.channelId, config);
  } catch {
    await message.reply('Submission routing is temporarily unavailable. Please try again in a moment.');
    return;
  }

  if (!eventId) return;

  if ((!isKc && !isDrop) || (isKc && isDrop)) {
    await message.reply(buildResubmitMessage(parsed.invalid
      ? 'Your submission contains conflicting fields or an invalid value.'
      : 'Your submission is missing one or more required fields.'));
    return;
  }

  if (message.attachments.size !== 1 || imageAttachments.length !== 1) {
    await message.reply(buildResubmitMessage('Your submission must include exactly one image attachment showing the KC or drop proof.'));
    return;
  }

  const statusReply = await message.reply(
    isDrop
      ? 'Drop proof received. Attempting to upload it for manual review...'
      : 'KC proof received. Attempting to upload it for manual review...'
  );

  try {
    const result = await forwardSubmission({
      attachment: imageAttachments[0],
      config,
      eventId,
      message,
      parsed,
    });

    if (result?.duplicate) {
      console.log(`[Submission] Duplicate submission ignored: message=${message.id} channel=${message.channelId} event=${eventId}`);
      await statusReply.edit('This Discord message was already processed and is still linked to a pending submission.');
      return;
    }

    saveLastAcceptedSubmission({
      attachment: imageAttachments[0],
      eventId,
      isDrop,
      message,
      parsed,
    });

    console.log(`[Submission] Submission forwarded: type=${isDrop ? 'drop' : 'kc'} message=${message.id} channel=${message.channelId} event=${eventId}`);

    const successMessage = isDrop
      ? 'Drop proof received and sent to the site for manual review.'
      : 'KC proof received and sent to the site for manual review.';
    await statusReply.edit(successMessage);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Unknown error.';
    console.error('[Submission] Submission upload failed:', {
      channelId: message.channelId,
      discordMessageId: message.id,
      eventId,
      reason,
      type: isDrop ? 'drop' : 'kc',
    });
    await statusReply.edit(buildResubmitMessage(`Submission rejected: ${reason}`));
  }
}

module.exports = {
  CHANNEL_EVENT_CACHE_TTL_MS,
  SUBMISSION_FORMAT_MESSAGE,
  getConfiguredIntakeUrl,
  getLastAcceptedSubmission,
  getSubmissionRuntimeConfig,
  handleSubmissionMessage,
  isDropSubmission,
  isKcSubmission,
  loadSubmissionConfig,
  parseSubmissionBody,
  resolveEventIdForChannel,
  setConfiguredIntakeUrl,
};
