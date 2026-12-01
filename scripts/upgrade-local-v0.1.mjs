import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const release = '81253395483df4e578fab5000e99d077613958ae';
const directory = 'migrations/core';
const git = (...args) => execFileSync('git', args, { maxBuffer: 8 * 1024 * 1024 });
const namesAt = revision => git('ls-tree', '--name-only', revision + ':' + directory)
  .toString().trim().split('\n').filter(name => name.endsWith('.sql'));
const sameNames = (a, b) => a.length === b.length && a.every((name, index) => name === b[index]);

function upgrade(state, apply) {
  const oldNames = namesAt(release + '^');
  const releaseNames = namesAt(release);
  const renames = oldNames.filter(name => !releaseNames.includes(name)).map(old => [old, old.replace('-', '_')]);
  const renamedNames = new Map(renames);
  if (!renames.length || !sameNames(oldNames.map(name => renamedNames.get(name) ?? name).sort(), releaseNames)) {
    throw new Error('The published migration inventories do not differ by the expected renames.');
  }
  for (const [old, current] of renames) {
    const original = git('show', release + '^:' + directory + '/' + old);
    if (!original.equals(git('show', release + ':' + directory + '/' + current))
        || !original.equals(readFileSync(join(directory, current)))) {
      throw new Error('Migration bytes differ for ' + current);
    }
  }

  const sqlite = join(state, 'v3', 'd1', 'miniflare-D1DatabaseObject');
  const matches = readdirSync(sqlite, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.sqlite'))
    .map(entry => join(sqlite, entry.name))
    .filter(file => {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        return db.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type='table'
          AND name IN ('d1_migrations','st_records','st_people','oa_operators')`).get().n === 4;
      } finally {
        db.close();
      }
    });
  if (matches.length !== 1) throw new Error('Expected one local Strap database with a Wrangler migration ledger.');

  const db = new DatabaseSync(matches[0], { readOnly: !apply });
  try {
    if (apply) db.exec('BEGIN IMMEDIATE');
    const names = () => db.prepare('SELECT name FROM d1_migrations ORDER BY name').all().map(row => row.name);
    const before = names();
    let message;
    if (releaseNames.every(name => before.includes(name)) && renames.every(([old]) => !before.includes(old))) {
      message = 'The v0.1.0 migration names are already recorded.';
    } else {
      if (!sameNames(before, oldNames)) throw new Error('The migration ledger does not match the complete pre-release inventory.');
      if (apply) {
        const rename = db.prepare('UPDATE d1_migrations SET name=? WHERE name=?');
        for (const [old, current] of renames) rename.run(current, old);
        if (!sameNames(names(), releaseNames)) throw new Error('The revised ledger failed readback.');
      }
      message = `${apply ? 'Updated' : 'Would update'} ${renames.length} byte-identical migration names.`;
    }
    if (apply) db.exec('COMMIT');
    console.log(message);
  } finally {
    db.close();
  }
}

const [state, flag, ...rest] = process.argv.slice(2);
if (!state || state.startsWith('-') || rest.length || (flag !== undefined && flag !== '--apply')) {
  console.error('Usage: node scripts/upgrade-local-v0.1.mjs PATH_TO_STOPPED_LOCAL_STATE [--apply]');
  process.exitCode = 1;
} else {
  try {
    upgrade(state, flag === '--apply');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
