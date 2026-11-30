import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { migrateDataFolder } = require('../src/utils/dataLayout.js');
const { STATE_FILES } = require('../src/utils/state.js');
const { startupReason } = require('../src/utils/startupAlert.js');

// A temporary data folder. run() migrates it and returns what was logged.
function setup(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'datalayout-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const at = (...parts) => path.join(dataDir, ...parts);
  const write = (name, text, modified) => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
    if (modified) fs.utimesSync(at(name), modified, modified);
  };
  const read = (...parts) => fs.readFileSync(at(...parts), 'utf8');
  const list = (...parts) => fs.readdirSync(at(...parts)).sort();
  const run = () => {
    const lines = [];
    const mocks = ['log', 'warn'].map(method => t.mock.method(console, method, message => lines.push(message)));
    try {
      migrateDataFolder({ dataDir, exportDir: at('exports') });
    } finally {
      mocks.forEach(mock => mock.mock.restore());
    }
    return lines;
  };
  return { at, write, read, list, run };
}

const OLD = new Date('2026-01-01T00:00:00Z');
const NEW = new Date('2026-02-01T00:00:00Z');

test('every state file moves into state/, and other files stay where they are', (t) => {
  const { write, read, list, run } = setup(t);
  for (const name of STATE_FILES) write(name, name);
  const others = ['health.json', 'lfg-history.jsonl', 'startup-alert.json', 'command-log.jsonl'];
  for (const name of others) write(name, name);

  assert.equal(run().length, STATE_FILES.length);
  assert.deepEqual(list(), [...others, 'state'].sort());
  assert.deepEqual(list('state'), [...STATE_FILES].sort());
  for (const name of STATE_FILES) assert.equal(read('state', name), name);

  // Running it again does nothing.
  assert.deepEqual(run(), []);
  assert.deepEqual(list('state'), [...STATE_FILES].sort());
});

test('a new install is left empty', (t) => {
  const { list, run } = setup(t);
  assert.deepEqual(run(), []);
  assert.deepEqual(list(), []);
});

test('with a file in both places, the newer is used and the other is kept as .superseded', (t) => {
  for (const [oldPlace, newPlace, used, kept] of [[NEW, OLD, 'from data', 'from state'], [OLD, NEW, 'from state', 'from data']]) {
    const { write, read, list, run } = setup(t);
    write('stalemembers.json', 'from data', oldPlace);
    write(path.join('state', 'stalemembers.json'), 'from state', newPlace);

    assert.equal(run().filter(line => /stalemembers\.json was in two places/.test(line)).length, 1);
    assert.deepEqual(list(), ['state']);
    const [current, superseded, ...rest] = list('state');
    assert.deepEqual(rest, []);
    assert.equal(current, 'stalemembers.json');
    assert.match(superseded, /^stalemembers\.json\.\d+(_\d+)?\.superseded$/);
    assert.equal(read('state', current), used);
    assert.equal(read('state', superseded), kept);
  }
});

test('a state file that cannot be moved stops startup and stays where it was', (t) => {
  const { write, read, run } = setup(t);
  write('lfg-groups.json', 'groups');
  write('state', 'a file where the folder should be');

  assert.throws(run, (err) => {
    assert.match(err.message, /^Could not move the state file lfg-groups\.json into data\/state\/: /);
    assert.match(startupReason(err), /^a saved state file could not be moved\. /);
    return true;
  });
  assert.equal(read('lfg-groups.json'), 'groups');
});

// Both copies exist, the one in data/ is newer, and renaming it fails. With restoreFails, putting
// the set-aside file back fails too.
function newerCopyStuck(t, { restoreFails = false } = {}) {
  const fixture = setup(t);
  const { at, write } = fixture;
  write('weeklyannounce.json', 'from data', NEW);
  write(path.join('state', 'weeklyannounce.json'), 'from state', OLD);
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === at('weeklyannounce.json')) throw new Error('locked');
    if (restoreFails && from.endsWith('.superseded')) throw new Error('also locked');
    return rename(from, to);
  });
  return { ...fixture, unlock: () => mock.mock.restore() };
}

test('if the newer file cannot be moved, the current one is put back', (t) => {
  const { read, list, run, unlock } = newerCopyStuck(t);

  assert.throws(run,/^Error: Could not move the state file weeklyannounce\.json into data\/state\/: locked$/);
  assert.deepEqual(list('state'), ['weeklyannounce.json']);
  assert.equal(read('state', 'weeklyannounce.json'), 'from state');
  assert.equal(read('weeklyannounce.json'), 'from data');

  // The next start, once it can be moved, uses the newer one and keeps the other.
  unlock();
  assert.equal(run().filter(line => /using the newer one/.test(line)).length, 1);
  assert.equal(read('state', 'weeklyannounce.json'), 'from data');
  assert.equal(list('state').length, 2);
});

test('if putting it back fails too, the error names the set-aside file and both reasons', (t) => {
  const { read, list, run } = newerCopyStuck(t, { restoreFails: true });

  assert.throws(run, (err) => {
    const [kept, ...rest] = list('state');
    assert.deepEqual(rest, []);
    assert.match(kept, /\.superseded$/);
    assert.ok(err.message.startsWith('Could not move the state file weeklyannounce.json into data/state/: locked. '));
    assert.ok(err.message.includes(`is now ${kept}: also locked`));
    assert.equal(read('state', kept), 'from state');
    return true;
  });
  assert.equal(read('weeklyannounce.json'), 'from data');
});

test('exports move into one folder without overwriting, and empty old folders are removed', (t) => {
  const { write, read, list, at, run } = setup(t);
  write('stalemembers-exports/stale-members-export-2026-01-01_00-00-00.xlsx', 'old stale');
  write('quietmembers-exports/quiet-members-export-2026-01-01_00-00-00.xlsx', 'old quiet');
  write('quietmembers-exports/notes.txt', 'not an export');
  write('exports/stale-members-export-2026-01-01_00-00-00.xlsx', 'already there');

  run();
  assert.deepEqual(list('exports'), [
    'quiet-members-export-2026-01-01_00-00-00.xlsx',
    'stale-members-export-2026-01-01_00-00-00.xlsx',
    'stale-members-export-2026-01-01_00-00-00_2.xlsx',
  ]);
  assert.equal(read('exports', 'stale-members-export-2026-01-01_00-00-00.xlsx'), 'already there');
  assert.equal(read('exports', 'stale-members-export-2026-01-01_00-00-00_2.xlsx'), 'old stale');
  assert.equal(fs.existsSync(at('stalemembers-exports')), false);
  assert.deepEqual(list('quietmembers-exports'), ['notes.txt']);
});

test('an export that cannot be moved is only a warning, and state files still move', (t) => {
  const { write, read, run } = setup(t);
  write('stalemembers.json', 'state');
  write('stalemembers-exports/stale-members-export-2026-01-01_00-00-00.xlsx', 'export');
  write('exports', 'a file where the folder should be');

  const lines = run();
  assert.ok(lines.some(line => /Could not move the export stalemembers-exports\//.test(line)));
  assert.equal(read('state', 'stalemembers.json'), 'state');
  assert.equal(read('stalemembers-exports', 'stale-members-export-2026-01-01_00-00-00.xlsx'), 'export');
});

test('sharing one folder, each command only deletes its own old exports', async (t) => {
  const { at, write, list } = setup(t);
  const stale = require('../src/commands/stalemembers.js');
  const quiet = require('../src/commands/quietmembers.js');
  const names = (prefix, count) => Array.from({ length: count }, (_, i) => `${prefix}2026-01-0${i + 1}_00-00-00.xlsx`);
  const staleNames = names('stale-members-export-', 7);
  const quietNames = names('quiet-members-export-', 7);
  for (const name of [...staleNames.slice(0, 6), ...quietNames.slice(0, 6)]) write(path.join('exports', name), 'x');
  t.mock.method(console, 'log', () => {});

  await stale.saveExport(staleNames[6], Buffer.from('new'), at('exports'));
  assert.deepEqual(list('exports'), [...quietNames.slice(0, 6), ...staleNames.slice(2)]);

  await quiet.saveExport(quietNames[6], Buffer.from('new'), at('exports'));
  assert.deepEqual(list('exports'), [...quietNames.slice(2), ...staleNames.slice(2)]);
});

// Runs index.js with fake modules and returns the order of its startup steps.
async function startupOrder({ database = true, failing = null } = {}) {
  const steps = [];
  let done;
  const finished = new Promise(resolve => { done = resolve; });
  const step = (name) => () => {
    steps.push(name);
    if (name === failing) throw new Error(`${name} failed`);
    return { loaded: 0, imported: 0, restored: 0 };
  };
  const modules = {
    dotenv: { config() {} },
    './utils/fileLog': { installFileLog() {} },
    'discord.js': {
      Client: class { async login() { steps.push('login'); done(); } },
      Collection: Map,
      GatewayIntentBits: {},
      Partials: {},
    },
    './handlers/commandHandler': { loadCommands: step('commands') },
    './handlers/eventHandler': { loadEvents: step('events') },
    './utils/commandAvailability': { databaseConfigured: () => database },
    './utils/database': { runMigrations: async () => step('migrations')() },
    './utils/state': { hydrateState: async () => step('hydrate')() },
    './utils/dataLayout': { migrateDataFolder: step('move files') },
    './utils/startupAlert': { sendStartupAlert: async () => { steps.push('alert'); } },
    './utils/discordLog': { registerDiscordLog() {} },
  };
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'index.js'), 'utf8');
  vm.runInNewContext(source, {
    require: name => modules[name],
    // The real exit never returns, so the first call throws to stop startup there. main's catch
    // then calls exit again, which does nothing.
    process: {
      env: { DISCORD_BOT_TOKEN: 'x' },
      on() {},
      exit: () => {
        if (steps.includes('exit')) return;
        steps.push('exit');
        done();
        throw new Error('exit');
      },
    },
    console: { log() {}, error() {} },
  });
  await finished;
  return steps;
}

test('startup moves files after the migrations and before anything reads them', async () => {
  assert.deepEqual(await startupOrder(), ['migrations', 'move files', 'hydrate', 'commands', 'events', 'login']);
  assert.deepEqual(await startupOrder({ database: false }), ['move files', 'commands', 'events', 'login']);
});

test('a failed migration moves nothing, and a failed move loads nothing', async () => {
  assert.deepEqual(await startupOrder({ failing: 'migrations' }), ['migrations', 'alert', 'exit']);
  const moveFailed = await startupOrder({ failing: 'move files' });
  assert.deepEqual(moveFailed.slice(0, 4), ['migrations', 'move files', 'alert', 'exit']);
  assert.ok(!moveFailed.includes('hydrate') && !moveFailed.includes('login'));
});
