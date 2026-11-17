/**
 * @kind regression
 *
 * 三件真实发生过的事，每一条断言都对应其中一件：
 *
 *   1. 技能只躺在磁盘上，模型不知道有哪些，于是从来不读——所以 `skillCatalogSection` 的测试
 *      钉的是"目录能不能直接用"，包括为空时不许写一句"暂无技能"占掉提示词。
 *   2. 对话历史只增不减，撞上服务端上限时的报错是一句 400，看着像 agent 坏了——所以裁剪的铁律
 *      （system 不丢、最近一条 user 不丢、最近一次工具结果不压）逐条有测试。
 *   3. 断言本身要能红。下面每一条都配了"为什么它有机会失败"：预算选得让"不守规矩的实现"能
 *      通过同一个输入，而不是挑一个只有守规矩才能过的宽松数字。最后一组测试直接拿两个"天真
 *      实现"跑同一批输入，证明这些断言不是空的。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  estimateTokens,
  fitToBudget,
  skillCatalogSection,
  type WireMessageLike,
} from '../src/agent/context-budget';

/**
 * 内容用可数的字符串拼：纯 ASCII 长度取 4 的倍数，估出来正好是 len/4；纯汉字估出来正好是
 * len。测试里出现的预算数字都是这么算出来的，不是抄的日志。
 */
const ascii = (chars: number, fill = 'x'): string => fill.repeat(chars);
const cjk = (chars: number): string => '中'.repeat(chars);

/** 真实的 wire 消息比接口多几个字段（tool_call_id、tool_calls），裁剪要原样带过去。 */
type WireTool = WireMessageLike & { toolCallId?: string };

const roles = (messages: readonly WireMessageLike[]): string[] => messages.map((message) => message.role);
const textOf = (messages: readonly WireMessageLike[], role: string): string[] =>
  messages.filter((message) => message.role === role).map((message) => message.content);

// ---------------------------------------------------------------- 估算口径

test('一个汉字就是一个 token', () => {
  // 4 个汉字估成 4。按 ASCII 的 4 字符 1 token 算会得到 1，差四倍——中英混排里这个偏差会累积成
  // "以为还有余量，其实已经超了"。
  assert.equal(estimateTokens('你好世界'), 4);
  assert.equal(estimateTokens(cjk(100)), 100);
});

test('ASCII 是四个字符一个 token，向上取整', () => {
  assert.equal(estimateTokens(ascii(4)), 1);
  assert.equal(estimateTokens(ascii(8)), 2);
  assert.equal(estimateTokens('abcde'), 2, '5 个字符算 2 个 token：向上取整，不四舍五入');
  assert.equal(estimateTokens(''), 0);
});

test('中英混排各按各的口径相加，不整段取一头', () => {
  // "hello " = 6 个 ASCII -> 2；"你好" = 2 个汉字 -> 2；合计 4。
  // 整段按 ASCII 算会在 2，整段按汉字算会在 8，两种错法各自偏一个方向。
  assert.equal(estimateTokens('hello 你好'), 4);
  // 空格也算字符：2 个空格 + 2 个汉字 = 0.5 + 2 向上到 3。若把空白当免费的，这里会得 2。
  assert.equal(estimateTokens('  你好'), 3);
});

test('同一段文字估两次是同一个数，长一点只会更大', () => {
  const text = '把这一页的要点写成三条，中文 English 混排，再加一点标点：好。';
  assert.equal(estimateTokens(text), estimateTokens(text), '估算里不许有随机或全局状态');
  assert.equal(estimateTokens(text), estimateTokens(`${text}`));
  assert.ok(estimateTokens(text + '再多一句') >= estimateTokens(text), '追加文字不能让估算变小');
  assert.equal(estimateTokens(cjk(50) + ascii(40)), 50 + 10);
});

// ---------------------------------------------------------------- 预算内：一条都不动

test('在预算内时原样返回，但是一份副本，dropped 是 0', () => {
  const messages: WireMessageLike[] = [
    { role: 'system', content: ascii(40) },
    { role: 'user', content: ascii(40) },
    { role: 'assistant', content: ascii(40) },
  ];
  const result = fitToBudget(messages, 1000);
  assert.deepEqual(result.messages, messages);
  assert.equal(result.dropped, 0);
  assert.notEqual(result.messages, messages, '调用方要把它交给请求体，不该和 wireHistory 共用一个数组');
  assert.match(result.note, /没有省略/);
});

test('空历史不炸，note 说清楚没有省略', () => {
  const result = fitToBudget([], 100);
  assert.deepEqual(result.messages, []);
  assert.equal(result.dropped, 0);
  assert.match(result.note, /没有省略/);
});

// ---------------------------------------------------------------- 铁律

test('system 消息在预算再紧时也留着，哪怕它夹在旧轮中间', () => {
  // 历史：开头一条 system、旧轮两三条、中间又插了一条 system（运行时追加的提醒就是这么长出来的）、
  // 最后是当前问题。预算 20，旧轮丢光了也还差 110——任何"丢到不超为止"的实现到这一步都会接着
  // 丢 system，包括中间那条。所以这条测试有机会失败：把"丢轮时跳过 system"那行删掉，它会红。
  const messages: WireMessageLike[] = [
    { role: 'system', content: ascii(40) },
    { role: 'user', content: ascii(40) },
    { role: 'assistant', content: ascii(40) },
    { role: 'system', content: cjk(20) },
    { role: 'user', content: cjk(100) },
  ];
  const result = fitToBudget(messages, 20);
  assert.deepEqual(roles(result.messages), ['system', 'system', 'user'], '两条 system 和最近一条 user 都在');
  assert.deepEqual(textOf(result.messages, 'system'), [ascii(40), cjk(20)], 'system 的内容一个字都不能改');
  assert.match(result.note, /还在超预算/, '留着 system 的代价是还在超，这一点必须说出来');
});

test('最近一条 user 消息永不丢，哪怕它自己就超预算', () => {
  const messages: WireMessageLike[] = [
    { role: 'system', content: ascii(40) },
    { role: 'user', content: '第一轮的问题' },
    { role: 'assistant', content: '第一轮的回答' },
    { role: 'user', content: cjk(500) },
  ];
  const result = fitToBudget(messages, 20);
  const users = textOf(result.messages, 'user');
  assert.deepEqual(users, [cjk(500)], '只剩最后一条 user，且它完整');
  assert.equal(textOf(result.messages, 'system').length, 1);
  assert.match(result.note, /省略了/, '丢掉第一轮要在 note 里说出来');
});

test('更早的工具结果换成一行占位，role 和别的东西都留着', () => {
  // 旧轮里一次 4000 字符的读取（1000 token），当前轮里还有一次小读取；压掉旧的那条之后总量降到
  // 75，预算 100 就够——所以这条测试真的在测"压缩先于丢弃"，不是运气好。
  const messages: WireTool[] = [
    { role: 'system', content: ascii(40) },
    { role: 'user', content: ascii(40) },
    { role: 'assistant', content: ascii(40) },
    { role: 'tool', toolCallId: 'call-1', content: ascii(4000) },
    { role: 'user', content: ascii(40) },
    { role: 'assistant', content: ascii(40) },
    { role: 'tool', toolCallId: 'call-2', content: ascii(40) },
  ];
  const result = fitToBudget(messages, 100);

  assert.equal(result.messages.length, 7, '一条都没删：压缩先于丢弃');
  assert.deepEqual(roles(result.messages), [
    'system',
    'user',
    'assistant',
    'tool',
    'user',
    'assistant',
    'tool',
  ]);
  const tool = result.messages[3];
  assert.ok(tool);
  assert.equal(tool.content.includes('\n'), false, '占位行必须是单行，多行占位会自己变成一段历史');
  assert.match(tool.content, /^\[/);
  assert.match(tool.content, /4000/, '占位行要说原来的长度，否则模型不知道缺了多少');
  assert.equal(
    (tool as unknown as { toolCallId?: string }).toolCallId,
    'call-1',
    'tool_call_id 必须跟着走：丢了它，请求本身就是非法的',
  );
  assert.equal(result.dropped, 0);
  assert.match(result.note, /1 条较早的工具结果/);
});

test('压缩不够时整轮丢弃，而不是把一轮劈成两半', () => {
  // 同一批消息，预算 40：压完还有 75，于是第一轮（user/assistant/tool 三条）整轮不再发送。
  const messages: WireTool[] = [
    { role: 'system', content: ascii(40) },
    { role: 'user', content: ascii(40) },
    { role: 'assistant', content: ascii(40) },
    { role: 'tool', toolCallId: 'call-1', content: ascii(4000) },
    { role: 'user', content: ascii(40) },
    { role: 'assistant', content: ascii(40) },
    { role: 'tool', toolCallId: 'call-2', content: ascii(40) },
  ];
  const result = fitToBudget(messages, 40);

  assert.deepEqual(
    roles(result.messages),
    ['system', 'user', 'assistant', 'tool'],
    '留下 system 和当前这一轮',
  );
  assert.equal(result.dropped, 3, '整轮三条一起走：留下孤零零的 tool 应答会让请求非法');
  assert.equal(textOf(result.messages, 'tool').length, 1, '留下的那条 tool 属于当前这一轮');
  assert.match(result.note, /3 条较早的对话/);
});

test('最近一次工具结果不被压缩：模型正要用的就是它', () => {
  const messages: WireMessageLike[] = [
    { role: 'system', content: ascii(40) },
    { role: 'user', content: ascii(40) },
    { role: 'assistant', content: ascii(40) },
    { role: 'tool', content: ascii(2000) },
    { role: 'assistant', content: ascii(40) },
    { role: 'tool', content: cjk(300) },
  ];
  const result = fitToBudget(messages, 40);
  const tools = textOf(result.messages, 'tool');
  assert.equal(tools.at(-1), cjk(300), '最近一次工具结果的正文原样保留');
  assert.match(tools[0] ?? '', /^\[/, '更早的那一条被压成占位行');
  assert.match(result.note, /还在超预算|省略了/);
});

// ---------------------------------------------------------------- 无法再丢

test('超预算但已经无可再丢时，返回原样并说「还在超」', () => {
  const messages: WireMessageLike[] = [
    { role: 'system', content: cjk(100) },
    { role: 'user', content: cjk(100) },
  ];
  const result = fitToBudget(messages, 50);
  assert.deepEqual(result.messages, messages, '没有任何东西可丢，就不许假装裁过');
  assert.equal(result.dropped, 0);
  assert.match(result.note, /没有可省略的内容/);
  assert.match(result.note, /还在超预算/);
});

test('连 system 都超出预算时，如实说超，不删 system', () => {
  const messages: WireMessageLike[] = [{ role: 'system', content: cjk(200) }];
  const result = fitToBudget(messages, 10);
  assert.deepEqual(roles(result.messages), ['system']);
  assert.equal(textOf(result.messages, 'system')[0], cjk(200));
  assert.match(result.note, /还在超预算/);
});

test('传入的数组和里面的对象都不被改动', () => {
  const messages = Object.freeze([
    Object.freeze({ role: 'system', content: ascii(40) }),
    Object.freeze({ role: 'user', content: ascii(40) }),
    Object.freeze({ role: 'tool', content: ascii(4000) }),
    Object.freeze({ role: 'user', content: ascii(40) }),
  ]);
  const snapshot = JSON.stringify(messages);
  fitToBudget(messages as readonly WireMessageLike[], 20);
  assert.equal(JSON.stringify(messages), snapshot, '裁剪不许就地改 wireHistory——调用方还在用它渲染界面');
});

test('预算是 0 或负数时不炸，只是全都超', () => {
  const messages: WireMessageLike[] = [
    { role: 'system', content: 's' },
    { role: 'user', content: 'u' },
  ];
  assert.match(fitToBudget(messages, 0).note, /还在超预算/);
  assert.match(fitToBudget(messages, -5).note, /还在超预算/);
});

// ---------------------------------------------------------------- 断言不是空的

test('这些断言有机会失败：两个天真实现在同一批输入上会红', () => {
  const messages: WireMessageLike[] = [
    { role: 'system', content: ascii(40) },
    { role: 'user', content: ascii(40) },
    { role: 'user', content: cjk(400) },
  ];
  const budget = 20;

  // 天真实现 A：从前往后丢，丢到不超为止。它会丢 system——上面"system 留着"那条会红。
  const naiveDropFront = (input: readonly WireMessageLike[], limit: number): WireMessageLike[] => {
    let from = 0;
    let total = input.reduce((sum, message) => sum + estimateTokens(message.content), 0);
    while (from < input.length && total > limit) {
      total -= estimateTokens(input[from]?.content ?? '');
      from += 1;
    }
    return input.slice(from);
  };
  const front = naiveDropFront(messages, budget);
  assert.ok(
    front.every((message) => message.role !== 'system'),
    'A 把 system 丢光了，所以「system 留着」那条测试真的会因为实现变化而红',
  );

  // 天真实现 B：留 system、其余全按长度截断（连最近一条 user 一起截）。
  // 上面"最近一条 user 永不丢"那条会红。
  const naiveTruncateTail = (input: readonly WireMessageLike[], limit: number): WireMessageLike[] =>
    input.map((message, index) =>
      index === 0 ? message : { ...message, content: message.content.slice(0, limit) },
    );
  const tail = naiveTruncateTail(messages, budget);
  assert.notEqual(tail.at(-1)?.content, cjk(400), 'B 把最后一条 user 截了，所以那条测试也不是白写的');

  // 而真正的实现在同一批输入上守住两条铁律。
  const real = fitToBudget(messages, budget);
  assert.equal(textOf(real.messages, 'system').length, 1);
  assert.deepEqual(textOf(real.messages, 'user'), [cjk(400)]);
});

// ---------------------------------------------------------------- 技能目录

test('没有技能时返回空串，不是一句「暂无技能」', () => {
  assert.equal(skillCatalogSection([]), '');
  assert.equal(skillCatalogSection([{ name: '   ', description: '空白名字' }]), '', '空白名字不算一条技能');
  // 一句"（暂无技能）"要付 token，还会让模型去调 list_skills 确认一遍——空就是什么都不说。
  assert.equal(skillCatalogSection([], 10), '');
});

test('名字加一句话描述，一行一条，能直接拼进系统提示词', () => {
  const section = skillCatalogSection([
    { name: 'deploy', description: 'Ship the site to production.' },
    { name: 'changelog' },
  ]);
  assert.equal(
    section,
    [
      'Skills saved on this computer (read one with read_skill before a task it covers):',
      '- deploy: Ship the site to production.',
      '- changelog',
    ].join('\n'),
  );
  assert.equal(section.endsWith('\n'), false, '结尾留空行会在拼接处多出一段空白');
});

test('超过上限就截断，并说清还有几个、去哪儿看', () => {
  const skills = Array.from({ length: 5 }, (_, index) => ({ name: `skill-${index}`, description: 'does one thing' }));
  const section = skillCatalogSection(skills, 3);
  const lines = section.split('\n');
  assert.equal(lines.filter((line) => line.startsWith('- ')).length, 3, '只列 maxEntries 条');
  assert.match(section, /skill-0/);
  assert.doesNotMatch(section, /skill-3/, '第四条的正文不许漏出来，否则截断没意义');
  assert.match(section, /2 more not listed/, '还有几个要说数字');
  assert.match(section, /list_skills/, '还要给出查剩下的办法，否则模型不知道下一步做什么');
});

test('默认上限是 20 条', () => {
  const skills = Array.from({ length: 30 }, (_, index) => ({ name: `s${index}` }));
  const section = skillCatalogSection(skills);
  assert.equal(section.split('\n').filter((line) => line.startsWith('- ')).length, 20);
  assert.match(section, /10 more not listed/);
});

test('描述里的换行被压平，超长被截断：目录是一行一条的索引，不是正文', () => {
  const section = skillCatalogSection([
    { name: 'multi', description: 'first line\nsecond line\t\tthird line' },
    { name: 'long', description: 'x'.repeat(400) },
  ]);
  const lines = section.split('\n');
  assert.equal(lines.length, 3, '两条技能就是两行：描述里的换行不许把目录撑开');
  assert.match(lines[1] ?? '', /^\- multi: first line second line third line$/);
  const long = lines[2] ?? '';
  assert.ok(long.length < 200, '一段 400 字的描述会把索引的体积吃回正文的量级');
  assert.ok(long.endsWith('…'), '截断要留痕迹，否则读的人以为描述就这么短');
});

test('同名技能只列一次，上限按去重之后的条数算', () => {
  const section = skillCatalogSection(
    [
      { name: 'same', description: 'first' },
      { name: 'Same', description: 'second' },
    ],
    1,
  );
  assert.equal(section.split('\n').filter((line) => line.startsWith('- ')).length, 1);
  assert.match(section, /first/);
  assert.doesNotMatch(section, /second/);
  assert.doesNotMatch(section, /more not listed/, '去重之后没有剩的，就不该说有剩下的');
});

test('maxEntries 为 0 时不要目录', () => {
  assert.equal(skillCatalogSection([{ name: 'a' }], 0), '');
});
