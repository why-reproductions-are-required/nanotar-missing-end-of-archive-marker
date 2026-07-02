// End-to-end reproduction of the downstream impact: a real package manager
// (pnpm) refuses to install a package whose tarball nanotar built without the
// end-of-archive marker, while a lenient tar tool accepts the exact same bytes.
//
// No network: pnpm installs the tarball straight from a local file into a
// throwaway store. Requires `pnpm` (and optionally `tar`) on PATH.
//
// Exit codes: 1 = bug reproduced, 0 = bug not present (fixed nanotar),
// 2 = inconclusive (missing prerequisite or an unrelated failure).
import { createTarGzip } from 'nanotar'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'

const enc = new TextEncoder()
const pkgJson = enc.encode(
  JSON.stringify({ name: 'nanotar-boundary-pkg', version: '1.0.0' }) + '\n',
)

// nanotar packs each entry as 512 (header) + content padded up to 512. Grow a
// filler file 512 bytes at a time until the whole archive lands on an exact
// 10240-byte multiple (the boundary that drops the end-of-archive marker).
const pkgEntry = 512 + Math.ceil(pkgJson.length / 512) * 512
let fillerBlocks = 1
while ((pkgEntry + 512 + fillerBlocks * 512) % 10240 !== 0) fillerBlocks++

const tgz = await createTarGzip([
  { name: 'package/package.json', data: pkgJson },
  { name: 'package/filler.bin', data: new Uint8Array(fillerBlocks * 512).fill(0x41) },
])

// Verify the built archive actually exhibits the bug before involving pnpm
// (rather than trusting the packing math above): decompress and count the
// trailing zero blocks. A fixed nanotar emits the marker; report and exit 0.
const raw = gunzipSync(Buffer.from(tgz))
let trailingZeroBlocks = 0
for (let off = raw.length - 512; off >= 0; off -= 512) {
  if (raw.subarray(off, off + 512).every((b) => b === 0)) trailingZeroBlocks++
  else break
}
console.log(
  `built tarball: raw tar = ${raw.length} bytes` +
    `${raw.length % 10240 === 0 ? ' (exact 10240 multiple)' : ''}, ` +
    `${tgz.byteLength} gz bytes, trailing zero blocks = ${trailingZeroBlocks}`,
)
if (trailingZeroBlocks >= 2) {
  console.log('\nNo failure possible: the archive already has a valid end-of-archive')
  console.log('marker (bug appears fixed in this nanotar version).')
  process.exit(0)
}

const dir = mkdtempSync(join(tmpdir(), 'nanotar-repro-'))
try {
  const tgzPath = join(dir, 'pkg.tgz')
  writeFileSync(tgzPath, tgz)

  // A lenient reader accepts the malformed archive (informational; a missing
  // or stricter tar must not abort the actual pnpm reproduction below).
  try {
    execFileSync('tar', ['-tzf', tgzPath], { stdio: 'pipe' })
    console.log('`tar -tzf`  : OK (lenient reader accepts it)')
  } catch (err) {
    console.log(`\`tar -tzf\`  : unavailable or rejected it (${err.message.split('\n')[0]})`)
  }

  // pnpm's strict extractor. Install from the local file into a fresh store so
  // no cache can mask the result. pnpm is a .cmd shim on Windows, which
  // execFile only runs through a shell.
  const consumer = join(dir, 'consumer')
  mkdirSync(consumer, { recursive: true })
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'c', version: '1.0.0' }))

  console.log(`\n$ pnpm add ${tgzPath}\n`)
  let text = ''
  let failed = false
  try {
    execFileSync('pnpm', ['add', tgzPath, '--store-dir', join(dir, 'store')], {
      cwd: consumer,
      stdio: 'pipe',
      encoding: 'utf8',
      shell: process.platform === 'win32',
    })
  } catch (err) {
    failed = true
    text = `${err.stdout ?? ''}${err.stderr ?? ''}` || err.message
    if (err.code === 'ENOENT') {
      console.error('pnpm is not on PATH; install pnpm to run this reproduction.')
      process.exit(2)
    }
  }

  const line = text.split('\n').find((l) => /ERR_PNPM_TARBALL_EXTRACT|Invalid checksum/.test(l))
  if (failed && line) {
    console.log(line.trim())
    console.log('\nREPRODUCED: pnpm rejects the marker-less tarball that `tar` accepted.')
    // Diagnose the failing offset from the error itself instead of asserting it.
    const offset = Number(/offset (\d+)/.exec(line)?.[1])
    if (offset === raw.length) {
      console.log(`(failing offset ${offset} equals the archive size: pnpm ran off the end looking for the terminator.)`)
    } else if (Number.isFinite(offset)) {
      console.log(`(note: failing offset ${offset} != archive size ${raw.length}; this may be a different malformation than the missing marker.)`)
    }
    process.exit(1)
  }
  if (failed) {
    console.error(text.trim())
    console.error('\nINCONCLUSIVE: pnpm failed, but not with the tarball-extract error; see above.')
    process.exit(2)
  }
  console.log('\nNo failure (bug appears fixed in this nanotar version).')
  process.exit(0)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
