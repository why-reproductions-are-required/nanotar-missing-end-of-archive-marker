// Applies the fix from https://github.com/unjs/nanotar/pull/72 to the
// installed nanotar package, so the repros can verify the patched behavior.
//
// The upstream patch (nanotar-pr-72.patch) targets src/create.ts, but the
// published npm package ships only the built dist/ bundles, so this script
// applies the built-output equivalent of the same one-line change to both
// bundles in node_modules. Idempotent; run `npm ci` to restore the buggy
// version.
import { readFileSync, writeFileSync } from 'node:fs'

const BUGGY = `  let bufSize = 10240 * Math.trunc(tarDataSize / 10240);
  if (tarDataSize % 10240) {
    bufSize += 10240;
  }`
const FIXED = `  const bufSize = 10240 * Math.ceil((tarDataSize + 1024) / 10240);`

for (const file of [
  'node_modules/nanotar/dist/index.mjs',
  'node_modules/nanotar/dist/index.cjs',
]) {
  const src = readFileSync(file, 'utf8')
  if (src.includes(FIXED)) {
    console.log(`${file}: already patched`)
    continue
  }
  if (!src.includes(BUGGY)) {
    console.error(`${file}: expected code not found (different nanotar version?)`)
    process.exit(1)
  }
  writeFileSync(file, src.replace(BUGGY, FIXED))
  console.log(`${file}: patched`)
}

console.log('\nnanotar patched with the unjs/nanotar#72 fix. Re-run the repros:')
console.log('  node repro.mjs        # should now PASS')
console.log('  node repro-pnpm.mjs   # pnpm add should now succeed')
