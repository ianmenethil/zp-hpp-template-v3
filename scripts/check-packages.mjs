/**
 * @file Fails when any file this template tracks mentions `zp-hcp`, so the template stays free of the `@zp-hcp` packages: the code, tests,
 * config and lockfile. The README and the changelog may name them to explain the rule, and this script holds the word it searches for.
 * Usage: `pnpm run check:packages`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const FORBIDDEN = 'zp-hcp';
/** Files that may name it. */
const ALLOWED = new Set(['README.md', 'CHANGELOG.md', 'scripts/check-packages.mjs']);

const here = resolve(import.meta.dirname, '..');
// Tracked files and new files Git does not ignore, so a file is checked before it is committed. A tracked file deleted from disk is skipped.
const files = execFileSync('git', ['-C', here, 'ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
  .split('\n')
  .filter((file) => file !== '' && existsSync(join(here, file)));

const problems = files
  .filter((file) => !ALLOWED.has(file))
  .flatMap((file) =>
    readFileSync(join(here, file), 'utf8')
      .split('\n')
      .flatMap((line, index) => (line.includes(FORBIDDEN) ? [`${file}:${index + 1}: ${line.trim().slice(0, 100)}`] : [])),
  );

if (problems.length > 0) {
  console.error(`Files that mention ${FORBIDDEN}:\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`No file mentions ${FORBIDDEN}.`);
