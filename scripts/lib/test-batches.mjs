/**
 * Split compiled test files into command lines that Windows can actually start.
 *
 * `spawnSync` takes an argv array, but Windows still joins it into one command line. At 386 tests the
 * absolute temp paths crossed that limit and `node --test` never started (`ENAMETOOLONG`), while the
 * old runner still printed a "combined" line from the one segment that did run. Batching is a
 * correctness fix, not a performance tweak.
 *
 * The character cap is deliberately below the Windows limit: quoting, the executable path and the
 * node flags all consume room, and a cap that only works on the shortest path is another false reading.
 */

export const DEFAULT_MAX_FILES_PER_BATCH = 40
export const DEFAULT_MAX_COMMAND_CHARS = 24_000

const positiveInteger = (name, value) => {
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a whole number of 1 or more`)
  return value
}

/** A path is quoted and followed by a separator; three characters is the conservative overhead. */
const argumentCost = (argument) => argument.length + 3

/**
 * Return files in the same order, in as few batches as the two caps allow.
 *
 * `reservedChars` is the command prefix already spoken for by the executable and node's own flags.
 * A single file that cannot fit even alone is an error rather than a one-file batch that will fail in
 * `spawnSync`: the caller must see the impossible command before it prints a plan.
 */
export function splitTestBatches(files, options = {}) {
  if (!Array.isArray(files)) throw new Error('files must be an array')
  const maxFiles = positiveInteger('maxFilesPerBatch', options.maxFilesPerBatch ?? DEFAULT_MAX_FILES_PER_BATCH)
  const maxChars = positiveInteger('maxCommandChars', options.maxCommandChars ?? DEFAULT_MAX_COMMAND_CHARS)
  const reservedChars = options.reservedChars ?? 0
  if (!Number.isInteger(reservedChars) || reservedChars < 0) {
    throw new Error('reservedChars must be a whole number of 0 or more')
  }

  const batches = []
  let batch = []
  let chars = reservedChars

  const flush = () => {
    if (batch.length === 0) return
    batches.push(batch)
    batch = []
    chars = reservedChars
  }

  for (const file of files) {
    if (typeof file !== 'string' || file.length === 0) throw new Error('every test file must be a non-empty string')
    const cost = argumentCost(file)
    if (reservedChars + cost > maxChars) {
      throw new Error(`one test file does not fit the command budget: ${file}`)
    }
    if (batch.length > 0 && (batch.length >= maxFiles || chars + cost > maxChars)) flush()
    batch.push(file)
    chars += cost
  }
  flush()
  return batches
}
