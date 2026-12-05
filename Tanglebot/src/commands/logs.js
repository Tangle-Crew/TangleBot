const { SlashCommandBuilder, MessageFlags, AttachmentBuilder } = require('discord.js');
const { discordTimestamp } = require('../utils/common');
const { retentionDays } = require('../utils/fileLog');
const logReader = require('../utils/logReader');
const { refuseWithoutRole } = require('../utils/roleCheck');

const LEVEL_NAMES = { all: 'all', warn: 'warn', error: 'error' };

module.exports = {
  // Shown in the admin commands post.
  help: {
    category: 'Bot admin',
    access: 'Logs',
    examples: { '': '/logs time:1hr level:warn' },
    options: {
      time: 'how far back, e.g. 5m, 1hr, 1h30m (1 minute to 24 hours)',
      level: 'all, warn (warnings and errors) or error (errors and crashes)',
      export: 'always send a .log file',
      healthchecks: 'include healthy health check entries',
      hidden: 'only you see the reply (default); false posts it in the channel',
    },
  },
  requiredEnv: ['LOGS_ROLE_ID'],

  data: new SlashCommandBuilder()
    .setName('logs')
    .setDefaultMemberPermissions(0)
    .setDescription('Show recent bot log entries')
    .addStringOption(o => o.setName('time').setDescription('How far back, e.g. 5m, 1hr, 1h30m (max 24h)').setRequired(true))
    .addStringOption(o =>
      o
        .setName('level')
        .setDescription('Which entries to show (default all)')
        .addChoices(
          { name: 'all', value: 'all' },
          { name: 'warn (warnings and errors)', value: 'warn' },
          { name: 'error (errors and crashes)', value: 'error' },
        )
    )
    .addBooleanOption(o => o.setName('export').setDescription('Always send the entries as a .log file (default false)'))
    .addBooleanOption(o => o.setName('healthchecks').setDescription('Include healthy health check entries (default false)'))
    .addBooleanOption(o => o.setName('hidden').setDescription('Only you can see the reply (default true; false posts it in the channel)')),

  async execute(interaction) {
    if (await refuseWithoutRole(interaction, [process.env.LOGS_ROLE_ID], {
      logPrefix: '[Logs]', command: '/logs', missing: 'needs the logs role',
      message: 'You need the logs role to use this command.',
    })) return;

    // Hidden unless hidden:false, which posts the reply in the channel.
    const hidden = interaction.options.getBoolean('hidden') ?? true;
    await interaction.deferReply(hidden ? { flags: MessageFlags.Ephemeral } : {});

    try {
      const days = retentionDays();
      if (days === -1) {
        return await interaction.editReply('Log files are turned off (LOG_RETENTION_DAYS=-1), so there is nothing to show.');
      }

      const ms = logReader.parseDuration(interaction.options.getString('time'));
      const problem = logReader.windowProblem(ms);
      if (problem) return await interaction.editReply(problem);

      const level = LEVEL_NAMES[interaction.options.getString('level')] ?? 'all';
      const exportFile = interaction.options.getBoolean('export') ?? false;
      const healthchecks = interaction.options.getBoolean('healthchecks') ?? false;

      const now = new Date();
      // The window starts no earlier than the oldest day LOG_RETENTION_DAYS keeps.
      const requested = new Date(now.getTime() - ms);
      const keptSince = logReader.oldestKeptTime(now, days);
      const limited = Boolean(keptSince && requested < keptSince);
      const from = limited ? keptSince : requested;
      const retentionNote = `entries before ${discordTimestamp(keptSince, 'f')} are not kept (LOG_RETENTION_DAYS=${days})`;

      const entries = logReader.filterEntries(await logReader.readLogWindow({ from, to: now }), { level, healthchecks });
      if (!entries.length) {
        const note = limited ? ` ${retentionNote[0].toUpperCase()}${retentionNote.slice(1)}.` : '';
        return await interaction.editReply(`No log entries in the last ${logReader.formatDuration(ms)} (level: ${level}).${note}`);
      }

      const texts = entries.map(e => e.text);
      const header = count => [
        `**Logs** from ${discordTimestamp(from, 'f')} to ${discordTimestamp(now, 't')}`,
        count,
        `level: ${level}`,
        `healthchecks ${healthchecks ? 'shown' : 'hidden'}`,
        ...(limited ? [retentionNote] : []),
      ].join(' · ');
      const plural = n => `${n} ${n === 1 ? 'entry' : 'entries'}`;

      // The message has short lines; the file keeps the full lines.
      const message = exportFile ? null : logReader.buildLogMessage(header(plural(texts.length)), texts.map(logReader.shortEntryText));
      // Marks a failed send so the error reply doesn't blame the log files.
      const send = reply => interaction.editReply(reply).catch(err => { err.sendFailed = true; throw err; });
      if (message) return await send(message);

      const file = logReader.buildLogFile(texts);
      const cut = file.kept < texts.length;
      const count = [
        cut ? `${file.kept} of ${plural(texts.length)} · oldest entries cut` : plural(texts.length),
        ...(file.shortened ? ['newest entry shortened to fit 5 MB'] : []),
      ].join(' · ');
      const attachment = new AttachmentBuilder(Buffer.from(file.text, 'utf8'), { name: logReader.logFileName(now) });
      await send({ content: header(count), files: [attachment] });
    } catch (err) {
      console.error('[Logs] /logs failed:', err);
      interaction.commandError = err; // for the command log
      const what = err.sendFailed ? 'Could not send the logs' : 'Could not read the log files';
      await interaction.editReply(`${what}: ${err.message}`).catch(e => console.error('[Logs] Could not send the error reply:', e));
    }
  },
};
