// Minimal, deterministic reproduction (no network, no other tools).
//
// nanotar's createTar sizes its output buffer by rounding the packed data up
// to a full 10240-byte tar "record"; the zero-filled slack forms the mandatory
// end-of-archive marker (two 512-byte zero blocks). But when the packed size is
// ALREADY an exact multiple of 10240, no slack is added and NO marker is
// emitted. A tar archive without that terminator is malformed: lenient readers
// (GNU/BSD tar, `gzip -t`) tolerate it, but strict ones reject it.
import { createTar } from 'nanotar'

/** Count trailing all-zero 512-byte blocks (the end-of-archive marker is >= 2). */
function trailingZeroBlocks(tar) {
  let n = 0
  for (let off = tar.length - 512; off >= 0; off -= 512) {
    if (tar.subarray(off, off + 512).every((b) => b === 0)) n++
    else break
  }
  return n
}

// nanotar packs each entry as 512 (header) + content padded up to 512. So a
// single file of exactly 19 * 512 bytes packs to 512 + 9728 = 10240 = one full
// record, landing on the boundary. Any content byte works; use a non-zero fill
// so the tail is unambiguous.
const boundary = createTar([
  { name: 'package/a.bin', data: new Uint8Array(19 * 512).fill(0x41) },
])

// A one-byte-larger file spills into a second record, so nanotar zero-fills
// the remainder of that record (19 trailing zero blocks here): a valid marker.
// Shown for contrast.
const normal = createTar([
  { name: 'package/a.bin', data: new Uint8Array(19 * 512 + 1).fill(0x41) },
])

const boundaryMarker = trailingZeroBlocks(boundary)
const normalMarker = trailingZeroBlocks(normal)

console.log(`packed size a multiple of 10240 (the bug):`)
console.log(`  archive length      : ${boundary.length} (= ${boundary.length / 10240} records)`)
console.log(`  trailing zero blocks : ${boundaryMarker}   <-- tar requires >= 2 (end-of-archive marker)`)
console.log(`packed size NOT a multiple of 10240 (for contrast):`)
console.log(`  archive length      : ${normal.length}`)
console.log(`  trailing zero blocks : ${normalMarker}`)

if (boundaryMarker >= 2) {
  console.log('\nPASS: end-of-archive marker present (bug is fixed).')
  process.exit(0)
}
console.error(
  `\nFAIL: archive of exactly ${boundary.length} bytes has ${boundaryMarker} ` +
    `trailing zero blocks (no end-of-archive marker).`,
)
process.exit(1)
