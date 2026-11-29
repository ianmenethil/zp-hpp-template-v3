/**
 * @file Fails when this template drifts from zp-hpp-template. The two differ only in the files listed in `OWN_FILES`: the v3 shop page
 * loads and calls the v3 plugin; everything else (the Worker, the tests, the result page, the styles) must stay byte-identical.
 * Usage: `pnpm run check:shared [path to a zp-hpp-template checkout]` (default `../zp-hpp-template`).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Files this template is allowed to have different from, or in addition to, zp-hpp-template. */
const OWN_FILES = new Set([
  'README.md',
  'package.json',
  'wrangler.jsonc',
  'worker-configuration.d.ts',
  'public/index.html',
  'public/js/checkout.js',
  'scripts/check-shared.mjs',
]);

const here = resolve(import.meta.dirname, '..');
const main = resolve(process.argv[2] ?? join(here, '..', 'zp-hpp-template'));

/**
 * Lists the files Git tracks in a checkout.
 * @param {string} dir The checkout.
 * @returns {Set<string>} Paths relative to the checkout.
 */
function tracked(dir) {
  return new Set(execFileSync('git', ['-C', dir, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean));
}

const ours = tracked(here);
const theirs = tracked(main);
const problems = [];
for (const file of new Set([...ours, ...theirs])) {
  if (OWN_FILES.has(file)) continue;
  if (!ours.has(file)) problems.push(`missing here: ${file}`);
  else if (!theirs.has(file)) problems.push(`only here: ${file}`);
  else if (!readFileSync(join(here, file)).equals(readFileSync(join(main, file)))) problems.push(`differs: ${file}`);
}

// checkout.js lists the plugin settings by hand, so every payment option the shared Worker returns must appear there too.
const shopPage = readFileSync(join(here, 'public/js/checkout.js'), 'utf8');
for (const [, option] of readFileSync(join(here, 'src/lib/payment-options.ts'), 'utf8').matchAll(/^\s+(\w+):/gm)) {
  if (!shopPage.includes(`launch.${option}`)) problems.push(`public/js/checkout.js does not pass ${option} to the plugin`);
}

if (problems.length > 0) {
  console.error(`Drifted from ${main}:\n${problems.map((line) => `  ${line}`).join('\n')}`);
  process.exit(1);
}
console.log(`OK: every shared file matches ${main}`);
