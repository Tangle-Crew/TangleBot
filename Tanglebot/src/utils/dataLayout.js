// At startup, moves files that older versions saved elsewhere in data/: the state files into
// data/state/ and the spreadsheet exports into data/exports/. Nothing is overwritten or deleted,
// apart from an old export folder once it is empty.
const fs = require('fs');
const path = require('path');
const { DATA_DIR, STATE_SUBDIR, EXPORT_DIR } = require('./common');
const { STATE_FILES } = require('./state');

const OLD_EXPORT_DIRS = ['stalemembers-exports', 'quietmembers-exports'];

// A name nothing in dir uses: name, then name with _2, _3 and so on before its extension.
function freeName(dir, name) {
  const extension = path.extname(name);
  const base = name.slice(0, name.length - extension.length);
  let candidate = name;
  for (let n = 2; fs.existsSync(path.join(dir, candidate)); n++) candidate = `${base}_${n}${extension}`;
  return candidate;
}

// Both places have the file after going back to an older version and upgrading again. The one
// modified last is used, and the other is kept beside it as *.superseded.
function moveStateFile(from, stateDir, name) {
  const to = path.join(stateDir, name);
  const aside = () => path.join(stateDir, freeName(stateDir, `${name}.${Date.now()}.superseded`));
  fs.mkdirSync(stateDir, { recursive: true });
  if (!fs.existsSync(to)) {
    fs.renameSync(from, to);
    console.log(`[Data] Moved ${name} into data/${STATE_SUBDIR}/`);
    return;
  }
  const kept = aside();
  if (fs.statSync(from).mtimeMs <= fs.statSync(to).mtimeMs) {
    fs.renameSync(from, kept);
    console.warn(`[Data] ${name} was in two places; kept data/${STATE_SUBDIR}/${name} and saved the older one as ${path.basename(kept)}`);
    return;
  }
  fs.renameSync(to, kept);
  try {
    fs.renameSync(from, to);
  } catch (err) {
    // Put the set-aside file back, so data/state/ is never left without a current one.
    try {
      fs.renameSync(kept, to);
    } catch (restoreErr) {
      throw new Error(`${err.message}. The file that was in data/${STATE_SUBDIR}/ couldn't be put back either, and is now ${path.basename(kept)}: ${restoreErr.message}`);
    }
    throw err;
  }
  console.warn(`[Data] ${name} was in two places; using the newer one and saved the other as ${path.basename(kept)}`);
}

// Throws if a file can't be moved: running without it could repeat posts or hide scheduled ones.
function moveStateFiles(dataDir) {
  for (const name of STATE_FILES) {
    const from = path.join(dataDir, name);
    if (!fs.existsSync(from)) continue;
    try {
      moveStateFile(from, path.join(dataDir, STATE_SUBDIR), name);
    } catch (err) {
      throw new Error(`Could not move the state file ${name} into data/${STATE_SUBDIR}/: ${err.message}`);
    }
  }
}

// Never throws: an export that stays behind is only a saved copy, and is tried again next start.
function moveExports(dataDir, exportDir) {
  for (const oldName of OLD_EXPORT_DIRS) {
    const oldDir = path.join(dataDir, oldName);
    try {
      if (!fs.existsSync(oldDir)) continue;
      for (const name of fs.readdirSync(oldDir)) {
        if (!name.endsWith('.xlsx')) continue;
        try {
          fs.mkdirSync(exportDir, { recursive: true });
          const saveAs = freeName(exportDir, name);
          fs.renameSync(path.join(oldDir, name), path.join(exportDir, saveAs));
          console.log(`[Data] Moved the export ${name} into data/exports/${saveAs === name ? '' : ` as ${saveAs}`}`);
        } catch (err) {
          console.warn(`[Data] Could not move the export ${oldName}/${name}: ${err.message}`);
        }
      }
      if (fs.readdirSync(oldDir).length === 0) fs.rmdirSync(oldDir);
    } catch (err) {
      console.warn(`[Data] Could not tidy the old export folder ${oldName}: ${err.message}`);
    }
  }
}

function migrateDataFolder({ dataDir = DATA_DIR, exportDir = EXPORT_DIR } = {}) {
  moveStateFiles(dataDir);
  moveExports(dataDir, exportDir);
}

module.exports = { migrateDataFolder };
