// Copies console output into one log file per day in data/logs/, keeping LOG_RETENTION_DAYS days.
const fs = require('fs');
const path = require('path');
const util = require('util');
const { DATA_DIR } = require('./common');

const LOG_DIR = path.join(DATA_DIR, 'logs');
const DEFAULT_KEEP_DAYS = 14;
const MAX_KEEP_DAYS = 36500;
// The token that follows the ID in a Discord interaction or webhook URL.
const URL_TOKEN = /(\/(?:interactions|webhooks)\/\d+\/)[^/\s'"?]+/g;
// A line inside an entry that starts like a new entry; it is indented so it isn't read as one.
const ENTRY_LIKE_LINE = /\n(?=\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} [+-]\d{2}:\d{2} \[)/g;
const LOG_FILE = /^bot-(\d{4}-\d{2}-\d{2})\.log$/;
const LEVELS = { log: 'INFO', info: 'INFO', warn: 'WARN', error: 'ERROR', debug: 'DEBUG' };

const pad = (n, width = 2) => String(n).padStart(width, '0');

// Dates and times are local, so the TZ env var sets when a new day starts.
function dayStamp(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// The offset from UTC, e.g. "+00:00" or "-05:00".
function utcOffset(date) {
  const minutes = -date.getTimezoneOffset();
  const size = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${pad(Math.floor(size / 60))}:${pad(size % 60)}`;
}

function timeStamp(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)} ${utcOffset(date)}`;
}

// Days of log files to keep (LOG_RETENTION_DAYS, default 14). 0 keeps everything, -1 turns the
// log files off. Anything but a whole number from -1 up means 14. Large values are capped.
function retentionDays() {
  const value = (process.env.LOG_RETENTION_DAYS ?? '').trim();
  // Stricter than intEnv, which would read "1,000" as 1.
  if (!/^(-1|\d+)$/.test(value)) return DEFAULT_KEEP_DAYS;
  return Math.min(Number(value), MAX_KEEP_DAYS);
}

// Deletes log files dated before the days to keep, today included. Other files are left alone.
// Never throws; returns a message for each thing it could not do.
function pruneLogs(dir, now) {
  const days = retentionDays();
  if (days === 0) return [];
  const oldest = dayStamp(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1)));
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    return [`Could not check for old log files: ${err.message}`];
  }
  const failures = [];
  for (const name of names) {
    const match = LOG_FILE.exec(name);
    if (!match || match[1] >= oldest) continue;
    try {
      fs.rmSync(path.join(dir, name), { force: true });
    } catch (err) {
      failures.push(`Could not delete the old log file ${name}: ${err.message}`);
    }
  }
  return failures;
}

// Returns a function that appends one entry to the day's file, with URL tokens redacted and lines that
// look like a new entry indented. With prune,
// old files are deleted when the day changes.
function createLogWriter({
  dir = LOG_DIR, now = () => new Date(), onError = () => {}, onPruneError = () => {}, prune = true,
} = {}) {
  let currentDay = null;
  let failed = false;

  return function write(level, text) {
    // Off: nothing is written or deleted.
    if (retentionDays() === -1) return;
    const date = now();
    const day = dayStamp(date);
    let pruneFailures = [];
    try {
      if (day !== currentDay) {
        fs.mkdirSync(dir, { recursive: true });
        if (prune) pruneFailures = pruneLogs(dir, date);
        currentDay = day;
      }
      const entry = `${day} ${timeStamp(date)} [${level}] ${text.replace(URL_TOKEN, '$1[redacted]').replace(ENTRY_LIKE_LINE, '\n ')}\n`;
      // Synchronous, so lines logged just before process.exit() are kept.
      fs.appendFileSync(path.join(dir, `bot-${day}.log`), entry, 'utf8');
      failed = false;
    } catch (err) {
      // Reported once until a write works again. The next call retries the folder.
      currentDay = null;
      if (!failed) onError(err);
      failed = true;
      return;
    }
    // Only after a successful write: reporting may log through this writer again.
    pruneFailures.forEach(onPruneError);
  };
}

let installed = false;

// The console still prints as before. A failed file write never throws.
function installFileLog({ prune = true } = {}) {
  if (installed) return;
  installed = true;

  const originalError = console.error.bind(console);
  const write = createLogWriter({
    prune,
    onError: (err) => originalError('[FileLog] Could not write the log file:', err.message),
    onPruneError: (message) => console.warn(`[FileLog] ${message}`),
  });

  for (const [method, level] of Object.entries(LEVELS)) {
    const original = console[method].bind(console);
    console[method] = (...args) => {
      original(...args);
      write(level, util.format(...args));
    };
  }

  // Node prints a crash itself, not through console. This records it without changing the crash.
  process.on('uncaughtExceptionMonitor', (err) => {
    write('FATAL', util.format('Uncaught exception:', err));
  });
}

module.exports = { installFileLog, createLogWriter, LOG_DIR, retentionDays, dayStamp };
