/**
 * 一个标签什么时候可以「睡」（网页留在列表里，渲染进程让出内存），什么时候可以「清」（关掉，进「最近清理」）。
 *
 * 为什么是纯函数：判断需要的东西全在 TabSignals 里，答案是一句话。这样「谁不该被睡」可以在没有窗口、
 * 没有 Electron 的情况下逐条测；读 webContents 状态、真的去 sleep、真的去 destroy 的那一半留给接线的人。
 *
 * 写下来的三个取舍，每一个都有更省事的做法：
 *
 *   一条「不睡」的结论必须带一句人话，而不是一个 false。用户看到的就是这句话——「表单里有你输入未提交的
 *   内容」能让一个人接受这个标签没被回收，`sleep: false` 只能让写代码的人接受。理由的先后也是判断的先后：
 *   越靠前越是一眼看得出来的（在屏上、固定了、agent 在用），越靠后越需要解释（表单里的半截输入）。
 *
 *   最近用过的 N 个一律不睡，而不是只靠 idleMs 自然淘汰。刚切走的几个标签是最可能被切回来的，睡掉它们的
 *   代价（一次重载、滚动位置没了）比省下的那点内存贵，所以这条规则不随时间放宽。
 *
 *   未来的时间戳读作「不闲」。时钟被改过、会话是从另一台机器恢复的，都会让 lastActiveAt 落在 now 之后，
 *   `now - lastActiveAt` 于是是负数。按「很旧」处理会关掉一个你正在看的标签（不可挽回），按「刚用过」
 *   处理只是多留它一会儿——两种错的代价差得很远，所以选后者。
 */

/** 判断需要知道的关于一个标签的一切。没有 webContents，没有回调，没有时间以外的外部状态。 */
export interface TabSignals {
  /** 稳定身份，`pickForSweep` 返回的就是它。 */
  readonly id: number
  /** 是不是正开在某个窗口屏幕上。多个窗口各有一个，所以这是「任何窗口的屏上」而不只是当前窗口。 */
  readonly active: boolean
  /** 固定（含收藏式的固定）。 */
  readonly pinned: boolean
  /** 属于 agent：agent 打开或接管的页面。 */
  readonly agent: boolean
  /** agent 此刻需要它：持有、在里面干活、驱动它，或在等你回答。 */
  readonly agentNeeds: boolean
  /** 正在出声。 */
  readonly playing: boolean
  /** 已静音——通常是「后台放东西」的另一个说法。 */
  readonly muted: boolean
  /** 在通话里、正被捕获，或这个页面拿到过摄像头/麦克风/屏幕的授权。 */
  readonly capturing: boolean
  /** 正在问用户事情：站点权限、登录。 */
  readonly asking: boolean
  /** 表单里有用户输入且没提交。 */
  readonly holdsInput: boolean
  /** 上次被使用（显示、离开、agent 动它、创建）的时刻，ms。 */
  readonly lastActiveAt: number
  /** 最近使用排名，0 = 最近。跨窗口算，因为用户在窗口之间切来切去。 */
  readonly rank: number
}

/** 一条结论和它的理由。理由要能直接念给用户听，所以是中文句子而不是枚举。 */
export interface SleepVerdict {
  readonly sleep: boolean
  readonly reason: string
}

/** 休眠的参数。数字都在这里，判断里不写魔法值。 */
export interface SleepPolicy {
  /** 后台标签闲置这么久就睡。 */
  readonly idleMs: number
  /**
   * agent 打开、你还没怎么看过的标签：这么久没被碰过就睡，不看 rank。
   * 它当初是给那一次任务用的，任务结束了它就该让出内存。
   */
  readonly agentIdleMs: number
  /** 每次最多睡几个，免得离开很久回来时一次掐掉几十个渲染进程。 */
  readonly perSweep: number
  /** 最近用过的这么多个一律不睡。 */
  readonly keepRecent: number
}

/** 默认策略。sleep 每跑一轮拿一次时间，所以 now 是参数而不是读时钟。 */
export const SWEEP_POLICY: SleepPolicy = {
  idleMs: 30 * 60_000,
  agentIdleMs: 5 * 60_000,
  perSweep: 6,
  keepRecent: 10
}

/** 分钟数，写进理由里给人看；四舍五入，免得出现「29.9999 分钟」。 */
const minutes = (ms: number): number => Math.round(ms / 60_000)

/**
 * 与时间无关的那些「不睡」理由，按「用户有多容易自己看出来」排序。
 *
 * 返回 null 表示这一层没意见，可以继续看时间。放在一个函数里是为了让顺序只写一遍：
 * 顺序决定了哪个理由被报出来，而一个标签同时「固定 + 在出声」时，先说什么不是随便挑的。
 */
const refusal = (tab: TabSignals): string | null => {
  if (tab.active) return '这个标签正开在屏幕上'
  if (tab.pinned) return '这个标签是你固定的'
  // agent 需要的排在「出声」之前：前者是它正在干活，掐掉就是一次失败的运行，后者只是重载一下。
  if (tab.agentNeeds) return 'agent 正在用它：持有、在干活，或等你回答'
  if (tab.playing) return '这个标签正在出声'
  if (tab.muted) return '这个标签已静音，通常意味着它在后台放东西'
  if (tab.capturing) return '这个标签在通话里，或正被捕获'
  if (tab.asking) return '这个标签正在问你事情（站点权限、登录）'
  // 最后一条也是最容易漏的一条：页面上有半截输入，睡掉就永远找不回来了（Chrome 的 Memory Saver 同样规则）。
  if (tab.holdsInput) return '表单里有你输入未提交的内容'
  return null
}

/**
 * 这一个标签现在能不能睡，以及为什么。
 *
 * 八条例外先于时间：一个固定了三小时的标签仍然不睡。然后才是「最近 N 个」和「闲置够久」。
 * agent 打开、你也还没在用的标签走它自己那条钟（agentIdleMs，不看 rank），因为它的用途是那一次任务，
 * 而不是你最近用过什么。
 */
export const sleepVerdict = (tab: TabSignals, now: number, policy: SleepPolicy = SWEEP_POLICY): SleepVerdict => {
  const why = refusal(tab)
  if (why !== null) return { sleep: false, reason: why }

  const idle = now - tab.lastActiveAt

  if (tab.agent) {
    // 到这里 agentNeeds 已经是 false：agent 打开、你还没在用。它只按自己那条钟算。
    if (idle < policy.agentIdleMs) {
      return {
        sleep: false,
        reason: `agent 打开的这个标签才 ${minutes(idle)} 分钟没被碰，要到 ${minutes(policy.agentIdleMs)} 分钟才让位`
      }
    }
    return {
      sleep: true,
      reason: `agent 打开的这个标签 ${minutes(idle)} 分钟没用了，它那一趟活已经结束`
    }
  }

  if (tab.rank < policy.keepRecent) {
    return { sleep: false, reason: `这是最近用过的 ${policy.keepRecent} 个标签之一` }
  }
  if (idle < policy.idleMs) {
    return { sleep: false, reason: `才 ${minutes(idle)} 分钟没用，还没到 ${minutes(policy.idleMs)} 分钟` }
  }
  return {
    sleep: true,
    reason: `闲置 ${minutes(idle)} 分钟，超过 ${minutes(policy.idleMs)} 分钟，也不在最近 ${policy.keepRecent} 个里`
  }
}

/**
 * 这个标签能不能被「清」（关掉，进「最近清理」，⌘⇧T 能整批捞回来）。
 *
 * 只看四件事：固定、在出声、静音、agent 需要。清是用户按下的动作（菜单里的 Clear tabs），
 * 所以不替他想「表单还没提交」这件事；反过来 sleep 是背着用户做的，才需要那八条例外。
 * 两者共用这四条，因为它们是「这个页面正在被用」的证据，而与是谁发起的无关。
 */
export const clearable = (tab: TabSignals): boolean =>
  !tab.pinned && !tab.playing && !tab.muted && !tab.agentNeeds

/**
 * 这一轮该睡谁：最久没用的先，最多 perSweep 个。
 *
 * 两条性质，接线的人可以直接依赖：
 *
 *   先筛后切。名额只数「真的要睡」的那些——先取前 N 个再过滤的话，一个三小时没动但正在出声的标签
 *   会占掉一个名额，这一轮就少睡了本该睡的。
 *
 *   排序是确定的。同刻空闲的两个按 rank 再按 id 定先后，否则同一份输入在两次调用里可能给出不同答案，
 *   「每次最多 N 个」就会在边界上跳来跳去（这一轮 4 个、下一轮 5 个）。
 */
export const pickForSweep = (
  tabs: readonly TabSignals[],
  now: number,
  policy: SleepPolicy = SWEEP_POLICY
): number[] =>
  tabs
    .filter((tab) => sleepVerdict(tab, now, policy).sleep)
    .sort((a, b) => a.lastActiveAt - b.lastActiveAt || b.rank - a.rank || a.id - b.id)
    .slice(0, Math.max(0, policy.perSweep))
    .map((tab) => tab.id)
