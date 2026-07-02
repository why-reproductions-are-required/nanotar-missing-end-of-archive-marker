# nanotar: missing tar end-of-archive marker on a 10240-byte boundary

Minimal reproduction for a bug in [`nanotar`](https://github.com/unjs/nanotar)
`createTar` / `createTarGzip` (**v0.3.0**, latest at time of writing).

## TL;DR

A tar archive must end with an **end-of-archive marker**: two 512-byte
all-zero blocks. `createTar` produces one by rounding the packed data up to a
full 10240-byte tar "record" and leaving the slack zero-filled. But when the
packed data size is **already an exact multiple of 10240 bytes**, it adds no
slack and emits **no marker at all** (and only a single zero block when the data
is exactly 512 bytes short of a record).

Lenient readers (GNU/BSD `tar`, `gzip -t`) tolerate a missing marker, so this
stays invisible until a **strict** reader sees it. `pnpm` is strict: it reads a
header past EOF and fails with

```
ERR_PNPM_TARBALL_EXTRACT  Failed to add tarball ... :
Invalid checksum for TAR header at offset <N>. Expected 0, got NaN
```

where `<N>` equals the archive's own size (i.e. it ran off the end looking for
the terminator).

## Reproduce

```sh
npm install
node repro.mjs        # deterministic, no network — proves the bug in nanotar itself
node repro-pnpm.mjs   # end-to-end: a real `pnpm add` fails on the bytes `tar` accepts
```

`repro.mjs` output (fails on the buggy version):

```
packed size a multiple of 10240 (the bug):
  archive length      : 10240 (= 1 records)
  trailing zero blocks : 0   <-- tar requires >= 2 (end-of-archive marker)
packed size NOT a multiple of 10240 (for contrast):
  archive length      : 20480
  trailing zero blocks : 19

FAIL: archive of exactly 10240 bytes has 0 trailing zero blocks (no end-of-archive marker).
```

`repro-pnpm.mjs` output (fails on the buggy version):

```
built tarball: raw tar = 10240 bytes (= exact 10240 multiple), 198 gz bytes
`tar -tzf`  : OK (lenient reader accepts it)

$ pnpm add /tmp/nanotar-repro-XXXX/pkg.tgz

ERR_PNPM_TARBALL_EXTRACT  Failed to add tarball ... :
Invalid checksum for TAR header at offset 10240. Expected 0, got NaN

REPRODUCED: pnpm rejects the marker-less tarball that `tar` accepted.
```

> `repro-pnpm.mjs` installs the tarball from a local file (no network) into a
> throwaway store, and needs `pnpm` + `tar` on `PATH`. The failing offset
> (`10240`) equals the archive size, i.e. pnpm ran off the end looking for the
> terminator. The bug itself is also proven by `repro.mjs` with no external
> tools at all.

## Root cause

In `createTar` the output buffer is sized like this:

```js
let bufSize = 10240 * Math.trunc(tarDataSize / 10240)
if (tarDataSize % 10240) bufSize += 10240   // round up to a full record
```

When `tarDataSize % 10240 === 0`, the `if` is skipped, so `bufSize === tarDataSize`
and there is no trailing zero region to act as the end-of-archive marker.

Every tar entry is padded to a 512-byte block, so `tarDataSize` is always a
multiple of 512, i.e. `tarDataSize % 10240` is one of `{0, 512, ..., 9728}`.
Roughly **1 in 20** archives lands on `0` and is emitted without a marker (and
the `9728` case gets only a single zero block, which some strict readers also
reject).

## Suggested fix

Guarantee at least two trailing zero blocks regardless of `tarDataSize`, e.g.
always reserve a full extra record when the data is an exact multiple of 10240
(or unconditionally append the 1024-byte marker and let the record rounding
absorb it).

## Verifying the fix (unjs/nanotar#72)

The proposed fix is [unjs/nanotar#72](https://github.com/unjs/nanotar/pull/72),
included here as [`nanotar-pr-72.patch`](./nanotar-pr-72.patch). The patch
targets `src/create.ts`, but the published package ships only the built `dist/`
bundles, so `apply-fix.mjs` applies the built-output equivalent of the same
one-line change to the installed copy in `node_modules`:

```sh
npm run fix:verify   # = apply-fix.mjs + both repros; everything should pass
```

Or step by step:

```sh
node apply-fix.mjs
node repro.mjs        # PASS: end-of-archive marker present (bug is fixed).
node repro-pnpm.mjs   # pnpm add succeeds
npm ci                # restore the unpatched (buggy) nanotar
```

## Real-world impact

Hit in production by a Cloudflare-Worker registry bridge that repacks npm
tarballs with `createTarGzip`. One package's repacked content happened to sum to
exactly `5038080 = 492 × 10240` bytes, so the served `.tgz` had no marker and
every `pnpm install` of it failed with the error above, while `tar`/`gzip -t`
reported the file as fine.
