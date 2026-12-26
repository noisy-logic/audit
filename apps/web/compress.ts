/**
 * Runs after `vite build` (`bun run build`): writes a brotli (`.br`) and a gzip (`.gz`) copy next
 * to every text file of `dist` of at least 1 KB, at the highest levels, once. The server sends the
 * copy the browser accepts (`apps/server/src/presentation/http/routes/static.ts`); a copy that
 * would not be smaller is not written. The service worker's precache list only names the originals.
 */
import { Glob } from "bun"
import { availableParallelism } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { brotliCompress, constants, gzip } from "node:zlib"

/** The built files worth compressing, by extension. */
export const COMPRESSIBLE_FILES = new Glob("**/*.{js,mjs,css,html,svg,json,webmanifest,txt,xml}")

/** The same floor as the server's for API responses. */
export const MIN_BYTES = 1024

const brotli = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

/** The encoded copies of one file, `undefined` for one not worth keeping. */
export const encodedCopies = async (
  bytes: Uint8Array,
): Promise<{ readonly br: Uint8Array | undefined; readonly gz: Uint8Array | undefined }> => {
  if (bytes.byteLength < MIN_BYTES) return { br: undefined, gz: undefined }
  const [br, gz] = await Promise.all([
    brotli(bytes, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
        [constants.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength,
      },
    }),
    gzipAsync(bytes, { level: 9 }),
  ])
  return {
    br: br.byteLength < bytes.byteLength ? br : undefined,
    gz: gz.byteLength < bytes.byteLength ? gz : undefined,
  }
}

/** Writes the copies for every file of `dist`; returns how many files got at least one. */
export const compressDist = async (dist: string): Promise<number> => {
  const files = await Array.fromAsync(COMPRESSIBLE_FILES.scan({ cwd: dist, onlyFiles: true }))
  let next = 0
  let written = 0
  const worker = async () => {
    while (next < files.length) {
      const path = join(dist, files[next++] ?? "")
      const { br, gz } = await encodedCopies(await Bun.file(path).bytes())
      if (br !== undefined) await Bun.write(`${path}.br`, br)
      if (gz !== undefined) await Bun.write(`${path}.gz`, gz)
      if (br !== undefined || gz !== undefined) written++
    }
  }
  await Promise.all(Array.from({ length: availableParallelism() }, worker))
  return written
}

if (import.meta.main) {
  const dist = join(import.meta.dir, "dist")
  const started = performance.now()
  const written = await compressDist(dist)
  console.log(
    `compressed ${written} files (brotli, gzip) in ${Math.round(performance.now() - started)} ms`,
  )
}
