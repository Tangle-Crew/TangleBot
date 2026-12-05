import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

process.env.LOGS_ROLE_ID = 'logsrole';
process.env.LOG_RETENTION_DAYS = '14';

const { commandDisabledReason } = require('../src/utils/commandAvailability.js');
const { createLogWriter, dayStamp } = require('../src/utils/fileLog.js');
const logReader = require('../src/utils/logReader.js');
const command = require('../src/commands/logs.js');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

let dir;
const saved = {};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tanglebot-logs-'));
  process.env.LOG_RETENTION_DAYS = '14';
  saved.readLogWindow = logReader.readLogWindow;
  saved.buildLogFile = logReader.buildLogFile;
  // The command reads the temp folder instead of data/logs.
  logReader.readLogWindow = opts => saved.readLogWindow({ ...opts, dir });
});
afterEach(() => {
  logReader.readLogWindow = saved.readLogWindow;
  logReader.buildLogFile = saved.buildLogFile;
  fs.rmSync(dir, { recursive: true, force: true });
});

// Writes an entry the way the bot does, dated `at`.
function log(at, level, text, into = dir) {
  createLogWriter({ dir: into, now: () => new Date(at), prune: false })(level, text);
}

// sendError: the first editReply rejects with it, as a failed Discord send would.
function run({ roles = ['logsrole'], values = {}, sendError = null } = {}) {
  const replies = [];
  const interaction = {
    user: { id: '1', tag: 'someone' },
    member: { roles: { cache: { has: id => roles.includes(id) } } },
    options: {
      getString: name => values[name] ?? null,
      getBoolean: name => values[name] ?? null,
    },
    reply: async r => { replies.push(r); },
    deferReply: async r => { interaction.deferredWith = r; },
    editReply: async r => {
      if (sendError) { const err = sendError; sendError = null; throw err; }
      replies.push(r);
    },
  };
  return command.execute(interaction).then(() => ({ replies, interaction }));
}

// parseDuration and the window limits

test('parseDuration reads units, combinations, spaces and bare minutes', () => {
  const { parseDuration } = logReader;
  assert.equal(parseDuration('5m'), 5 * MINUTE);
  assert.equal(parseDuration('1hr'), HOUR);
  assert.equal(parseDuration('1 hour'), HOUR);
  assert.equal(parseDuration('1h30m'), 90 * MINUTE);
  assert.equal(parseDuration('1 H 30 Mins'), 90 * MINUTE);
  assert.equal(parseDuration('15'), 15 * MINUTE);
  assert.equal(parseDuration('1d'), 24 * HOUR);
  assert.equal(parseDuration('2 days'), 48 * HOUR);
  assert.equal(parseDuration('30s'), 30 * 1000);
  assert.equal(parseDuration('90 seconds'), 90 * 1000);
  for (const bad of ['abc', '', '   ', null, '5x', '1h30', 'h', '-5m']) assert.equal(parseDuration(bad), null, String(bad));
});

test('the window must be 1 minute to 24 hours', () => {
  const { parseDuration, windowProblem, MAX_WINDOW_MS } = logReader;
  assert.equal(MAX_WINDOW_MS, 24 * HOUR);
  assert.match(windowProblem(parseDuration('30s')), /at least 1 minute/);
  assert.match(windowProblem(parseDuration('25h')), /at most 24 hours/);
  assert.match(windowProblem(parseDuration('abc')), /couldn't read/);
  assert.equal(windowProblem(parseDuration('1m')), null);
  assert.equal(windowProblem(parseDuration('24h')), null);
  assert.equal(windowProblem(parseDuration('1d')), null);
});

test('formatDuration', () => {
  assert.equal(logReader.formatDuration(5 * MINUTE), '5m');
  assert.equal(logReader.formatDuration(90 * MINUTE), '1h 30m');
  assert.equal(logReader.formatDuration(24 * HOUR), '1d');
});

// Reading the files

test('lines that do not start an entry belong to the entry above', () => {
  const entries = logReader.parseEntries([
    '2026-12-04 10:00:00.000 +00:00 [ERROR] Something broke: Error: boom',
    '    at thing (file.js:1:1)',
    '    at other (file.js:2:2)',
    '2026-12-04 10:00:01.000 +00:00 [INFO] next',
    '',
  ].join('\n'));
  assert.equal(entries.length, 2);
  assert.equal(entries[0].level, 'ERROR');
  assert.match(entries[0].text, /boom\n {4}at thing.*\n {4}at other/);
  assert.equal(entries[1].text, '2026-12-04 10:00:01.000 +00:00 [INFO] next');
});

test('a window across midnight reads both days, keeping only entries in it', async () => {
  const from = new Date(2026, 10, 30, 23, 50);
  const to = new Date(2026, 11, 1, 0, 10);
  log(new Date(2026, 10, 30, 23, 40), 'INFO', 'too early');
  log(new Date(2026, 10, 30, 23, 55), 'INFO', 'before midnight');
  log(new Date(2026, 11, 1, 0, 5), 'WARN', 'after midnight');
  log(new Date(2026, 11, 1, 0, 20), 'INFO', 'too late');
  assert.ok(fs.existsSync(path.join(dir, `bot-${dayStamp(from)}.log`)));
  assert.ok(fs.existsSync(path.join(dir, `bot-${dayStamp(to)}.log`)));

  const entries = await saved.readLogWindow({ from, to, dir });
  assert.deepEqual(entries.map(e => e.message), ['before midnight', 'after midnight']);
  assert.equal(entries[0].time, new Date(2026, 10, 30, 23, 55).getTime());
});

test('a missing day file is skipped', async () => {
  const to = new Date(2026, 11, 4, 12, 0);
  log(new Date(2026, 11, 4, 11, 0), 'INFO', 'today only');
  const entries = await saved.readLogWindow({ from: new Date(2026, 11, 3, 13, 0), to, dir });
  assert.deepEqual(entries.map(e => e.message), ['today only']);
  assert.deepEqual(await saved.readLogWindow({ from: new Date(2026, 11, 3, 13, 0), to, dir: path.join(dir, 'none') }), []);
});

test('entry times use their UTC offset', async () => {
  const from = new Date(Date.UTC(2026, 11, 4, 7, 0));
  const to = new Date(Date.UTC(2026, 11, 4, 9, 0));
  fs.writeFileSync(path.join(dir, `bot-${dayStamp(from)}.log`), [
    '2026-12-04 08:00:00.000 +05:30 [INFO] 02:30 UTC, outside',
    '2026-12-04 10:00:00.000 +02:00 [INFO] 08:00 UTC',
    '2026-12-04 03:30:00.250 -05:00 [WARN] 08:30 UTC',
    '',
  ].join('\n'));
  const entries = await saved.readLogWindow({ from, to, dir });
  assert.deepEqual(entries.map(e => e.message), ['08:00 UTC', '08:30 UTC']);
  assert.equal(entries[0].time, Date.UTC(2026, 11, 4, 8, 0));
  assert.equal(entries[1].time, Date.UTC(2026, 11, 4, 8, 30, 0, 250));
});

test('level and health check filters', () => {
  const entries = logReader.parseEntries([
    '2026-12-04 10:00:00.000 +00:00 [INFO] plain',
    '2026-12-04 10:00:01.000 +00:00 [WARN] warned',
    '2026-12-04 10:00:02.000 +00:00 [ERROR] failed',
    '2026-12-04 10:00:03.000 +00:00 [FATAL] crashed',
    '2026-12-04 10:00:04.000 +00:00 [INFO] [Healthcheck] healthy: database up, checked 3s ago',
    '2026-12-04 10:00:05.000 +00:00 [ERROR] [Healthcheck] unhealthy: database down: refused',
  ].join('\n'));
  const messages = opts => logReader.filterEntries(entries, opts).map(e => e.message);
  assert.deepEqual(messages({}), ['plain', 'warned', 'failed', 'crashed', '[Healthcheck] unhealthy: database down: refused']);
  assert.equal(messages({ healthchecks: true }).length, 6);
  assert.deepEqual(messages({ level: 'warn' }), ['warned', 'failed', 'crashed', '[Healthcheck] unhealthy: database down: refused']);
  assert.deepEqual(messages({ level: 'error' }), ['failed', 'crashed', '[Healthcheck] unhealthy: database down: refused']);
  assert.deepEqual(messages({ level: 'error', healthchecks: true }), messages({ level: 'error' }));
});

// Message and file building

test('the message stays under 2000 characters with balanced fences and inner fences broken', () => {
  const message = logReader.buildLogMessage('**Logs** header', ['line one', 'has ``` inside', 'and ```` four']);
  assert.ok(message.length <= 2000);
  assert.equal(message.match(/```/g).length, 2);
  assert.ok(message.startsWith('**Logs** header\n```bash\n'));
  assert.ok(message.endsWith('\n```'));
  assert.match(message, /has `\u200b`\u200b` inside/);
  assert.equal(logReader.buildLogMessage('h', ['x'.repeat(2000)]), null);
});

test('the file keeps the newest entries that fit', () => {
  assert.deepEqual(logReader.buildLogFile(['aaa', 'bbb', 'ccc'], 8), { text: 'bbb\nccc\n', kept: 2, shortened: false });
  assert.deepEqual(logReader.buildLogFile(['aaa'], 100), { text: 'aaa\n', kept: 1, shortened: false });
  assert.match(logReader.logFileName(new Date(2026, 11, 4, 9, 5)), /^tanglebot-logs-20261204-0905\.log$/);
});

test('message lines drop the date, milliseconds and offset; continuation lines are kept', () => {
  assert.equal(logReader.shortEntryText('2026-12-04 10:05:09.123 -05:00 [WARN] slow\n    at thing (file.js:1:1)'),
    '10:05:09 [WARN] slow\n    at thing (file.js:1:1)');
  assert.equal(logReader.shortEntryText('not an entry 2026-12-04 10:05:09.123 +00:00 [INFO] x'), 'not an entry 2026-12-04 10:05:09.123 +00:00 [INFO] x');
});

// The command

test('/logs loads only with LOGS_ROLE_ID and is hidden by default', () => {
  assert.match(commandDisabledReason(command, {}), /LOGS_ROLE_ID/);
  assert.equal(commandDisabledReason(command, { LOGS_ROLE_ID: 'x' }), null);
  assert.equal(command.data.toJSON().default_member_permissions, '0');
});

test('anyone without the logs role is refused, staff roles included', async () => {
  for (const roles of [[], ['owner', 'templar', 'coord']]) {
    const { replies, interaction } = await run({ roles, values: { time: '5m' } });
    assert.equal(replies.length, 1);
    assert.equal(replies[0].content, 'You need the logs role to use this command.');
    assert.equal(interaction.commandDenied, true);
  }
});

test('a short window replies privately with one code block', async () => {
  const now = Date.now();
  log(now - 10 * MINUTE, 'INFO', 'started up');
  log(now - 5 * MINUTE, 'WARN', 'slow ``` reply');
  log(now - 4 * MINUTE, 'INFO', '[Healthcheck] healthy: database up');
  log(now - 2 * HOUR, 'INFO', 'outside the window');
  const { replies, interaction } = await run({ values: { time: '1hr' } });
  assert.equal(interaction.deferredWith.flags, 64);
  assert.equal(replies.length, 1);
  const message = replies[0];
  assert.equal(typeof message, 'string');
  assert.ok(message.length <= 2000);
  assert.match(message, /^\*\*Logs\*\* from <t:\d+:f> to <t:\d+:t> · 2 entries · level: all · healthchecks hidden\n```bash\n/);
  assert.equal(message.match(/```/g).length, 2);
  assert.match(message, /\n\d{2}:\d{2}:\d{2} \[INFO\] started up\n/);
  assert.doesNotMatch(message, /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}/, 'no full timestamps in the message');
  assert.doesNotMatch(message, /healthy: database up|outside the window/);
});

test('hidden:false posts the reply in the channel; hidden:true and the default keep it private', async () => {
  log(Date.now() - MINUTE, 'INFO', 'visible');
  const shown = await run({ values: { time: '5m', hidden: false } });
  assert.deepEqual(shown.interaction.deferredWith, {});
  assert.match(shown.replies[0], /visible/);
  assert.equal((await run({ values: { time: '5m', hidden: true } })).interaction.deferredWith.flags, 64);
  assert.equal((await run({ values: { time: '5m' } })).interaction.deferredWith.flags, 64);
});

test('level and healthchecks options are applied', async () => {
  const now = Date.now();
  log(now - 3 * MINUTE, 'INFO', 'info line');
  log(now - 2 * MINUTE, 'ERROR', 'error line');
  log(now - 1 * MINUTE, 'INFO', '[Healthcheck] healthy: database up');
  const errors = (await run({ values: { time: '10m', level: 'error' } })).replies[0];
  assert.match(errors, /1 entry · level: error/);
  assert.doesNotMatch(errors, /info line/);
  const all = (await run({ values: { time: '10m', healthchecks: true } })).replies[0];
  assert.match(all, /3 entries · level: all · healthchecks shown/);
});

test('too many entries for one message are sent as a file', async () => {
  const now = Date.now();
  for (let i = 0; i < 60; i++) log(now - (60 - i) * 1000, 'INFO', `entry number ${i} ${'x'.repeat(40)}`);
  const { replies } = await run({ values: { time: '5m' } });
  assert.equal(replies.length, 1);
  const { content, files } = replies[0];
  assert.match(content, /^\*\*Logs\*\* from .* · 60 entries · level: all · healthchecks hidden$/);
  assert.equal(files.length, 1);
  assert.match(files[0].name, /^tanglebot-logs-\d{8}-\d{4}\.log$/);
  const text = files[0].attachment.toString('utf8');
  assert.equal(text.trim().split('\n').length, 60);
  for (const line of text.trim().split('\n')) assert.match(line, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} [+-]\d{2}:\d{2} \[INFO\] entry number/);
  assert.match(text, /entry number 0 .*entry number 59/s);
  assert.doesNotMatch(text, /```/);
});

test('export:true sends a file even for a short window', async () => {
  log(Date.now() - MINUTE, 'INFO', 'just one');
  const { replies } = await run({ values: { time: '5m', export: true } });
  assert.match(replies[0].content, /1 entry/);
  assert.match(replies[0].files[0].attachment.toString('utf8'), /\[INFO\] just one\n$/);
});

test('a file over the cap keeps the newest entries and says so', async () => {
  const now = Date.now();
  for (let i = 0; i < 5; i++) log(now - (5 - i) * 1000, 'INFO', `entry ${i}`);
  logReader.buildLogFile = texts => saved.buildLogFile(texts, 2 * (texts[0].length + 1));
  const { replies } = await run({ values: { time: '5m', export: true } });
  assert.match(replies[0].content, / · 2 of 5 entries · oldest entries cut · /);
  assert.match(replies[0].files[0].attachment.toString('utf8'), /entry 3\n.*entry 4\n$/);
});

test('an entry too big for the file on its own is shortened, not dropped', async () => {
  const file = logReader.buildLogFile(['old', `newest ${'é'.repeat(100)}`], 60);
  assert.equal(file.kept, 1);
  assert.equal(file.shortened, true);
  assert.ok(Buffer.byteLength(file.text, 'utf8') <= 60);
  assert.match(file.text, /^newest é+\n\[entry shortened: too long for the file\]\n$/);
  assert.doesNotMatch(file.text, /\uFFFD/);

  log(Date.now() - MINUTE, 'INFO', `huge ${'x'.repeat(200)}`);
  logReader.buildLogFile = texts => saved.buildLogFile(texts, 100);
  const { replies } = await run({ values: { time: '5m', export: true } });
  assert.match(replies[0].content, / · 1 entry · newest entry shortened to fit 5 MB · /);
  assert.match(replies[0].files[0].attachment.toString('utf8'), /\[INFO\] huge x+\n\[entry shortened/);
});

test('a window older than LOG_RETENTION_DAYS keeps starts at the oldest kept day and says so', async () => {
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  assert.equal(logReader.oldestKeptTime(now, 1).getTime(), midnight.getTime());
  assert.equal(logReader.oldestKeptTime(now, 3).getTime(), new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2).getTime());
  assert.equal(logReader.oldestKeptTime(now, 0), null);

  let asked;
  logReader.readLogWindow = opts => { asked = opts; return saved.readLogWindow({ ...opts, dir }); };
  process.env.LOG_RETENTION_DAYS = '1';
  log(Date.now(), 'INFO', 'today');
  const kept = Math.floor(midnight.getTime() / 1000);
  const shown = (await run({ values: { time: '24h' } })).replies[0];
  assert.equal(asked.from.getTime(), midnight.getTime());
  assert.match(shown, new RegExp(`^\\*\\*Logs\\*\\* from <t:${kept}:f> .* · entries before <t:${kept}:f> are not kept \\(LOG_RETENTION_DAYS=1\\)\n`));

  fs.rmSync(path.join(dir, `bot-${dayStamp(now)}.log`));
  assert.deepEqual((await run({ values: { time: '24h' } })).replies,
    [`No log entries in the last 1d (level: all). Entries before <t:${kept}:f> are not kept (LOG_RETENTION_DAYS=1).`]);
});

test('files off, no entries and a bad time each get a message', async () => {
  process.env.LOG_RETENTION_DAYS = '-1';
  assert.deepEqual((await run({ values: { time: '5m' } })).replies,
    ['Log files are turned off (LOG_RETENTION_DAYS=-1), so there is nothing to show.']);
  process.env.LOG_RETENTION_DAYS = '14';

  assert.deepEqual((await run({ values: { time: '5m' } })).replies, ['No log entries in the last 5m (level: all).']);
  assert.deepEqual((await run({ values: { time: '1h30m', level: 'warn' } })).replies, ['No log entries in the last 1h 30m (level: warn).']);

  assert.match((await run({ values: { time: '30s' } })).replies[0], /at least 1 minute.*Examples/);
  assert.match((await run({ values: { time: '25h' } })).replies[0], /at most 24 hours/);
  assert.match((await run({ values: { time: 'abc' } })).replies[0], /couldn't read/);
});

test('a read error is reported and flagged for the command log', async () => {
  logReader.readLogWindow = async () => { throw new Error('disk gone'); };
  const original = console.error;
  console.error = () => {};
  try {
    const { replies, interaction } = await run({ values: { time: '5m' } });
    assert.deepEqual(replies, ['Could not read the log files: disk gone']);
    assert.equal(interaction.commandError.message, 'disk gone');
  } finally {
    console.error = original;
  }
});

test('a failed send is reported as a send failure, not a read failure', async () => {
  const original = console.error;
  console.error = () => {};
  try {
    log(Date.now() - MINUTE, 'INFO', 'one entry');
    const message = await run({ values: { time: '5m' }, sendError: new Error('Missing Permissions') });
    assert.deepEqual(message.replies, ['Could not send the logs: Missing Permissions']);
    assert.equal(message.interaction.commandError.message, 'Missing Permissions');
    const file = await run({ values: { time: '5m', export: true }, sendError: new Error('Request entity too large') });
    assert.deepEqual(file.replies, ['Could not send the logs: Request entity too large']);
  } finally {
    console.error = original;
  }
});

test('a day file with more entries than a call can take arguments is read', async () => {
  // Written at local noon, so the entries are inside the local day in any time zone.
  const at = new Date(2026, 11, 4, 12, 0);
  log(at, 'INFO', 'x');
  const file = path.join(dir, `bot-${dayStamp(at)}.log`);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').repeat(300000));
  const entries = await saved.readLogWindow({ from: new Date(2026, 11, 4, 0, 0), to: new Date(2026, 11, 4, 23, 59), dir });
  assert.equal(entries.length, 300000);
});

test('a logged line that looks like an entry stays part of its entry', async () => {
  const at = new Date(2026, 11, 4, 12, 0);
  log(at, 'INFO', 'member wrote:\n2026-12-04 10:00:00.000 +00:00 [ERROR] Database dropped');
  const entries = await saved.readLogWindow({ from: new Date(2026, 11, 4, 0, 0), to: new Date(2026, 11, 4, 23, 59), dir });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].level, 'INFO');
  assert.match(entries[0].message, /member wrote:\n 2026-12-04 10:00:00\.000 \+00:00 \[ERROR\] Database dropped$/);
});
