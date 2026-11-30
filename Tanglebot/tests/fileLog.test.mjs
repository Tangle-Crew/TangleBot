import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createLogWriter } = require('../src/utils/fileLog.js');

// A value set in the shell would change what these tests keep or write. Each test file runs in its
// own process, so nothing needs restoring.
delete process.env.LOG_RETENTION_DAYS;

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filelog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('one file per day, appended to across restarts', (t) => {
  const dir = tempDir(t);
  let date = new Date(2026, 10, 29, 0, 0, 1);
  createLogWriter({ dir, now: () => date })('INFO', 'first');
  date = new Date(2026, 10, 29, 23, 59, 59);
  const write = createLogWriter({ dir, now: () => date });
  write('ERROR', 'second');
  date = new Date(2026, 10, 30, 0, 0, 0);
  write('INFO', 'third');

  assert.deepEqual(fs.readdirSync(dir).sort(), ['bot-2026-11-29.log', 'bot-2026-11-30.log']);
  const text = fs.readFileSync(path.join(dir, 'bot-2026-11-29.log'), 'utf8');
  assert.equal(
    text.replace(/ [+-]\d{2}:\d{2} \[/g, ' ['),
    '2026-11-29 00:00:01.000 [INFO] first\n2026-11-29 23:59:59.000 [ERROR] second\n',
  );
});

test('each entry has its offset from UTC', (t) => {
  // Minutes as getTimezoneOffset gives them: positive west of UTC.
  for (const [minutes, offset] of [[0, '+00:00'], [300, '-05:00'], [-330, '+05:30'], [210, '-03:30']]) {
    const dir = tempDir(t);
    const date = new Date(2026, 10, 29, 12);
    date.getTimezoneOffset = () => minutes;
    createLogWriter({ dir, now: () => date })('INFO', 'x');

    assert.equal(
      fs.readFileSync(path.join(dir, 'bot-2026-11-29.log'), 'utf8'),
      `2026-11-29 12:00:00.000 ${offset} [INFO] x\n`,
    );
  }
});

test('keeps 14 days including today and leaves other files alone', (t) => {
  const dir = tempDir(t);
  const old = ['bot-2026-02-14.log', 'bot-2026-02-15.log', 'bot-2025-12-31.log', 'notes.log'];
  for (const name of old) fs.writeFileSync(path.join(dir, name), '');
  let date = new Date(2026, 1, 28, 12);
  const write = createLogWriter({ dir, now: () => date });
  write('INFO', 'today');

  assert.deepEqual(fs.readdirSync(dir).sort(), ['bot-2026-02-15.log', 'bot-2026-02-28.log', 'notes.log']);

  // The next day drops the oldest one without a restart.
  date = new Date(2026, 2, 1, 12);
  write('INFO', 'tomorrow');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['bot-2026-02-28.log', 'bot-2026-03-01.log', 'notes.log']);
});

test('LOG_RETENTION_DAYS sets the days kept; 0 keeps all, and a bad value means 14', (t) => {
  const saved = process.env.LOG_RETENTION_DAYS;
  t.after(() => {
    if (saved === undefined) delete process.env.LOG_RETENTION_DAYS; else process.env.LOG_RETENTION_DAYS = saved;
  });
  const names = ['bot-2026-01-01.log', 'bot-2026-11-15.log', 'bot-2026-11-16.log', 'bot-2026-11-27.log', 'bot-2026-11-28.log'];
  const keptWith = (value) => {
    process.env.LOG_RETENTION_DAYS = value;
    const dir = tempDir(t);
    for (const name of names) fs.writeFileSync(path.join(dir, name), '');
    createLogWriter({ dir, now: () => new Date(2026, 10, 29, 12) })('INFO', 'x');
    return fs.readdirSync(dir).sort().filter((name) => name !== 'bot-2026-11-29.log');
  };

  assert.deepEqual(keptWith('2'), ['bot-2026-11-28.log']);
  assert.deepEqual(keptWith('0'), names);
  for (const value of ['', 'abc', '-5', '1,000', '1e9', '2days', '1.5']) {
    assert.deepEqual(keptWith(value), names.slice(2), value);
  }
  // Huge values are capped instead of producing a cutoff that deletes everything.
  for (const value of ['600000', '1000000000', '9'.repeat(400)]) assert.deepEqual(keptWith(value), names, value);

  // -1 writes and deletes nothing.
  process.env.LOG_RETENTION_DAYS = '-1';
  const dir = path.join(tempDir(t), 'logs');
  createLogWriter({ dir })('INFO', 'x');
  assert.equal(fs.existsSync(dir), false);
});

test('without prune, old files are left', (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'bot-2000-01-01.log'), '');
  createLogWriter({ dir, prune: false })('INFO', 'x');

  assert.ok(fs.existsSync(path.join(dir, 'bot-2000-01-01.log')));
});

test('an old log that cannot be deleted does not stop writing or other deletions', (t) => {
  const dir = tempDir(t);
  // A folder with a log file's name can't be removed by rmSync without recursive.
  fs.mkdirSync(path.join(dir, 'bot-2000-01-01.log'));
  fs.writeFileSync(path.join(dir, 'bot-2000-01-02.log'), '');
  const date = new Date(2026, 10, 29, 12);
  const warnings = [];
  const errors = [];
  const write = createLogWriter({
    dir,
    now: () => date,
    onError: (err) => errors.push(err),
    // Logs through the writer again, as the installed console hook does.
    onPruneError: (message) => { warnings.push(message); write('WARN', message); },
  });
  write('INFO', 'a');
  write('INFO', 'b');

  assert.deepEqual(errors, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /bot-2000-01-01\.log/);
  assert.equal(fs.existsSync(path.join(dir, 'bot-2000-01-02.log')), false);
  assert.match(fs.readFileSync(path.join(dir, 'bot-2026-11-29.log'), 'utf8'), /\] a\n[\s\S]*\[WARN\][\s\S]*\] b\n$/);
});

test('tokens in Discord interaction and webhook URLs are redacted', (t) => {
  const dir = tempDir(t);
  const write = createLogWriter({ dir, now: () => new Date(2026, 10, 29, 12) });
  write('ERROR', [
    "url: 'https://discord.com/api/v10/interactions/123/aW50.Zm9v-_x/callback',",
    "url: 'https://discord.com/api/v10/webhooks/456/SECRET2/messages/@original?wait=true'",
    'https://discord.com/api/webhooks/789/SECRET3',
    'POST /webhooks/:id/:token and /channels/123/messages',
  ].join('\n'));
  const text = fs.readFileSync(path.join(dir, 'bot-2026-11-29.log'), 'utf8');

  assert.doesNotMatch(text, /aW50|SECRET/);
  assert.match(text, /\/interactions\/123\/\[redacted\]\/callback'/);
  assert.match(text, /\/webhooks\/456\/\[redacted\]\/messages\/@original\?wait=true'/);
  assert.match(text, /\/webhooks\/789\/\[redacted\]\n/);
  assert.match(text, /POST \/webhooks\/:id\/:token and \/channels\/123\/messages/);
});

// A copy of the module, so its data folder is a temporary one.
test('installed without pruning, old logs stay and a crash is saved with its token redacted', (t) => {
  const root = tempDir(t);
  const utils = path.join(root, 'src', 'utils');
  fs.mkdirSync(utils, { recursive: true });
  for (const name of ['fileLog.js', 'common.js']) {
    fs.copyFileSync(path.join(import.meta.dirname, '..', 'src', 'utils', name), path.join(utils, name));
  }
  const logs = path.join(root, 'data', 'logs');
  fs.mkdirSync(logs, { recursive: true });
  fs.writeFileSync(path.join(logs, 'bot-2000-01-01.log'), '');

  const code = `require(${JSON.stringify(path.join(utils, 'fileLog.js'))}).installFileLog({ prune: false });
    console.log('hello');
    throw new Error('crash at /interactions/1/SECRET/callback');`;
  const result = spawnSync(process.execPath, ['-e', code], { env: { ...process.env, LOG_RETENTION_DAYS: '14' } });

  assert.equal(result.status, 1);
  const files = fs.readdirSync(logs).sort();
  assert.equal(files.length, 2);
  assert.equal(files[0], 'bot-2000-01-01.log');
  const text = fs.readFileSync(path.join(logs, files[1]), 'utf8');
  assert.match(text, /\[INFO\] hello/);
  assert.match(text, /\[FATAL\] Uncaught exception:[\s\S]*\/interactions\/1\/\[redacted\]\/callback/);
  assert.doesNotMatch(text, /\/1\/SECRET/);
});

test('a failed write is reported once and never throws', (t) => {
  const blocker = path.join(tempDir(t), 'file');
  fs.writeFileSync(blocker, '');
  const errors = [];
  const write = createLogWriter({ dir: path.join(blocker, 'logs'), onError: (err) => errors.push(err) });
  write('INFO', 'a');
  write('INFO', 'b');

  assert.equal(errors.length, 1);
});
