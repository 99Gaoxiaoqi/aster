/**
 * 上下文预算与技能目录。
 *
 * 为什么这两件事写在一个文件里：它们修的是同一个故障——东西在，但模型不知道。
 *
 * 一、技能只躺在磁盘上。`skills-store.ts` 能列出、能读，但没有任何一段提示词告诉模型"这台
 * 电脑上已经有这些技能"。系统提示词只说「Check list_skills」，模型得先想起来去查——那就等于
 * 没有。可行的做法是把名字+一句话描述直接写进系统提示词，用 use_skill 取正文：索引免费，
 * 正文按需。`skillCatalogSection` 就是那段索引，超长时截断并说明还有多少。
 *
 * 二、`wireHistory` 只增不减、每轮全量重发，唯一的上限是回合数。真正的失败不是慢，是服务端
 * 一句 400（超出上下文），用户看到的是"agent 突然不能用了"，而且这个错跟用户刚才说的话没有
 * 关系。所以预算要能在请求前算出来、并且裁剪得有理由。
 *
 * 不变量（改这个文件的人要保住，测试逐条钉着）：
 *   - system 消息永不丢；最近一条 user 消息永不丢；
 *   - 丢的只能是更早的中间对话；更早的工具结果先换成一行占位，不是整条删；
 *   - 什么都丢不动了，就如实说「还在超」，而不是返回一个看起来成功的更短列表。
 */

export interface WireMessageLike {
  role: string
  content: string
  /**
   * Tool-call arguments on an assistant message. They go into the request body too, so the budget
   * counts them; a history of many tool calls was otherwise under-counted by the envelope's size.
   */
  toolCalls?: ReadonlyArray<{ arguments?: string }>
}

/**
 * 估算口径（改口径必须改 `tests/context-budget.test.ts`，那里的数字钉着它）。
 *
 * 落在这个范围里的字符按 1 字 1 token 算：汉字（含扩展 A 与兼容区）、假名、谚文、CJK 标点、
 * 全角形式。理由是这几家的 BPE 词表基本上一字一 token，中英混排时按 ASCII 的 4 字符 1 token
 * 去算会把中文低估到四分之一。
 *
 * 其余字符按 4 字符 1 token 算，向上取整。为什么不调真正的分词器：分词器是每个 provider 一套
 * 词表，装进来就要跟着十几家更新，而这里要的只是"同一段文字两次算出同一个数"和一个量级内
 * 的正确性——它是用来决定丢不丢东西的，不是用来报价的。
 *
 * 已知偏低的地方：西里尔、阿拉伯、emoji 这些既不是 CJK 也不是 ASCII 的字符也按 4 字符 1
 * token 算，实际更接近 2～3。偏低的后果只是裁剪得晚一点，比偏高（把还能用的对话丢掉）好。
 * 另外 emoji 这类星平面字符在 JS 里占两个 UTF-16 单元，也就按两个单元算。
 */
const CJK_CHAR = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/g

/** 粗略 token 估算：稳定（同一段文字永远是同一个数）、单次线性、不分词表。 */
export const estimateTokens = (text: string): number => {
  if (!text) return 0
  const cjk = text.match(CJK_CHAR)?.length ?? 0
  return cjk + Math.ceil((text.length - cjk) / 4)
}

/**
 * 一轮请求最多发送的字符数，默认值对齐 Kaze 的 `MAX_TRANSCRIPT`（40k）。
 *
 * 为什么还要字符预算：上游拒绝的是字节/字符，不是这里估出来的 token。CJK 一动就是几十万字，
 * 光看 token 会让一条抄满中文的旧历史把请求体撑到中继的上限之外。两个预算同时生效，先撞到哪个
 * 就按哪个裁。
 */
export const MAX_TRANSCRIPT_CHARS = 40_000

/**
 * 一轮最多发送多少字符：`ASTER_CONTEXT_BUDGET_CHARS` 可以让更严格的中继收紧上限而不用重新构建。
 *
 * 从 `agent/index.ts` 搬来（2026-12-14 `#148`）：原来是在那里就地读 `process.env` 的 IIFE，读环境变量
 * 这件事留在调用点，判定留在这里，于是"环境变量不合法就退回默认"这一条可以被测试直接喂值。
 */
export function resolveContextBudgetChars(configured: number): number {
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : MAX_TRANSCRIPT_CHARS
}

/** 纯文本工具结果的字符上限，对齐 Kaze 的 `MAX_RESULT`（800）。结构化结果另有下面的上限。 */
export const MAX_TOOL_RESULT_CHARS = 800

/**
 * 结构化结果在**轮预算最后一道**上的上限（一轮 40,000 的 24%）。
 *
 * 800 是给"一行日志"定的，按控件清单算太小：一条节点约 137 个字符，800 只能装 5 条。
 * 9,500 只回答"这一轮还能留下多少"，不回答"下一页从哪儿开始"——后者是 session 的
 * 12,000 节点预算和 `next` 的职责。不要把这里的数字当成 page size。
 */
export const MAX_STRUCTURED_RESULT_CHARS = 9_500

/** The message a round-budget cut puts inside the result; pagination must never be implied. */
export const ROUND_BUDGET_WARNING = '本轮预算不足：结果已按结构裁剪；这不是分页，不能靠翻页补取。'

export interface FitToBudgetResult {
  messages: WireMessageLike[]
  /** 整条不再发送的消息数（被换成占位行的工具结果不算丢，内容还在，只是被压成了一行）。 */
  dropped: number
  /** 人话：丢了什么、丢完之后还在不在预算内。给人看（日志、报告），不是给模型看的。 */
  note: string
}

/**
 * 一条工具结果被换成的那一行。
 *
 * 为什么是"换内容"而不是"删消息"：OpenAI 的 wire 格式里每个 `tool_call` 必须配一条 `tool`
 * 应答，删掉中间那条会让整个请求非法——模型收到的不是"少了一段历史"，而是一条 400，正好是
 * 这个模块要避免的东西。所以占位行保留 role、id（调用方的展开逻辑会原样带过去），只把
 * 几千字的正文换成一句"这里原来有多少字"。
 */
const toolPlaceholder = (originalChars: number): string =>
  `[tool result omitted to save context: was ${originalChars} characters]`

/** 最后一个该 role 的下标；没有就是 -1（不用 `.at(-1)`，因为要的是下标不是元素）。 */
function lastIndexOfRole(messages: readonly WireMessageLike[], role: string): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === role) return index
  }
  return -1
}

interface Omission {
  compressed: number
  truncated: number
  budgetCut: number
  dropped: number
  estimated: number
  budget: number
  chars: number
  charBudget: number
}

function noteFor(omission: Omission): string {
  const size = `估算 ${omission.estimated} tokens / ${omission.chars} 字符，预算 ${omission.budget} tokens / ${omission.charBudget} 字符`
  const parts: string[] = []
  if (omission.budgetCut > 0) parts.push(`${omission.budgetCut} 条工具结果因本轮预算不足被裁剪`)
  if (omission.truncated > 0) parts.push(`${omission.truncated} 条工具结果截到 ${MAX_TOOL_RESULT_CHARS} 字符`)
  if (omission.compressed > 0) parts.push(`${omission.compressed} 条较早的工具结果（换成了占位行）`)
  if (omission.dropped > 0) parts.push(`${omission.dropped} 条较早的对话（整条不再发送）`)
  const over = omission.estimated > omission.budget || omission.chars > omission.charBudget
  if (parts.length === 0) {
    return over ? `没有可省略的内容，还在超预算：${size}。` : `没有省略：${size}。`
  }
  return `省略了 ${parts.join('、')}；${size}${over ? '，还在超预算。' : '。'}`
}

/**
 * 按预算裁剪要发出去的历史。
 *
 * 四步，顺序是有理由的，不是随便排的：
 *   1. 旧轮里的工具结果换成占位行。体积大半在这里（一次网页读取几千字），而这一轮已经用不上
 *      了；先把体积压下去，能不动对话就不动对话。
 *   2. 还活着的工具结果按自己的上限处理：纯文本截到 800 字符；结构化结果按 9,500 字符
 *      做结构裁剪。最近一次也处理：它可能是这一轮唯一的巨物，留着全文等于没有预算。
 *   3. 还超，就从最老的一轮开始整轮丢。整轮而不是半轮：半轮会把 tool 应答和它的 tool_call
 *      拆开，请求直接非法。
 *   4. 旧轮丢光了还超，说明这一轮自己就太大。这时才去压这一轮其余的工具结果，最近一次留全
 *      （已经按第 2 步的上限处理过）。
 *
 * 两个预算同时生效：token（给模型上下文）和字符（给请求体上限，默认 `MAX_TRANSCRIPT_CHARS`）。
 * 先撞到哪个就按哪个裁。四步都做完还在预算之上，就按现状返回（可能是原样），并在 note 里说
 * 「还在超」。宁可返回一个真实的超预算，也不要返回一个看起来合规、实际已经把 system 或用户
 * 刚说的话吃掉的列表。
 */
/**
 * 一条工具结果按**结构**截断：JSON 里的数组装满轮预算就停，外层补 `complete:false`、
 * `budgetExceeded:true` 和一句“本轮预算不足”。
 *
 * 分工先说死：**分页是 session 的事**（它知道 limit / refs / generation），这里只做整轮预算的
 * 最后一道。所以这里永远不写 `next`——`next` 是“还有下一页”，而“这一轮装不下”不是分页。
 * 最容易的坏法就是在这里补一个 `next`，模型会一直拉、一直失败；测试会盯住这个字段。
 *
 * 为什么不是按字符切：`slice(0, 800)` 切在 JSON 中间，模型拿到的是**不可 parse 的**片段——
 * 连前十个 ref 都拿不到，而 `observe` 的价值全在 ref 上。按结构切最坏的情况是"少给几条"，
 * 但每一条都可用。
 *
 * 返回 `null` 表示这条结果既装不下、又没有"对象 + 大数组"的形状，调用方退回按字符切。
 */
export const structureCut = (
  content: string,
  ceiling: number
): { content: string; truncated: boolean } | null => {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  // 压缩后即装得下：不是截断，只是把空白去掉。改 complete 会是谎话，所以原样返回。
  if (JSON.stringify(record).length <= ceiling) return { content: JSON.stringify(record), truncated: false }
  // 主数组 = **序列化后最长**的那个，不是条数最多的：3 条各 1 KB 比 50 条短字符串更该被裁。
  // 其余的数组按**同一个 k** 一起裁——observe 的 `lines` 与 `nodes` 是平行的，
  // 各自按预算裁会让两边条数不等，模型对着第 i 行却点到第 j 个控件。
  let primary: string | null = null
  let widest = 0
  for (const [name, value] of Object.entries(record)) {
    if (!Array.isArray(value)) continue
    const size = JSON.stringify(value).length
    if (size > widest) {
      widest = size
      primary = name
    }
  }
  if (primary === null) return null
  const field = primary
  const items = record[field] as unknown[]
  if (items.length === 0) return null
  const siblings = Object.keys(record).filter((name) => name !== field && Array.isArray(record[name]))
  const shape = (kept: unknown[]): Record<string, unknown> => {
    const shaped: Record<string, unknown> = { ...record, [field]: kept }
    // 平行的兄弟数组（observe 的 `lines` 是 `nodes` 的渲染形态）**整块丢**：它的内容可由主数组推导，
    // 按 k 裁等于为同一条信息付两遍钱——实测 79 字符/条，占一条节点成本的 36%。
    // `warnings` 也是数组，但它是人话而不是平行数据，下面单独保留并追加预算警告。
    for (const name of siblings) shaped[name] = []
    // A round-budget cut has no next page. Remove the field even when session supplied one: the
    // model must not turn "this round is full" into "ask again for the next page".
    delete shaped.next
    shaped.complete = false
    shaped.budgetExceeded = true
    const warnings = Array.isArray(record.warnings)
      ? record.warnings.filter((warning): warning is string => typeof warning === 'string')
      : []
    if (!warnings.includes(ROUND_BUDGET_WARNING)) warnings.push(ROUND_BUDGET_WARNING)
    shaped.warnings = warnings
    return shaped
  }
  const render = (k: number): string => JSON.stringify(shape(items.slice(0, k)))
  // 二分找最大的 k（1 ≤ k ≤ items.length）使整条装得下；这个规模下几次 render 就够。
  let low = 1
  let high = items.length
  let best = 0
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (render(middle).length <= ceiling) {
      best = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  if (best > 0) return { content: render(best), truncated: true }
  // 单条就超预算：把它内部的字符串截短，而不是给 0 条；0 条等于一个 ref 都不给。
  const one = [items[0]]
  const renderOne = (): string => JSON.stringify(shape(one))
  while (shortenLongestString(one[0]) && renderOne().length > ceiling) {
    // shortenLongestString 每轮把最长的那个字符串砍半，这个规模收敛得很快
  }
  const smallest = renderOne()
  // 砍到只剩 1 条还装不下，说明超预算的不是数组、而是旁边某个长字段。
  // 那就没有"保住可用 refs"可言了，交回按字符切——返回一条超预算的结果比切掉更坏。
  return smallest.length <= ceiling ? { content: smallest, truncated: true } : null
}

/** 把 `node` 里最长的字符串砍半；没有可砍的（全都 ≤ 8 字符）就返回 false。 */
const shortenLongestString = (node: unknown): boolean => {
  const spots: { path: (string | number)[]; length: number }[] = []
  const walk = (value: unknown, path: (string | number)[]): void => {
    if (typeof value === 'string') {
      spots.push({ path, length: value.length })
      return
    }
    if (Array.isArray(value)) {
      value.forEach((child, index) => walk(child, [...path, index]))
      return
    }
    if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) walk(child, [...path, key])
    }
  }
  walk(node, [])
  if (spots.length === 0) return false
  spots.sort((left, right) => right.length - left.length)
  const longest = spots[0]
  if (longest === undefined || longest.length <= 8) return false
  const current = String(readAt(node, longest.path))
  writeAt(node, longest.path, current.slice(0, Math.max(8, Math.floor(longest.length / 2))))
  return true
}

/** 按路径读一个值。数组下标与对象键在下标里都是 `string | number`，分开取才不会踩类型。 */
const readAt = (root: unknown, path: readonly (string | number)[]): unknown => {
  let cursor: unknown = root
  for (const step of path) {
    cursor = typeof step === 'number' ? (cursor as unknown[])[step] : (cursor as Record<string, unknown>)[step]
  }
  return cursor
}

const writeAt = (root: unknown, path: readonly (string | number)[], value: unknown): void => {
  const last = path[path.length - 1]
  if (last === undefined) return
  const parent = readAt(root, path.slice(0, -1))
  if (typeof last === 'number') (parent as unknown[])[last] = value
  else (parent as Record<string, unknown>)[last] = value
}
export const fitToBudget = (
  messages: readonly WireMessageLike[],
  budgetTokens: number,
  budgetChars: number = MAX_TRANSCRIPT_CHARS
): FitToBudgetResult => {
  const budget = Number.isFinite(budgetTokens) ? Math.max(0, Math.floor(budgetTokens)) : 0
  const charBudget = Number.isFinite(budgetChars) ? Math.max(0, Math.floor(budgetChars)) : MAX_TRANSCRIPT_CHARS
  /** Everything in the message that is sent as text: its content plus any tool-call arguments. */
  const wireText = (message: WireMessageLike): string =>
    message.toolCalls === undefined || message.toolCalls.length === 0
      ? message.content
      : message.content + message.toolCalls.map((call) => call.arguments ?? '').join('')
  const tokensOf = (list: readonly WireMessageLike[]): number =>
    list.reduce((sum, message) => sum + estimateTokens(wireText(message)), 0)
  const charsOf = (list: readonly WireMessageLike[]): number =>
    list.reduce((sum, message) => sum + wireText(message).length, 0)

  const beforeTokens = tokensOf(messages)
  const beforeChars = charsOf(messages)
  if (beforeTokens <= budget && beforeChars <= charBudget) {
    // 预算内一条都不动；返回新数组，因为调用方要把结果交给请求体，不该和 wireHistory 共享对象。
    return {
      messages: messages.map((message) => ({ ...message })),
      dropped: 0,
      note: noteFor({
        compressed: 0,
        truncated: 0,
        budgetCut: 0,
        dropped: 0,
        estimated: beforeTokens,
        budget,
        chars: beforeChars,
        charBudget
      })
    }
  }

  // 结构先算清楚，之后只做"压缩"、"截断"和"丢弃"三件事，不再回头改结构。
  const tailStart = lastIndexOfRole(messages, 'user') // 最近一条 user 起到末尾 = 当前这一轮，整段保留
  const newestTool = lastIndexOfRole(messages, 'tool') // 最近一次工具结果，最后才考虑压

  const out = messages.map((message) => ({ ...message }))
  const keep = messages.map(() => true)
  let compressed = 0
  let dropped = 0
  const truncatedIndexes = new Set<number>()
  const budgetCutIndexes = new Set<number>()

  const live = (): WireMessageLike[] => out.filter((_, index) => keep[index] === true)
  const liveTokens = (): number => tokensOf(live())
  const liveChars = (): number => charsOf(live())
  const fits = (): boolean => liveTokens() <= budget && liveChars() <= charBudget
  const compress = (index: number): void => {
    const message = messages[index]
    const target = out[index]
    if (message === undefined || target === undefined || message.role !== 'tool') return
    const placeholder = toolPlaceholder(message.content.length)
    if (target.content === placeholder) return
    target.content = placeholder
    // 这条已经换成占位行，不再算"截到 800 字"或"轮预算裁剪"。
    truncatedIndexes.delete(index)
    budgetCutIndexes.delete(index)
    compressed += 1
  }
  /**
   * 按工具结果自己的上限截：纯文本 800 字符，结构化 9,500 字符。
   *
   * 先试结构化：能 parse 成对象且含大数组时，保留前 k 条，结果是**合法 JSON**。
   * 这里是轮预算模式，结果带 `complete:false` + `budgetExceeded:true` + 一句警告，
   * 且**没有 `next`**；模型不会把预算不足误读成还有下一页。不是那个形状才退回按字符切——
   * 纯文本结果没有结构可依，切了至少还留着开头那句结论。
   */
  const cut = (index: number): void => {
    const message = messages[index]
    const target = out[index]
    if (message === undefined || target === undefined || message.role !== 'tool') return
    if (target.content.length <= MAX_TOOL_RESULT_CHARS) return
    // 结构化结果有自己的上限（800 是"一行日志"的尺子，装不下控件清单）；纯文本仍是 800。
    const structured = structureCut(target.content, MAX_STRUCTURED_RESULT_CHARS)
    if (structured !== null) {
      target.content = structured.content
      // 压缩后本来就装得下 ⇒ 一个字段都没少，那不是截断，别在 note 里记一笔。
      if (structured.truncated) budgetCutIndexes.add(index)
      return
    }
    // 保留开头：工具结果的开头通常是结论，去掉的是后面那段正文。
    target.content = `${target.content.slice(0, MAX_TOOL_RESULT_CHARS)}\n… [truncated ${target.content.length - MAX_TOOL_RESULT_CHARS} characters]`
    truncatedIndexes.add(index)
  }

  // 第 1 步：旧轮（当前这一轮之前）的工具结果。
  for (let index = 0; index < Math.max(tailStart, 0); index += 1) {
    if (messages[index]?.role !== 'tool' || index === newestTool) continue
    compress(index)
  }

  // 第 2 步：还活着的工具结果按自己的上限处理（文本 800 / 结构 9,500）。
  for (let index = 0; index < out.length; index += 1) {
    if (keep[index] === true) cut(index)
  }

  // 第 3 步：整轮丢旧的中间对话，最老的先丢，够用就停。
  if (!fits()) {
    const roundStarts: number[] = []
    for (let index = 0; index < Math.max(tailStart, 0); index += 1) {
      if (messages[index]?.role === 'user') roundStarts.push(index)
    }
    for (let round = 0; round < roundStarts.length; round += 1) {
      if (fits()) break
      const from = roundStarts[round] ?? 0
      const to = roundStarts[round + 1] ?? Math.max(tailStart, 0)
      for (let index = from; index < to; index += 1) {
        if (keep[index] !== true) continue
        // system 不丢，哪怕它夹在旧轮中间（一条摘要式的 system 消息不该被"轮"这个概念吃掉）。
        if (messages[index]?.role === 'system') continue
        keep[index] = false
        dropped += 1
      }
    }
  }

  // 第 4 步：这一轮太大。压它自己的工具结果，最近一次留全（已按第 2 步的上限处理）。
  if (!fits()) {
    for (let index = Math.max(tailStart, 0); index < out.length && !fits(); index += 1) {
      if (messages[index]?.role !== 'tool' || index === newestTool) continue
      compress(index)
    }
  }

  const fitted = live()
  const truncated = [...truncatedIndexes].filter((index) => keep[index] === true).length
  const budgetCut = [...budgetCutIndexes].filter((index) => keep[index] === true).length
  return {
    messages: fitted,
    dropped,
    note: noteFor({
      compressed,
      truncated,
      budgetCut,
      dropped,
      estimated: tokensOf(fitted),
      budget,
      chars: charsOf(fitted),
      charBudget
    })
  }
}

