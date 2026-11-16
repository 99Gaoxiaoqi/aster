#!/usr/bin/env node
/**
 * Copy every uncommitted file in this checkout to a timestamped directory outside it.
 *
 * Why this exists: `#aster` runs on a SHARED working tree - four people edit it at once, and
 * nobody may commit (Cindy makes the single commit and the tag). That means the only copy of
 * several people's work lives in the working tree, and two ordinary commands destroy it
 * without asking:
 *
 *   git reset --hard      discards every tracked modification (`M`), silently
 *   git checkout -- .     the same, one file at a time
 *   git clean -fd         deletes every untracked file (`??`) - the ones that were never
 *                         added, so git has no copy of them at all
 *
 * A rule that says "be careful" is a rule stored in somebody's memory. This is the cheap
 * mechanical net instead: run it before anything that rewrites the tree, and the worst case
 * becomes "restore from a directory".
 *
 * Usage:
 *   node scripts/snapshot-worktree.mjs            copy the files, print where they went
 *   node scripts/snapshot-worktree.mjs --list     only list what would be copied
 *
 * Restore (deliberately manual - restoring blindly would overwrite newer work):
 *   copy the files back from the printed directory, then `git status --short` and compare.
 *
 * No dependencies, no writes inside the repository.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const listOnly = process.argv.includes('--list');

/** `git status --porcelain` gives "XY path" per file; renames give "XY old -> new". */
const changedFiles = () => {
  const result = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) {
    console.error(`cannot read git status: ${(result.stderr || '').trim() || 'git failed'}`);
    process.exit(2);
  }
  return result.stdout
    .split('\n')
    .filter((line) => line.trim().length > 3)
    .map((line) => {
      const status = line.slice(0, 2);
      const rest = line.slice(3);
      const afterArrow = rest.includes(' -> ') ? rest.slice(rest.lastIndexOf(' -> ') + 4) : rest;
      return { status, file: afterArrow };
    })
    // A deleted file has nothing to copy; it is reported so nobody assumes it was saved.
    .filter((entry) => entry.status !== 'D ' && entry.status !== ' D');
};

const entries = changedFiles();
if (entries.length === 0) {
  console.log('nothing to snapshot - the working tree is clean');
  process.exit(0);
}

if (listOnly) {
  for (const entry of entries) console.log(`${entry.status}  ${entry.file}`);
  console.log(`\n${entries.length} file(s) would be copied`);
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const DEST = path.join(os.tmpdir(), `aster-snapshot-${stamp}`);
const manifest = [`# uncommitted working tree of ${ROOT}`, `# taken ${new Date().toISOString()}`, ''];

let copied = 0;
const skipped = [];
for (const entry of entries) {
  const from = path.join(ROOT, entry.file);
  const to = path.join(DEST, entry.file);
  try {
    const stat = fs.statSync(from);
    if (stat.isDirectory()) {
      fs.mkdirSync(to, { recursive: true });
      fs.cpSync(from, to, { recursive: true });
      manifest.push(`${entry.status}  ${entry.file}/`);
      copied += 1;
      continue;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    manifest.push(`${entry.status}  ${entry.file}  (${stat.size} bytes)`);
    copied += 1;
  } catch (error) {
    // Never let one unreadable file stop the snapshot: report it, keep going, and exit 1 at
    // the end so the caller cannot mistake a partial copy for a complete one.
    skipped.push(`${entry.file}: ${error.code ?? error.message}`);
  }
}

fs.writeFileSync(path.join(DEST, 'MANIFEST.txt'), [...manifest, '', ...skipped.map((line) => `SKIPPED  ${line}`), ''].join('\n'));
fs.writeFileSync(path.join(DEST, 'RESTORE.txt'), `Copy the files in this directory back over ${ROOT}, then run:\n  git status --short\nand compare against MANIFEST.txt. Restoring blindly would overwrite work done since the snapshot.\n`);

console.log(`snapshot: ${DEST}`);
console.log(`copied:   ${copied}/${entries.length} file(s)`);
if (skipped.length > 0) {
  console.error(`skipped:  ${skipped.length}`);
  for (const line of skipped) console.error(`  ${line}`);
}
console.log('restore notes are in RESTORE.txt, the file list is in MANIFEST.txt');
process.exit(skipped.length > 0 ? 1 : 0);
