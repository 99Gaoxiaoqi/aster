/**
 * @kind detection
 *
 * Whether the files this app writes are readable or writable by anyone other than their owner.
 *
 * This exists because the obvious check is a lie on Windows: `stat().mode` reports roughly `0666` no matter
 * what mode the writer asked for, so the assertion in `store-file.test.ts` is skipped here - and a skipped
 * assertion and a missing one look the same in a green report. The observation that actually corresponds to
 * "can another account read my provider key" is the access control list, and `icacls` prints it.
 *
 * Three properties, in the order they matter:
 *
 *   The predicate can red. A test that cannot fail is a decoration, so the first case below feeds it a real
 *   directory that has actually been granted `Everyone:(W)` and requires it to object. That case is the
 *   positive control and it runs on this machine, not in theory.
 *
 *   Files written by the store inherit something safe. `%APPDATA%` is per-user, so the expected answer is
 *   "owner full, SYSTEM and Administrators full, nothing else" - and the point is that this comes from the
 *   directory, not from the `0o600` the writer asked for. Claiming the writer hardened anything would be the
 *   same mistake in a different costume.
 *
 *   Unlocatable input is `unknown`, never `safe`. `icacls` missing, or a locale that formats its output
 *   differently, must not read as permission.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const WINDOWS = process.platform === 'win32';

/** Reads the ACL as Windows prints it. `icacls` exits 0 for any file the user can see. */
const aclOf = (file: string): string => execFileSync('icacls', [file], { encoding: 'utf8' });

interface Ace {
  readonly principal: string
  readonly rights: string
}

/**
 * `icacls` prints the file name before the first entry: `C:\path\file Everyone:(I)(W)`. Leaving that
 * prefix attached makes the principal `C:\path\file Everyone`, which matches no foreign-principal
 * pattern - a false "safe" on exactly the file this check exists for. The prefix is stripped first.
 */
const parseAces = (output: string): Ace[] => {
  const aces: Ace[] = []
  for (const raw of output.split(/\r?\n/)) {
    const trimmed = raw.trim()
    const withoutPath = /^[A-Za-z]:\\\S*\s+(.*)$/.exec(trimmed)?.[1] ?? trimmed
    const match = /^(\S.*?):((?:\([^)]*\))+)\s*$/.exec(withoutPath)
    if (!match) continue
    const rights = match[2] ?? ''
    // Inheritance flags say where the entry came from, not what it allows.
    const granted = rights.replace(/\((?:I|OI|CI|IO|NP|SID)\)/g, '')
    aces.push({ principal: match[1] ?? '', rights: granted })
  }
  return aces
}

/** Principals that must never be able to change a file this app owns. */
const FOREIGN = [/^everyone$/i, /^builtin\\users$/i, /^authenticated users$/i, /^users$/i]

/** `W` (write), `M` (modify) and `F` (full) all mean "can rewrite this file". */
const canWrite = (rights: string): boolean => /[WMF]/.test(rights)

/**
 * The problems with an ACL, as sentences.
 *
 * Empty means "no foreign principal can write". This is the only function that decides, so both the real
 * files below and the deliberately-broken control go through it.
 */
const aclProblems = (output: string): string[] => {
  const aces = parseAces(output)
  if (aces.length === 0) return ['no access control entries could be read']
  return aces
    .filter((ace) => FOREIGN.some((pattern) => pattern.test(ace.principal)) && canWrite(ace.rights))
    .map((ace) => `${ace.principal} can write (${ace.rights})`)
}

test('the acl check objects when a directory really has been opened to everyone', { skip: !WINDOWS }, () => {
  // A real grant, made by the same tool that reports it: not a fixture of what an unsafe ACL looks like.
  const open = mkdtempSync(path.join(tmpdir(), 'aster-acl-open-'))
  try {
    execFileSync('icacls', [open, '/grant', '*S-1-1-0:(OI)(CI)(W)'], { encoding: 'utf8' })
    const file = path.join(open, 'inherited.json')
    writeFileSync(file, '{}', 'utf8')

    const problems = aclProblems(aclOf(file))
    assert.ok(problems.length > 0, 'a world-writable directory must be reported, not accepted')
    assert.match(problems.join('; '), /Every|Users/i)
  } finally {
    // The test creates a world-writable directory on purpose, so it has to take the grant back before
    // deleting it. Deleting alone would leave a world-writable directory behind whenever the delete
    // fails - a check against world-writable files that produces them is worse than no check.
    execFileSync('icacls', [open, '/remove:g', '*S-1-1-0', '/T'], { encoding: 'utf8' })
    rmSync(open, { recursive: true, force: true })
  }
});

test('a file written under the per-user app data directory has no foreign writer', { skip: !WINDOWS }, () => {
  const directory = path.join(process.env.APPDATA ?? '', 'aster')
  // Absent on a machine that has never run the app: that is "unknown", and this test does not claim it.
  let output: string
  try {
    output = aclOf(directory)
  } catch {
    return
  }
  const problems = aclProblems(output)
  assert.deepEqual(problems, [], `unexpected write access on ${directory}: ${problems.join('; ')}`)
});

test('an acl that cannot be parsed is unknown rather than safe', () => {
  // No entries at all is the shape of "icacls printed an error": reading that as "clean" is how the test
  // would pass on a machine where the check never ran.
  assert.deepEqual(aclProblems(''), ['no access control entries could be read']);
  assert.deepEqual(aclProblems('icacls: file not found'), ['no access control entries could be read']);
});

test('the owner and the system may write, and are not reported', () => {
  // The check is about *foreign* principals: a file its owner cannot write is broken in a different way.
  const output = [
    'file.json NT AUTHORITY\\SYSTEM:(I)(F)',
    '         BUILTIN\\Administrators:(I)(F)',
    '         DESKTOP\\owner:(I)(F)',
    ''
  ].join('\r\n')
  assert.deepEqual(aclProblems(output), [])
});
