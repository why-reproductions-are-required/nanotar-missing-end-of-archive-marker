// End-to-end reproduction of the downstream impact: a real package manager
// (pnpm) refuses to install a package whose tarball nanotar built without the
// end-of-archive marker, while a lenient tar tool accepts the exact same bytes.
//
// No network: pnpm installs the tarball straight from a local file into a
// throwaway store. Requires `pnpm` and `tar` on PATH.
import { createTarGzip } from 'nanotar'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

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
const rawTarSize = pkgEntry + 512 + fillerBlocks * 512

const tgz = await createTarGzip([
  { name: 'package/package.json', data: pkgJson },
  { name: 'package/filler.bin', data: new Uint8Array(fillerBlocks * 512).fill(0x41) },
])
console.log(`built tarball: raw tar = ${rawTarSize} bytes (= exact 10240 multiple), ${tgz.byteLength} gz bytes`)

const dir = mkdtempSync(join(tmpdir(), 'nanotar-repro-'))
const tgzPath = join(dir, 'pkg.tgz')
writeFileSync(tgzPath, tgz)

// A lenient reader accepts the malformed archive...
execFileSync('tar', ['-tzf', tgzPath], { stdio: 'pipe' })
console.log('`tar -tzf`  : OK (lenient reader accepts it)')

// ...but pnpm's strict extractor rejects it. Install from the local file into a
// fresh store so no cache can mask the result.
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
  })
} catch (err) {
  failed = true
  text = `${err.stdout ?? ''}${err.stderr ?? ''}`
}

rmSync(dir, { recursive: true, force: true })

const line = text.split('\n').find((l) => /ERR_PNPM_TARBALL_EXTRACT|Invalid checksum/.test(l))
if (failed && line) {
  console.log(line.trim())
  console.log('\nREPRODUCED: pnpm rejects the marker-less tarball that `tar` accepted.')
  console.log('(the failing offset equals the archive size, i.e. pnpm ran off the end looking for the terminator.)')
  process.exit(1)
}
if (failed) {
  console.error(text.trim())
  console.error('\nUNEXPECTED failure (not the tarball-extract error); see above.')
  process.exit(2)
}
console.log('\nNo failure (bug appears fixed in this nanotar version).')
process.exit(0)
