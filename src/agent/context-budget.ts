/**
 * 上下文预算与技能目录。
 *
 * 为什么这两件事写在一个文件里：它们修的是同一个故障——东西在，但模型不知道。
 *
 * 一、技能只躺在磁盘上。`skills-store.ts` 能列出、能读，但没有任何一段提示词告诉模型"这台
 * 电脑上已经有这些技能"。系统提示词只说「Check list_skills」，模型得先想起来去查——那就等于
 * 没有。Kaze 的做法是把名字+一句话描述直接写进系统提示词，用 use_skill 取正文：索引免费，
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
  dropped: number
  estimated: number
  budget: number
}

function noteFor(omission: Omission): string {
  const size = `估算 ${omission.estimated} tokens，预算 ${omission.budget} tokens`
  const parts: string[] = []
  if (omission.compressed > 0) parts.push(`${omission.compressed} 条较早的工具结果（换成了占位行）`)
  if (omission.dropped > 0) parts.push(`${omission.dropped} 条较早的对话（整条不再发送）`)
  const over = omission.estimated > omission.budget
  if (parts.length === 0) {
    return over ? `没有可省略的内容，还在超预算：${size}。` : `没有省略：${size}。`
  }
  return `省略了 ${parts.join('、')}；${size}${over ? '，还在超预算。' : '。'}`
}

/**
 * 按预算裁剪要发出去的历史。
 *
 * 三步，顺序是有理由的，不是随便排的：
 *   1. 旧轮里的工具结果换成占位行。体积大半在这里（一次网页读取几千字），而这一轮已经用不上
 *      了；先把体积压下去，能不动对话就不动对话。
 *   2. 还超，就从最老的一轮开始整轮丢。整轮而不是半轮：半轮会把 tool 应答和它的 tool_call
 *      拆开，请求直接非法。
 *   3. 旧轮丢光了还超，说明这一轮自己就太大。这时才去压这一轮的工具结果，并且最近一次永远
 *      留着——模型正要用的很可能就是它。
 *
 * 三步都做完还在预算之上，就按现状返回（可能是原样），并在 note 里说「还在超」。宁可返回一个
 * 真实的超预算，也不要返回一个看起来合规、实际已经把 system 或用户刚说的话吃掉的列表。
 */
export const fitToBudget = (
  messages: readonly WireMessageLike[],
  budgetTokens: number
): FitToBudgetResult => {
  const budget = Number.isFinite(budgetTokens) ? Math.max(0, Math.floor(budgetTokens)) : 0
  const total = (list: readonly WireMessageLike[]): number =>
    list.reduce((sum, message) => sum + estimateTokens(message.content), 0)

  const before = total(messages)
  if (before <= budget) {
    // 预算内一条都不动；返回新数组，因为调用方要把结果交给请求体，不该和 wireHistory 共享对象。
    return {
      messages: messages.map((message) => ({ ...message })),
      dropped: 0,
      note: noteFor({ compressed: 0, dropped: 0, estimated: before, budget })
    }
  }

  // 结构先算清楚，之后只做"压缩"和"丢弃"两件事，不再回头改结构。
  const tailStart = lastIndexOfRole(messages, 'user') // 最近一条 user 起到末尾 = 当前这一轮，整段保留
  const newestTool = lastIndexOfRole(messages, 'tool') // 最近一次工具结果，正文留着

  const out = messages.map((message) => ({ ...message }))
  const keep = messages.map(() => true)
  let compressed = 0
  let dropped = 0

  const live = (): WireMessageLike[] => out.filter((_, index) => keep[index] === true)
  const liveTokens = (): number => total(live())
  const compress = (index: number): void => {
    const message = messages[index]
    const target = out[index]
    if (message === undefined || target === undefined || message.role !== 'tool') return
    const placeholder = toolPlaceholder(message.content.length)
    if (target.content === placeholder) return
    target.content = placeholder
    compressed += 1
  }

  // 第 1 步：旧轮（当前这一轮之前）的工具结果。
  for (let index = 0; index < Math.max(tailStart, 0); index += 1) {
    if (messages[index]?.role !== 'tool' || index === newestTool) continue
    compress(index)
  }

  // 第 2 步：整轮丢旧的中间对话，最老的先丢，够用就停。
  if (liveTokens() > budget) {
    const roundStarts: number[] = []
    for (let index = 0; index < Math.max(tailStart, 0); index += 1) {
      if (messages[index]?.role === 'user') roundStarts.push(index)
    }
    for (let round = 0; round < roundStarts.length; round += 1) {
      if (liveTokens() <= budget) break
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

  // 第 3 步：这一轮太大。压它自己的工具结果，最近一次留全。
  if (liveTokens() > budget) {
    for (let index = Math.max(tailStart, 0); index < out.length && liveTokens() > budget; index += 1) {
      if (messages[index]?.role !== 'tool' || index === newestTool) continue
      compress(index)
    }
  }

  const fitted = live()
  return {
    messages: fitted,
    dropped,
    note: noteFor({ compressed, dropped, estimated: total(fitted), budget })
  }
}

/** 描述压成一行最多留这么多字：索引行不是正文，一段长描述会把这个索引的体积吃回来。 */
const DESCRIPTION_CAP = 120

const oneLine = (text: string | undefined): string => {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length <= DESCRIPTION_CAP ? flat : `${flat.slice(0, DESCRIPTION_CAP - 1).trimEnd()}…`
}

/**
 * 技能目录：直接拼进系统提示词的一小段。
 *
 * 为什么是系统提示词而不是一个工具：工具要被调用才有用，而"有哪些技能"是模型决定调不调用之前
 * 就得知道的信息。Kaze 也是这么做的——名字+描述进系统提示词，正文用工具按需取。
 *
 * 语言：这段进的是英文系统提示词，所以用英文；`fitToBudget` 的 note 是给人看的，用中文。
 *
 * 没有技能时返回空串，不返回"暂无技能"：提示词里每一句"暂无"都是要付 token 的废话，而且模型
 * 会去调 list_skills 确认一遍。为空就是真的什么都不该说。
 */
export const skillCatalogSection = (
  skills: ReadonlyArray<{ name: string; description?: string }>,
  maxEntries = 20
): string => {
  const limit = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : 0
  const seen = new Set<string>()
  const entries: Array<{ name: string; description: string }> = []
  for (const skill of skills) {
    const name = skill.name.trim()
    if (name === '') continue
    const key = name.toLowerCase()
    // 重名只留第一条：目录里两行同名，模型只会挑到其中一行，另一行纯属白付 token。
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({ name, description: oneLine(skill.description) })
  }
  // limit 为 0 当作"这次不要目录"：只留一句"还有 N 个没列"比空串更误导。
  if (limit === 0 || entries.length === 0) return ''

  const shown = entries.slice(0, limit)
  const lines = shown.map((entry) => (entry.description ? `- ${entry.name}: ${entry.description}` : `- ${entry.name}`))
  const rest = entries.length - shown.length
  const header = 'Skills saved on this computer (read one with read_skill before a task it covers):'
  const tail = rest > 0 ? `\n(${rest} more not listed; list_skills shows them.)` : ''
  return `${header}\n${lines.join('\n')}${tail}`
}
