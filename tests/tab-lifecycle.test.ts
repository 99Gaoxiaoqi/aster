/**
 * @kind detection
 *
 * 休眠判定的八条例外，一条一条。这个文件存在的理由很具体：判定本身写错不会让任何东西崩，只会安静地
 * 掐掉一个用户正在用的页面——一个通话中的标签、一个半截没发的表单。所以每条例外单独一条测试，
 * 删掉哪一条都会红，而不是被「整体还是返回 false」盖住。
 *
 * 另外测两条配额性质：最久没用的先睡、每次最多 N 个，以及被排除的不占名额。这三条一起才是「一次 sweep」
 * 的语义，少测一条，实现就可以在没人发现的情况下把前 N 个名额发给正在出声的标签。
 *
 * 看不到的东西：真的有没有被 sleep、页面重载后用户丢没丢东西。那要 window，交给接线的人。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SWEEP_POLICY,
  clearable,
  pickForSweep,
  sleepVerdict,
  type SleepPolicy,
  type TabSignals
} from '../src/main/tab-lifecycle.js'

const NOW = 1_700_000_000_000
const MINUTE = 60_000

/**
 * 一个「本来该睡」的标签：两小时没动，rank 50（远在最近 10 个之外），八个标志全 false。
 * 所有例外测试都从它出发，于是每一个测试红的原因只可能是它自己打开的那个标志。
 */
let nextId = 1
const tab = (over: Partial<TabSignals> = {}): TabSignals => ({
  id: nextId++,
  active: false,
  pinned: false,
  agent: false,
  agentNeeds: false,
  playing: false,
  muted: false,
  capturing: false,
  asking: false,
  holdsInput: false,
  lastActiveAt: NOW - 120 * MINUTE,
  rank: 50,
  ...over
})

/** 一个确认「该睡」的基线，用来证明例外测试不是在一个永远不睡的输入上空转。 */
test('tab lifecycle: 两小时没动、不在最近十个里的标签会被睡', () => {
  const verdict = sleepVerdict(tab(), NOW, SWEEP_POLICY)
  assert.equal(verdict.sleep, true, '基线必须是可睡的，否则下面八条例外测的都是别的东西')
  assert.match(verdict.reason, /闲置 120 分钟/)
})

/**
 * 八条例外：各开一个标志，各自断言「不睡」和那句理由。
 *
 * 断言理由不只是为了可读——只断 sleep === false 时，删掉一条例外也能被另一条例外接住（比如 pinned
 * 的检查删了、active 仍然返回 false 的情况），测试就绿着而规则已经没了。所以每一条都盯自己那句话。
 */
const EXCEPTIONS: ReadonlyArray<readonly [string, Partial<TabSignals>, RegExp]> = [
  ['屏上那个', { active: true }, /正开在屏幕上/],
  ['固定的', { pinned: true }, /你固定的/],
  ['agent 正需要的', { agentNeeds: true }, /agent 正在用它/],
  ['正在出声的', { playing: true }, /正在出声/],
  ['静音的', { muted: true }, /已静音/],
  ['通话中或正被捕获的', { capturing: true }, /通话里/],
  ['正在问用户事情的', { asking: true }, /正在问你事情/],
  ['表单里有未提交输入的', { holdsInput: true }, /输入未提交/]
]

for (const [what, over, hint] of EXCEPTIONS) {
  test(`tab lifecycle: 不睡「${what}」的标签，而且说得出原因`, () => {
    const verdict = sleepVerdict(tab(over), NOW, SWEEP_POLICY)
    assert.equal(verdict.sleep, false, `${what}的标签被睡了`)
    assert.match(verdict.reason, hint, `${what}：理由不对，读到的是「${verdict.reason}」`)
  })
}

test('tab lifecycle: 八条理由互不相同，没有一条是占位符', () => {
  // 理由会直接给用户看。两条例外共用一个含糊的「正在使用」就等于没解释。
  const reasons = EXCEPTIONS.map(([, over]) => sleepVerdict(tab(over), NOW, SWEEP_POLICY).reason)
  for (const reason of reasons) {
    assert.ok(reason.trim().length >= 4, `理由太短，念不出口：${JSON.stringify(reason)}`)
    assert.doesNotMatch(reason, /^(false|true|undefined|null|\s*)$/, `理由是占位符：${JSON.stringify(reason)}`)
  }
  assert.equal(new Set(reasons).size, reasons.length, '有两条例外给了同一句话')
})

test('tab lifecycle: 闲置满 30 分钟才睡，29 分钟不睡', () => {
  // 边界取「到了就睡」：只差一分钟的标签少睡一轮没有代价，反过来提前睡一个刚切走的标签有代价。
  const exactly = sleepVerdict(tab({ lastActiveAt: NOW - 30 * MINUTE }), NOW, SWEEP_POLICY)
  assert.equal(exactly.sleep, true, '正好 30 分钟应该睡')

  const almost = sleepVerdict(tab({ lastActiveAt: NOW - 29 * MINUTE }), NOW, SWEEP_POLICY)
  assert.equal(almost.sleep, false, '29 分钟不该睡')
  assert.match(almost.reason, /还没到 30 分钟/)
})

test('tab lifecycle: 最近用过的十个一律不睡，第 11 个才轮到依据闲置时间', () => {
  // keepRecent 与 idleMs 是两条独立的规则：排名靠前时再久也不睡，排名靠后就按时间算。
  const tenth = sleepVerdict(tab({ rank: 9, lastActiveAt: NOW - 5 * 60 * MINUTE }), NOW, SWEEP_POLICY)
  assert.equal(tenth.sleep, false, '第 10 近的标签不该睡')
  assert.match(tenth.reason, /最近用过的 10 个/)

  const eleventh = sleepVerdict(tab({ rank: 10, lastActiveAt: NOW - 60 * MINUTE }), NOW, SWEEP_POLICY)
  assert.equal(eleventh.sleep, true, '第 11 近、一小时没动的标签该睡')

  // 排名靠前后但仍很新：两条规则里的任何一条都不该让它睡。
  const recentAndBusy = sleepVerdict(tab({ rank: 0, lastActiveAt: NOW - MINUTE }), NOW, SWEEP_POLICY)
  assert.equal(recentAndBusy.sleep, false)
})

test('tab lifecycle: agent 打开、你还没在用的标签按 5 分钟自己那条钟走，不看 rank', () => {
  const fresh = sleepVerdict(tab({ agent: true, rank: 0, lastActiveAt: NOW - 4 * MINUTE }), NOW, SWEEP_POLICY)
  assert.equal(fresh.sleep, false, 'agent 刚打开的标签不该睡')
  assert.match(fresh.reason, /5 分钟/)

  // rank 0 也不救它：rank 说的是「你最近用过」，而这个标签的用途是 agent 那一次任务。
  const settled = sleepVerdict(tab({ agent: true, rank: 0, lastActiveAt: NOW - 6 * MINUTE }), NOW, SWEEP_POLICY)
  assert.equal(settled.sleep, true, 'agent 留下、rank 再高、六分钟没人碰，也该睡')
  assert.match(settled.reason, /那一趟活已经结束/)
})

test('tab lifecycle: agent 此刻需要的标签，闲置多久都不睡', () => {
  const verdict = sleepVerdict(tab({ agent: true, agentNeeds: true, lastActiveAt: NOW - 300 * MINUTE }), NOW, SWEEP_POLICY)
  assert.equal(verdict.sleep, false)
  assert.match(verdict.reason, /agent 正在用它/)
})

test('tab lifecycle: 未来时间戳（时钟被改过）读作「刚用过」，不是「很旧」', () => {
  // now 比 lastActiveAt 早时 idle 是负数。按「很旧」处理会关掉一个可能正在看的标签。
  const verdict = sleepVerdict(tab({ lastActiveAt: NOW + 10 * MINUTE }), NOW, SWEEP_POLICY)
  assert.equal(verdict.sleep, false)
})

test('tab lifecycle: sweep 按最久没用的先睡排序', () => {
  const newest = tab({ id: 1, lastActiveAt: NOW - 40 * MINUTE })
  const oldest = tab({ id: 2, lastActiveAt: NOW - 200 * MINUTE })
  const middle = tab({ id: 3, lastActiveAt: NOW - 90 * MINUTE })
  // 输入顺序故意打乱：要证明排序来自 lastActiveAt，而不是数组本来的次序。
  assert.deepEqual(pickForSweep([newest, oldest, middle], NOW, SWEEP_POLICY), [2, 3, 1])
})

test('tab lifecycle: 每次最多 6 个，取的是最久没用的那 6 个', () => {
  // 九个都可睡，闲置时间 1..9 小时；最久的是 id 9。
  const tabs = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((hours) => tab({ id: hours, lastActiveAt: NOW - hours * 60 * MINUTE }))
  const picked = pickForSweep(tabs, NOW, SWEEP_POLICY)
  assert.equal(picked.length, SWEEP_POLICY.perSweep)
  assert.deepEqual(picked, [9, 8, 7, 6, 5, 4], '不是最久的那几个，或者个数不对')
})

test('tab lifecycle: 被排除的不占名额——先筛后切', () => {
  // 三个更久没动的标签，每一个都被一条例外挡住；六个可睡的应该全部拿到名额。
  const blocked = [
    tab({ id: 101, holdsInput: true, lastActiveAt: NOW - 300 * MINUTE }),
    tab({ id: 102, playing: true, lastActiveAt: NOW - 400 * MINUTE }),
    tab({ id: 103, active: true, lastActiveAt: NOW - 500 * MINUTE })
  ]
  const sleepable = [11, 12, 13, 14, 15, 16].map((id) =>
    tab({ id, lastActiveAt: NOW - (30 + id) * MINUTE })
  )
  const picked = pickForSweep([...blocked, ...sleepable], NOW, SWEEP_POLICY)
  assert.equal(picked.length, 6, '被挡住的标签占掉了名额')
  assert.deepEqual(picked, [16, 15, 14, 13, 12, 11])
  for (const id of picked) assert.ok(!blocked.some((entry) => entry.id === id), `${id} 被挡住了却还是被选中`)
})

test('tab lifecycle: 改策略就照着改——就能测出阈值不是写死的', () => {
  const shortPolicy: SleepPolicy = { ...SWEEP_POLICY, idleMs: 5 * MINUTE, perSweep: 2 }
  const ten = tab({ id: 21, lastActiveAt: NOW - 10 * MINUTE })
  const three = tab({ id: 22, lastActiveAt: NOW - 3 * MINUTE })

  assert.deepEqual(pickForSweep([ten], NOW, shortPolicy), [21], 'idleMs 传了却没生效')
  assert.deepEqual(pickForSweep([three], NOW, shortPolicy), [], '3 分钟不该在 5 分钟的阈值下睡')

  const many = [1, 2, 3, 4].map((n) => tab({ id: 30 + n, lastActiveAt: NOW - (n + 5) * 60 * MINUTE }))
  assert.equal(pickForSweep(many, NOW, shortPolicy).length, 2, 'perSweep 传了却没生效')
})

test('tab lifecycle: sweep 不改动传进来的数组', () => {
  // 排序必须排在自己的副本上：调用方可能还要按原来的次序遍历这些标签。
  const tabs = [
    tab({ id: 1, lastActiveAt: NOW - 40 * MINUTE }),
    tab({ id: 2, lastActiveAt: NOW - 200 * MINUTE })
  ]
  const before = tabs.map((entry) => entry.id)
  pickForSweep(tabs, NOW, SWEEP_POLICY)
  assert.deepEqual(tabs.map((entry) => entry.id), before, 'pickForSweep 把入参重排了')
})

test('tab lifecycle: 清可变——固定、出声、静音、agent 需要的不清；其余可清', () => {
  assert.equal(clearable(tab()), true, '一个普通背景标签应该可清')

  // 这四条是「这个页面正在被用」的证据，清和睡共用它们。
  assert.equal(clearable(tab({ pinned: true })), false, '固定的标签可清了')
  assert.equal(clearable(tab({ playing: true })), false, '正在出声的标签可清了')
  assert.equal(clearable(tab({ muted: true })), false, '已静音的标签可清了')
  assert.equal(clearable(tab({ agentNeeds: true })), false, 'agent 正在用的标签可清了')

  // 清是用户按下的动作，表单里的半截输入不拦它（拦它是 sleep 的事）。
  assert.equal(clearable(tab({ holdsInput: true })), true, '清和睡共用那四条例外，多出来的一条会让 Clear 少关东西')
})

test('tab lifecycle: 默认策略的数字', () => {
  // 数字单独钉住：30 分钟/6 个/10 个是决定，不是随便写的，改它应该改一行测试。
  assert.equal(SWEEP_POLICY.idleMs, 30 * MINUTE)
  assert.equal(SWEEP_POLICY.agentIdleMs, 5 * MINUTE)
  assert.equal(SWEEP_POLICY.perSweep, 6)
  assert.equal(SWEEP_POLICY.keepRecent, 10)
})
