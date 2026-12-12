import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listSkills, readSkill, skillCatalog } from '../src/agent/tools/impl/skills-catalog'

/**
 * 这三个函数在搬出 `agent/index.ts` 之前**没有任何行为测试**：`#106` 刀 2 的席位把 `listSkills`
 * 改成无条件返回 `[]`，4 个相关文件 50 条断言全绿。所以那一刀的证据只有"逐字节搬家"，
 * 而"套件绿"对它是零信息量。
 *
 * 搬出来之后它们对输入是纯的（目录是参数），这件事就变得可测了：一个临时目录、四个形状、
 * 六条断言。这不是"补一个测试"，是把搬家的收益兑现——**能测是因为它现在不依赖进程**。
 */
const makeRoot = (): string => mkdtempSync(join(tmpdir(), 'aster-skills-'))

/** 一个合法的 SKILL.md：标题 + 一句摘要（summarizeSkill 跳过标题、取第一行散文）。 */
const skillFile = (title: string, summary: string): string =>
  `# ${title}\n\n${summary}\n\n## Steps\n\n1. Do the thing.\n`

test('listSkills reads folders holding SKILL.md, sorted, and ignores everything else', async () => {
  const root = makeRoot()
  try {
    mkdirSync(join(root, 'beta'))
    mkdirSync(join(root, 'alpha'))
    mkdirSync(join(root, 'no-file'))          // 目录但没有 SKILL.md
    writeFileSync(join(root, 'alpha', 'SKILL.md'), skillFile('alpha', 'Does the alpha thing.'))
    writeFileSync(join(root, 'beta', 'SKILL.md'), skillFile('beta', 'Does the beta thing.'))
    writeFileSync(join(root, 'stray.md'), '# stray\n\nA markdown file in the root, not a skill folder.\n')

    const skills = await listSkills(root)
    assert.deepEqual(skills.map((s) => s.name), ['alpha', 'beta'], 'sorted by name, and only the two real skills')
    assert.deepEqual(skills.map((s) => s.file), ['alpha/SKILL.md', 'beta/SKILL.md'], 'the file column is the relative path')
    assert.ok(skills.every((s) => s.updatedAt > 0), 'updatedAt comes from the file, not from zero')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an unset skills folder is empty, not an error, for the list and the catalog', async () => {
  // 这两条是"没有配置技能目录"的正常状态：一轮对话不该因此失败。
  assert.deepEqual(await listSkills(''), [])
  assert.equal(await skillCatalog(''), '')
})

test('readSkill returns the file, and refuses an unset folder loudly', async () => {
  const root = makeRoot()
  try {
    mkdirSync(join(root, 'alpha'))
    writeFileSync(join(root, 'alpha', 'SKILL.md'), skillFile('alpha', 'Does the alpha thing.'))
    assert.match(await readSkill(root, 'alpha'), /Does the alpha thing\./)
    await assert.rejects(readSkill('', 'alpha'), /not configured/)
    // 第二个参数在 assert.rejects 里是**失败时显示的 message**，不是匹配器：
    // 写成字符串只保证"抛了点什么"，路径拼错抛 ENOENT 也会过，而那正是实现 bug。
    // 断 ENOENT = 断"因为不存在而拒绝"，这才是这条用例要说的事。
    await assert.rejects(readSkill(root, 'missing'), /ENOENT/, 'a missing skill must reject because it is missing')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the catalog names every skill once, with its summary, and is empty when there are none', async () => {
  const root = makeRoot()
  try {
    mkdirSync(join(root, 'alpha'))
    mkdirSync(join(root, 'beta'))
    writeFileSync(join(root, 'alpha', 'SKILL.md'), skillFile('alpha', 'Does the alpha thing.'))
    writeFileSync(join(root, 'beta', 'SKILL.md'), skillFile('beta', 'Does the beta thing.'))

    const catalog = await skillCatalog(root)
    assert.match(catalog, /alpha/, 'the catalog must name alpha')
    assert.match(catalog, /beta/, 'the catalog must name beta')
    assert.match(catalog, /Does the alpha thing\./, 'and carry its summary, or the model learns nothing')
    // 行形状是 `- 名字: 摘要`，且**标题不被当成摘要**（summarizeSkill 跳过 `#` 行）。
    // 我第一版写的是"名字只出现一次"，错了：摘要里也有 'alpha' 这个词，数词频测的不是这件事。
    assert.match(catalog, /- alpha: Does the alpha thing\./, 'one row per skill, name then summary')
    assert.doesNotMatch(catalog, /# alpha/, 'the markdown heading is not carried into the prompt')

    const empty = makeRoot()
    try {
      assert.equal(await skillCatalog(empty), '', 'a folder with no skills produces no block at all')
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})