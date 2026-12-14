// Small shared helpers: the data files, a key lock, text, roles, env numbers, timestamps and timeouts.
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const STATE_SUBDIR = 'state'; // in DATA_DIR, for the state files
const EXPORT_DIR = path.join(DATA_DIR, 'exports');

// A missing or corrupt file reads as {}.
function readJson(filename) {
  const filePath = path.join(DATA_DIR, filename);
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.error(`[Data] Could not parse ${filename}, treating it as empty:`, err.message);
    return {};
  }
}

// Writes a temp file and renames it into place, so a crash can't leave a truncated file.
let writeCounter = 0;

function writeJson(filename, data) {
  const filePath = path.join(DATA_DIR, filename);
  console.log(`[Data] Writing data file: ${filename}`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // Unique per call, so concurrent writes don't share a temp file.
  const tempPath = `${filePath}.${process.pid}.${++writeCounter}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    fs.rmSync(tempPath, { force: true });
    throw err;
  }
}

const fileLocks = new Map(); // filename -> tail of its pending operation chain

// Runs fn after every earlier call with the same key has finished. Don't nest calls with the same
// key; they would wait on each other forever.
function withFileLock(filename, fn) {
  const previous = fileLocks.get(filename) || Promise.resolve();
  const run = previous.then(fn, fn);
  fileLocks.set(filename, run.catch(() => {}));
  return run;
}

// Cuts text to max characters, ending with "…".
function truncate(text, max) {
  if (!text) return text;
  if (max <= 0) return '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// True if member has any of roleIds. Unset (falsy) IDs are ignored.
function hasAnyRole(member, roleIds) {
  if (!member) return false;
  return roleIds.filter(Boolean).some((roleId) => member.roles?.cache?.has(roleId));
}

// An integer env var, or fallback if it's unset, blank or not a number.
function intEnv(name, fallback) {
  const value = parseInt(process.env[name] ?? '', 10);
  return Number.isNaN(value) ? fallback : value;
}

// 1234567 -> "1,234,567".
function formatNumber(n) {
  return Number(n).toLocaleString('en-US');
}

// Parses a GP amount: "300M", "10.1m", "75,000,000", "250k". With allowNegative, a leading "-" is
// accepted. Returns a whole number, or null if unreadable.
function parseGpAmount(raw, { allowNegative = false } = {}) {
  let input = String(raw ?? '').trim().toUpperCase();
  let sign = 1;
  if (allowNegative && input.startsWith('-')) {
    sign = -1;
    input = input.slice(1).trim();
  }
  // Commas only as thousands separators, so a decimal comma like "1,5m" is rejected, not read as 15m.
  if (input.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d+)?[KMBT]?$/.test(input)) return null;
  const str = input.replace(/,/g, '');
  // At most one decimal point, so typos like "1.2.3m" or "1.500.000" are rejected, not misread.
  const m = str.match(/^(\d+(?:\.\d+)?)([KMBT]?)$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (Number.isNaN(n)) return null;
  const scale = { K: 1_000, M: 1_000_000, B: 1_000_000_000, T: 1_000_000_000_000 }[m[2]] ?? 1;
  const value = Math.round(n * scale) * sign;
  return Object.is(value, -0) ? 0 : value;
}

// Resolves after ms.
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// A Discord timestamp, shown in each viewer's timezone. Styles: t, T, d, D, f, F, R.
function discordTimestamp(date, style) {
  return `<t:${Math.floor(new Date(date).getTime() / 1000)}:${style}>`;
}

// Rejects with "<label> timed out after Ns" if promise hasn't settled within ms. For calls with no
// timeout of their own, like the Wise Old Man client's.
function withTimeout(promise, label, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

module.exports = {
  DATA_DIR,
  STATE_SUBDIR,
  EXPORT_DIR,
  readJson,
  writeJson,
  withFileLock,
  truncate,
  hasAnyRole,
  intEnv,
  discordTimestamp,
  withTimeout,
  formatNumber,
  parseGpAmount,
  sleep,
};
