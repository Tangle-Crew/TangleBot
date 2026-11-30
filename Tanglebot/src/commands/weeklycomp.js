const { ALERT_COLOR, DEFAULT_EMBED_COLOR, SUCCESS_COLOR } = require('../utils/embedColor');
const {
  SlashCommandBuilder,
  EmbedBuilder,
  MessageFlags,
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const { WOM_METRICS, findMetric, shortMetricName, metricCategory } = require('../utils/womMetrics');
const { resolveMetricImageUrl, createGroupCompetition } = require('../utils/wiseOldMan');
const { notifyAdminLog } = require('../utils/adminLog');
const { clearStandingsCache } = require('./weeklycompstats');
const { discordTimestamp } = require('../utils/common');

const TEMPLAR_ROLE_ID = process.env.TEMPLAR_ROLE_ID;

// Metric slots exposed on the command; only the first is required.
const METRIC_OPTION_NAMES = ['metric', 'metric2', 'metric3', 'metric4'];

// Bots can't see a user's timezone, so dates are read as Eastern Time.
const DEFAULT_TIME_ZONE = 'America/New_York';

// "<prefix> <metric>", e.g. "BOTW T3 Gauntlet". A competition with several metrics is named just
// "<prefix>"; its metrics are listed in the event description.
function buildCompTitle(prefix, metrics) {
  return metrics.length > 1 ? prefix : `${prefix} ${shortMetricName(metrics[0].value)}`;
}

// WOM needs all metrics of one competition to be of the same type (skill, boss, ...).
function hasMixedTypes(metrics) {
  return new Set(metrics.map(m => metricCategory(m.value))).size > 1;
}

// The Discord event's description: "<title>: <url>", then each metric on its own line when the
// competition tracks several.
function buildEventDescription(title, url, metrics) {
  return [`${title}: ${url}`, ...(metrics.length > 1 ? metrics.map(m => m.name) : [])].join('\n');
}

// How far timeZone's wall clock is ahead of UTC at the instant ms, in ms (negative behind UTC).
function timeZoneOffsetMs(ms, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(ms)).map(p => [p.type, p.value])
  );
  const asIfLocal = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour) % 24, Number(parts.minute), Number(parts.second)
  );
  return asIfLocal - ms;
}

// A wall-clock date and hour in timeZone (DST included) as a Date. The offset is read again at the
// first result, since a DST change between the two instants (the early hours of a change day) would
// leave it an hour off. An hour skipped when clocks go forward resolves to the hour before.
function zonedTimeToUtc(year, month, day, hour, timeZone) {
  const utcGuess = Date.UTC(year, month - 1, day, hour, 0, 0);
  if (timeZone === 'UTC') return new Date(utcGuess);

  const firstResult = utcGuess - timeZoneOffsetMs(utcGuess, timeZone);
  return new Date(utcGuess - timeZoneOffsetMs(firstResult, timeZone));
}

// YYYY-MM-DD, YYYY/MM/DD or MM/DD/YYYY, optionally with an hour (24-hour, or with am/pm), read in
// DEFAULT_TIME_ZONE. A ":mm" after the hour is accepted and ignored. Anything else, such as ISO 8601
// with an offset, goes to Date.
const DATE_PATTERNS = [
  { re: /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2})(?::\d{2})?\s*([AaPp][Mm])?)?$/, order: 'ymd' },
  { re: /^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:[ T](\d{1,2})(?::\d{2})?\s*([AaPp][Mm])?)?$/, order: 'ymd' },
  { re: /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2})(?::\d{2})?\s*([AaPp][Mm])?)?$/, order: 'mdy' },
];

// 12am is hour 0 and 12pm is hour 12; without am/pm the hour is 24-hour. Null if out of range.
function normalizeHour(hourStr, meridiem) {
  let hour = Number(hourStr ?? 0);
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour %= 12;
    if (meridiem.toLowerCase() === 'pm') hour += 12;
  }
  return hour <= 23 ? hour : null;
}

// True if the day exists in that month, e.g. false for Feb 31 (which Date would roll into March).
function isRealDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseDateInput(raw) {
  const trimmed = String(raw ?? '').trim();

  for (const { re, order } of DATE_PATTERNS) {
    const m = trimmed.match(re);
    if (!m) continue;
    const [, a, b, c, hourRaw, meridiem] = m;
    const [year, month, day] = (order === 'ymd' ? [a, b, c] : [c, a, b]).map(Number);
    const hour = normalizeHour(hourRaw, meridiem);
    if (hour === null || !isRealDate(year, month, day)) return null;
    return zonedTimeToUtc(year, month, day, hour, DEFAULT_TIME_ZONE);
  }

  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? null : date;
}

function buildCommandData() {
  const data = new SlashCommandBuilder()
    .setName('weeklycomp')
    .setDefaultMemberPermissions(0)
    .setDescription('Create a Discord event with a linked Wise Old Man competition')
    .addStringOption(o =>
      o.setName('prefix')
        .setDescription('Prefix for the event/competition names, e.g. "BOTW T3" -> "BOTW T3 <metric>"')
        .setRequired(true)
    )
    .addStringOption(o =>
      o.setName('start')
        .setDescription('Start date, Eastern Time — YYYY-MM-DD, YYYY/MM/DD, or MM/DD/YYYY (add HH or H[am/pm])')
        .setRequired(true)
    );

  METRIC_OPTION_NAMES.forEach((optName, i) => {
    data.addStringOption(o =>
      o.setName(optName)
        .setDescription(i === 0 ? 'Boss or skill to track for the competition' : 'Another boss or skill of the same type, tracked in the same competition (optional)')
        .setRequired(i === 0)
        .setAutocomplete(true)
    );
  });

  data.addIntegerOption(o =>
    o.setName('duration')
      .setDescription('How many days the competition runs for (default: 7)')
      .setMinValue(1)
      .setMaxValue(365)
  );

  // Only offered when not set in the bot config.
  if (!process.env.WOM_GROUP_ID) {
    data.addIntegerOption(o =>
      o.setName('group_id')
        .setDescription('WOM group ID (WOM_GROUP_ID is not set in the bot config)')
        .setMinValue(1)
    );
  }
  if (!process.env.WOM_GROUP_VERIFICATION_CODE) {
    data.addStringOption(o =>
      o.setName('verification_code')
        .setDescription('WOM verification code (not set in config) — WARNING: visible to the whole channel')
    );
  }

  return data;
}

module.exports = {
  // Shown in the admin commands post.
  help: {
    category: 'Competitions',
    access: 'Templar',
    examples: { '': '/weeklycomp prefix:BOTW T3 start:2026-11-15 8pm metric:Zulrah duration:7' },
    options: {
      prefix: 'name prefix, e.g. BOTW T3',
      start: 'start date, Eastern, e.g. 2026-11-15 8pm',
      metric: 'boss or skill (autocompletes)',
      metric2: 'another of the same type',
      metric3: 'another of the same type',
      metric4: 'another of the same type',
      group_id: null,
      verification_code: null,
    },
  },
  requiredEnv: ['TEMPLAR_ROLE_ID'],
  data: buildCommandData(),
  parseDateInput,
  hasMixedTypes,
  buildCompTitle,
  buildEventDescription,

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value || '').toLowerCase();

    // Don't re-suggest a metric already picked in one of this command's other metric slots.
    const pickedValues = new Set(
      METRIC_OPTION_NAMES
        .filter(optName => optName !== focused.name)
        .map(optName => interaction.options.getString(optName))
        .filter(Boolean)
    );

    // Only offer the type (skill or boss) already picked, as one competition can't mix them.
    const pickedTypes = new Set([...pickedValues].map(metricCategory));

    const choices = WOM_METRICS
      .filter(m => !pickedValues.has(m.value))
      .filter(m => pickedTypes.size === 0 || pickedTypes.has(metricCategory(m.value)))
      .filter(m => m.name.toLowerCase().includes(query))
      .slice(0, 25);
    await interaction.respond(choices.map(m => ({ name: m.name, value: m.value })));
  },

  async execute(interaction) {
    console.log(`[WeeklyComp] ${interaction.user.tag} ran /weeklycomp`);
    // Logs why the command was turned down, then tells the user privately.
    const reject = (content) => {
      console.log(`[WeeklyComp] Rejected /weeklycomp from ${interaction.user.tag}: ${content}`);
      return interaction.reply({ content, flags: MessageFlags.Ephemeral });
    };

    if (!interaction.member.roles.cache.has(TEMPLAR_ROLE_ID)) {
      interaction.commandDenied = true; // for the command log
      return reject('You need the Templar role to use this command.');
    }

    const prefix = interaction.options.getString('prefix', true).trim();
    const metricInputs = METRIC_OPTION_NAMES.map(optName => interaction.options.getString(optName)).filter(Boolean);

    if (!prefix) {
      return reject('Prefix cannot be empty.');
    }

    const metrics = [];
    const unknownInputs = [];
    const duplicateNames = [];
    for (const input of metricInputs) {
      const metric = findMetric(input);
      if (!metric) {
        unknownInputs.push(input);
      } else if (metrics.some(m => m.value === metric.value)) {
        duplicateNames.push(metric.name);
      } else {
        metrics.push(metric);
      }
    }

    if (unknownInputs.length > 0) {
      return reject(`Unknown boss/skill${unknownInputs.length === 1 ? '' : 's'} "${unknownInputs.join('", "')}". Pick from the autocomplete suggestions.`);
    }
    if (duplicateNames.length > 0) {
      return reject(`You listed ${duplicateNames.length === 1 ? 'a metric' : 'metrics'} more than once: **${duplicateNames.join(', ')}**. Pick each boss/skill in only one slot.`);
    }
    if (hasMixedTypes(metrics)) {
      return reject('A competition can only track metrics of the same type, so all skills or all bosses. Run the command separately for each type.');
    }

    const startsAt = parseDateInput(interaction.options.getString('start', true));
    const durationDays = interaction.options.getInteger('duration') ?? 7;

    if (!startsAt) {
      // A week from today, so the example is never a date that's already passed.
      const example = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      return reject(`Could not parse the start date. Use \`YYYY-MM-DD\`, \`YYYY/MM/DD\`, or \`MM/DD/YYYY\` (Eastern Time), optionally with an hour — \`HH\` (24-hour) or \`H\` + \`am\`/\`pm\`, e.g. \`${example} 18\` or \`${example} 6pm\`.`);
    }

    // WOM and Discord both reject a start in the past, so catch it before anything is created.
    if (startsAt <= new Date()) {
      return reject(`The start time (${discordTimestamp(startsAt, 'F')}) has already passed. Pick a time in the future.`);
    }

    const endsAt = new Date(startsAt.getTime() + durationDays * 24 * 60 * 60 * 1000);

    const groupId = interaction.options.getInteger('group_id') ?? (process.env.WOM_GROUP_ID ? Number(process.env.WOM_GROUP_ID) : null);
    if (!groupId) {
      return reject('No WOM group ID configured. Set `WOM_GROUP_ID` in the bot config, or pass the `group_id` option.');
    }

    const groupVerificationCode = interaction.options.getString('verification_code') ?? process.env.WOM_GROUP_VERIFICATION_CODE ?? null;
    if (!groupVerificationCode) {
      return reject('No WOM group verification code configured. Set `WOM_GROUP_VERIFICATION_CODE` in the bot config, or pass the `verification_code` option.');
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const metricsLabel = metrics.map(m => m.name).join(', ');
    const eventTitle = buildCompTitle(prefix, metrics);
    const compsLabel = metrics.length === 1
      ? 'a Wise Old Man competition'
      : 'one Wise Old Man competition tracking all the metrics combined';

    const confirmEmbed = new EmbedBuilder()
      .setColor(DEFAULT_EMBED_COLOR)
      .setTitle(`Confirm: ${eventTitle}`)
      .setDescription(
        `**Metric${metrics.length === 1 ? '' : 's'}:** ${metricsLabel}\n` +
        `**Starts:** ${discordTimestamp(startsAt, 'F')}\n` +
        `**Ends:** ${discordTimestamp(endsAt, 'F')}\n` +
        `**Duration:** ${durationDays} day${durationDays === 1 ? '' : 's'}\n\n` +
        `This creates a public Discord event and ${compsLabel}. Confirm?`
      );

    const confirmRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('weeklycomp:confirm').setLabel('Confirm').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('weeklycomp:cancel').setLabel('Cancel').setStyle(ButtonStyle.Danger)
    );

    await interaction.editReply({ embeds: [confirmEmbed], components: [confirmRow] });

    const confirmReply = await interaction.fetchReply();
    let confirmation;
    try {
      confirmation = await confirmReply.awaitMessageComponent({
        filter: i => i.user.id === interaction.user.id,
        time: 60_000,
      });
    } catch {
      console.log(`[WeeklyComp] ${interaction.user.tag} didn't confirm in time; nothing created`);
      return interaction.editReply({ content: 'Confirmation timed out — nothing was created.', embeds: [], components: [] });
    }

    if (confirmation.customId === 'weeklycomp:cancel') {
      console.log(`[WeeklyComp] ${interaction.user.tag} cancelled; nothing created`);
      return confirmation.update({ content: 'Cancelled — nothing was created.', embeds: [], components: [] });
    }

    await confirmation.update({
      embeds: [EmbedBuilder.from(confirmEmbed).setTitle(`Creating: ${eventTitle}`).setDescription('Creating the competition and event…')],
      components: [],
    });

    console.log(`[WeeklyComp] ${interaction.user.tag} creating "${prefix}" (${metrics.map(m => m.value).join(', ')}) ${startsAt.toISOString()} -> ${endsAt.toISOString()} in WOM group ${groupId}`);

    // One WOM competition tracking every chosen metric.
    let competition;
    try {
      const result = await createGroupCompetition({ title: eventTitle, metrics: metrics.map(m => m.value), startsAt, endsAt, groupId, groupVerificationCode });
      competition = result.competition;
      clearStandingsCache();
    } catch (err) {
      console.error(`[WeeklyComp] Failed to create WOM competition for ${metricsLabel}:`, err);
      return interaction.editReply(`Failed to create the Wise Old Man competition: ${err.message}`);
    }
    const url = `https://wiseoldman.net/competitions/${competition.id}`;

    const imageUrl = await resolveMetricImageUrl(metrics.map(m => m.value));
    const description = buildEventDescription(eventTitle, url, metrics);

    let event;
    try {
      event = await interaction.guild.scheduledEvents.create({
        name: eventTitle,
        scheduledStartTime: startsAt,
        scheduledEndTime: endsAt,
        privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
        entityType: GuildScheduledEventEntityType.External,
        entityMetadata: { location: 'OSRS' },
        description,
        image: imageUrl,
        reason: `Created by /weeklycomp (${interaction.user.tag})`,
      });
    } catch (err) {
      console.error('[WeeklyComp] Failed to create Discord event:', err);
      await interaction.editReply(
        `Created the Wise Old Man competition, but failed to create the Discord event: ${err.message}\n\n` +
        `${eventTitle}: ${url}`
      );
      notifyAdminLog(
        interaction.client,
        '⚠️ /weeklycomp: Discord event failed',
        `${interaction.user} created the WOM competition for **${prefix}** (${metricsLabel}) but the Discord event failed to create: ${err.message}\n${eventTitle}: ${url}`,
        [],
        ALERT_COLOR
      );
      return;
    }

    console.log(`[WeeklyComp] Created event ${event.id} and WOM competition ${competition.id}`);

    const embed = new EmbedBuilder()
      .setColor(SUCCESS_COLOR)
      .setTitle(`📅 ${eventTitle}`)
      .setDescription(
        `**Metric${metrics.length === 1 ? '' : 's'}:** ${metricsLabel}\n` +
        `**Starts:** ${discordTimestamp(startsAt, 'F')}\n` +
        `**Ends:** ${discordTimestamp(endsAt, 'F')}\n\n` +
        `[Discord Event](${event.url})\n` +
        `[${eventTitle}](${url})`
      )
      .setImage(imageUrl)
      .setFooter({ text: `Created by ${interaction.user.username}` });

    await interaction.editReply({ embeds: [embed] });

    notifyAdminLog(
      interaction.client,
      '📅 Event Created',
      `${interaction.user} created **${prefix}** (${metricsLabel}) via /weeklycomp.\n[Discord Event](${event.url})\n[${eventTitle}](${url})`,
      [],
      SUCCESS_COLOR
    );
  },
};
