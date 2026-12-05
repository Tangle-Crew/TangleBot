// Reads entries from the daily log files written by fileLog.js and formats them for /logs.
const fs = require('fs');
const path = require('path');
const { LOG_DIR, dayStamp } = require('./fileLog');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MIN_WINDOW_MS = MINUTE;
const MAX_WINDOW_MS = DAY;
const MAX_MESSAGE_LENGTH = 1990;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

const UNITS = {
  s: SECOND, sec: SECOND, secs: SECOND, second: SECOND, seconds: SECOND,
  m: MINUTE, min: MINUTE, mins: MINUTE, minute: MINUTE, minutes: MINUTE,
  h: HOUR, hr: HOUR, hrs: HOUR, hour: HOUR, hours: HOUR,
  d: DAY, day: DAY, days: DAY,
};

// "2026-12-04 10:00:00.123 +02:00 [INFO] ", as written by fileLog.js.
const ENTRY_START = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3}) ([+-])(\d{2}):(\d{2}) \[([A-Z]+)\] /;

const LEVEL_FILTERS = {
  all: null,
  warn: new Set(['WARN', 'ERROR', 'FATAL']),
  error: new Set(['ERROR', 'FATAL']),
};

const HEALTHY_CHECK = /^\[Healthcheck\] healthy\b/;

// Milliseconds for text such as "5m", "1hr", "1 hour 30 min" or "15" (minutes), or null.
function parseDuration(text) {
  const value = String(text ?? '').trim().toLowerCase();
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) return Math.round(Number(value) * MINUTE);
  const part = /\s*(\d+(?:\.\d+)?)\s*([a-z]+)\s*/y;
  let total = 0;
  let match;
  while (part.lastIndex < value.length && (match = part.exec(value))) {
    const unit = UNITS[match[2]];
    if (!unit) return null;
    total += Number(match[1]) * unit;
  }
  if (part.lastIndex !== value.length) return null;
  return Math.round(total);
}

// A message saying why ms is not an allowed window, or null if it is.
function windowProblem(ms) {
  const examples = 'Examples: `5m`, `1hr`, `1h30m`, `90` (minutes), `24h`.';
  if (ms == null) return `I couldn't read that time. ${examples}`;
  if (ms < MIN_WINDOW_MS) return `The time must be at least 1 minute. ${examples}`;
  if (ms > MAX_WINDOW_MS) return `The time can be at most 24 hours. ${examples}`;
  return null;
}

// "1h 30m", "5m", "45s".
function formatDuration(ms) {
  const parts = [];
  let rest = Math.round(ms / SECOND);
  for (const [unit, size] of [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]]) {
    const n = Math.floor(rest / size);
    rest -= n * size;
    if (n) parts.push(`${n}${unit}`);
  }
  return parts.join(' ') || '0s';
}

function entryTime(match) {
  const [, y, mo, d, h, mi, s, ms, sign, oh, om] = match;
  const offset = (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om)) * MINUTE;
  return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), Number(ms)) - offset;
}

// Entries in a file's text. Lines that don't start an entry belong to the one above.
function parseEntries(content) {
  const entries = [];
  let current = null;
  for (const line of content.split(/\r?\n/)) {
    const match = ENTRY_START.exec(line);
    if (match) {
      current = { time: entryTime(match), level: match[11], message: line.slice(match[0].length), text: line };
      entries.push(current);
    } else if (current) {
      current.text += `\n${line}`;
      current.message += `\n${line}`;
    }
  }
  // The file ends with a newline, which leaves an empty last line.
  for (const entry of entries) {
    entry.text = entry.text.replace(/\n+$/, '');
    entry.message = entry.message.replace(/\n+$/, '');
  }
  return entries;
}

// Entries from `from` to `to`, oldest first, from each day's file (by local date). Missing files are skipped.
async function readLogWindow({ from, to = new Date(), dir = LOG_DIR }) {
  const start = new Date(from);
  const end = new Date(to);
  const entries = [];
  for (let day = new Date(start.getFullYear(), start.getMonth(), start.getDate()); dayStamp(day) <= dayStamp(end);
    day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) {
    let content;
    try {
      content = await fs.promises.readFile(path.join(dir, `bot-${dayStamp(day)}.log`), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    for (const entry of parseEntries(content)) entries.push(entry);
  }
  return entries
    .filter(e => e.time >= start.getTime() && e.time <= end.getTime())
    .sort((a, b) => a.time - b.time);
}

// Keeps entries at the level (all, warn or error) and, unless healthchecks, drops healthy health checks.
function filterEntries(entries, { level = 'all', healthchecks = false } = {}) {
  const levels = LEVEL_FILTERS[level] ?? null;
  return entries.filter(e => (!levels || levels.has(e.level)) && (healthchecks || !HEALTHY_CHECK.test(e.message)));
}

// Breaks runs of three or more backticks so they can't close the code block.
function neutraliseFences(text) {
  return text.replace(/`{3,}/g, run => run.split('').join('​'));
}

// An entry with its first line shortened to "HH:MM:SS [LEVEL] text" (no date, milliseconds or offset).
function shortEntryText(text) {
  return text.replace(/^\d{4}-\d{2}-\d{2} (\d{2}:\d{2}:\d{2})\.\d{3} [+-]\d{2}:\d{2} (?=\[[A-Z]+\] )/, '$1 ');
}

// The header and entries as one message in a code block, or null if it is too long.
function buildLogMessage(header, texts) {
  const body = texts.map(neutraliseFences).join('\n');
  const message = `${header}\n\`\`\`bash\n${body}\n\`\`\``;
  return message.length <= MAX_MESSAGE_LENGTH ? message : null;
}

const SHORTENED_NOTE = '\n[entry shortened: too long for the file]';

// The start of text, at most maxBytes of UTF-8 with the note added.
function shortenToBytes(text, maxBytes) {
  const room = Math.max(0, maxBytes - Buffer.byteLength(SHORTENED_NOTE, 'utf8') - 1);
  let start = Buffer.from(text, 'utf8').subarray(0, room).toString('utf8');
  // A character split at the cut becomes U+FFFD, which may be longer than what was cut.
  while (Buffer.byteLength(start, 'utf8') > room) start = start.slice(0, -1);
  return start + SHORTENED_NOTE;
}

// The entries as file text, newest kept when over maxBytes. If the newest alone is too big, its
// start is kept. Returns { text, kept, shortened }.
function buildLogFile(texts, maxBytes = MAX_FILE_BYTES) {
  const kept = [];
  let bytes = 0;
  for (let i = texts.length - 1; i >= 0; i--) {
    const size = Buffer.byteLength(texts[i], 'utf8') + 1;
    if (bytes + size > maxBytes) break;
    kept.unshift(texts[i]);
    bytes += size;
  }
  if (!kept.length && texts.length) {
    return { text: `${shortenToBytes(texts[texts.length - 1], maxBytes)}\n`, kept: 1, shortened: true };
  }
  return { text: kept.length ? `${kept.join('\n')}\n` : '', kept: kept.length, shortened: false };
}

// The start of the oldest day still kept under LOG_RETENTION_DAYS (days), or null when all are kept.
function oldestKeptTime(now, days) {
  if (!(days > 0)) return null;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
}

// "tanglebot-logs-20261204-1530.log", in local time.
function logFileName(date) {
  const pad = n => String(n).padStart(2, '0');
  return `tanglebot-logs-${dayStamp(date).replace(/-/g, '')}-${pad(date.getHours())}${pad(date.getMinutes())}.log`;
}

module.exports = {
  MIN_WINDOW_MS,
  MAX_WINDOW_MS,
  MAX_MESSAGE_LENGTH,
  MAX_FILE_BYTES,
  parseDuration,
  windowProblem,
  formatDuration,
  parseEntries,
  readLogWindow,
  filterEntries,
  neutraliseFences,
  shortEntryText,
  buildLogMessage,
  buildLogFile,
  oldestKeptTime,
  logFileName,
};
