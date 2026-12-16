import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''

interface BatchModule {
  splitTestBatches: (
    files: string[],
    options?: { maxFilesPerBatch?: number; maxCommandChars?: number; reservedChars?: number }
  ) => string[][]
}

let cached: BatchModule | null = null
const batches = async (): Promise<BatchModule> => {
  if (cached === null) {
    const url = pathToFileURL(path.join(ROOT, 'scripts', 'lib', 'test-batches.mjs')).href
    cached = (await import(url)) as BatchModule
  }
  return cached
}

const names = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `D:\\tmp\\aster-tests-42\\tests\\test-${String(index).padStart(3, '0')}.test.js`)

test('386 files stay in order, lose none, and respect the 40-file cap', async () => {
  const files = names(386)
  const split = (await batches()).splitTestBatches(files, { maxFilesPerBatch: 40 })
  assert.equal(split.length, 10)
  assert.deepEqual(split.flat(), files, 'batching may not reorder or drop a test file')
  assert.ok(split.every((batch) => batch.length > 0 && batch.length <= 40))
})

test('a batch size of one means one batch per file', async () => {
  const files = names(37)
  const split = (await batches()).splitTestBatches(files, { maxFilesPerBatch: 1 })
  assert.equal(split.length, files.length)
  assert.deepEqual(split.flat(), files)
})

test('the command-length cap wins before the file-count cap', async () => {
  const files = names(12)
  const split = (await batches()).splitTestBatches(files, {
    maxFilesPerBatch: 40,
    maxCommandChars: 180,
    reservedChars: 60
  })
  assert.ok(split.length > 1, 'the character cap must split a short list when the paths do not fit')
  assert.deepEqual(split.flat(), files)
})

test('a single file that cannot fit is an error, not a one-file batch', async () => {
  const files = ['D:\\tmp\\a-fairly-long-test-name.test.js']
  await assert.rejects(
    async () => (await batches()).splitTestBatches(files, { maxCommandChars: 20, reservedChars: 10 }),
    /one test file does not fit/
  )
})
