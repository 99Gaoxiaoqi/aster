/**
 * store 文件的读写地基：读坏了不能吃掉用户的字节，写一半不能落在真文件名上。
 *
 * 为什么单独一层，而不是让每个 store 各写一遍 try/catch：现状的写法是
 *
 *     try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return 默认值 }
 *
 * 解析失败就静默返回默认值，**下一次写入把原文件整个覆盖**。用户的书签、设置、空间在一次坏写入之后
 * 就没了，而且没有任何副本、没有任何提示。这不是理论风险：`readJsonFile` 之前，几个 store 就是这么
 * 丢数据的。所以坏文件要**先留副本**，而且这个副本的路径必须能到调用方手里。
 *
 * 这一层是纯 Node（`node:fs`），不 require electron：文件层的正确性应该能在测试里用临时目录验证，
 * 不需要起 Electron，也不该被 IPC 的接线顺序绑住。
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync
} from 'node:fs'
import { dirname } from 'node:path'

/**
 * 这一层碰过的所有系统调用，可注入。
 *
 * 注入不是为了「解耦」，是为了**测试那两个看不见的分支**：rename 第一次失败（Windows 上杀毒软件
 * 短暂占用文件）、rename 永远失败（目标是同名目录）。这两种情况在真机上很难复现，但没有测试就等于
 * 没写。
 */
export interface StoreFileOps {
  exists: (file: string) => boolean
  /** 读原始字节，不做任何解码：备份必须是原文，不是我们重新序列化出来的东西。 */
  readBytes: (file: string) => Buffer
  /** 写入并 fsync，`mode` 为 undefined 时用系统默认。 */
  writeBytes: (file: string, bytes: Buffer, mode: number | undefined) => void
  rename: (from: string, to: string) => void
  remove: (file: string) => void
  mkdir: (dir: string) => void
  /** 现有文件的权限位；没有文件时 null。用来避免把 0600 的设置文件写宽。 */
  mode: (file: string) => number | null
  now: () => number
  sleep: (ms: number) => void
}

export const nodeStoreFileOps: StoreFileOps = {
  exists: (file) => existsSync(file),
  readBytes: (file) => readFileSync(file),
  writeBytes: (file, bytes, mode) => {
    const fd = openSync(file, 'w', mode)
    try {
      writeSync(fd, bytes)
      // fsync 是原子写的一半：临时文件的意义是「崩溃不会留下半截的目标文件」，而只有字节真的落到
      // 磁盘上，rename 才换得动一个完整的东西。少了这一步，断电后 rename 过的文件可能是空的。
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  },
  rename: (from, to) => renameSync(from, to),
  remove: (file) => {
    if (existsSync(file)) unlinkSync(file)
  },
  mkdir: (dir) => mkdirSync(dir, { recursive: true }),
  mode: (file) => {
    try {
      return statSync(file).mode & 0o777
    } catch {
      return null
    }
  },
  now: () => Date.now(),
  sleep: (ms) => {
    // 同步睡：调用方是 store 的构造函数/写入路径，这里让出线程只会让第二个读者在第一个还没收尾时进来。
    const shared = new Int32Array(new SharedArrayBuffer(4))
    Atomics.wait(shared, 0, 0, ms)
  }
}

/** 坏的备份长什么样，调用方拿它去提示用户（「你的书签读不出来，原文件在 X」）。 */
export interface CorruptFile {
  /** 读不出来的那个文件。 */
  file: string
  /** 副本的路径；复制本身失败时为 null（此时 reason 说明原因）。 */
  backup: string | null
  /** 为什么判它坏：JSON 语法错，或校验器拒绝。 */
  reason: string
}

/**
 * 读的三种结果。
 *
 * `missing` 和 `recovered` 必须能分开：前者「你从来没存过」，后者「你存过，但读不出来，副本在这」。
 * 把两者都答成默认值，正是下一次写入清空用户数据的那个 bug。
 */
export type JsonFileRead<T> =
  | { ok: 'missing'; value: T }
  | { ok: 'read'; value: T }
  | { ok: 'recovered'; value: T; file: string; backup: string | null; reason: string }

export interface ReadJsonOptions {
  /** 测试注入用。 */
  ops?: Partial<StoreFileOps>
  /**
   * 坏文件副本的落点。
   *
   * 默认是 `<file>.corrupt-<时间戳>`：每次坏读留一个新的副本，适合"读到坏文件是一次事故"的场景。
   * 反之，被**每次启动**都重读的文件（工具栏的钉子就是这种）应该传固定名字并把 `keepFirst` 打开：
   * 否则同一个坏文件会在每次启动时又产出一份副本，副本数随启动次数增长，而内容永远是同一份坏字节。
   * 已存在时不再写，`backup` 仍指向那份已存在的副本，调用方照样能报出"副本在哪"。
   */
  backup?: { path: string; keepFirst: boolean }
  /**
   * 坏文件的回调。返回值里已经带了 `backup` 和 `reason`，这个回调是给「必须当场发出声音」的调用方
   * （启动时弹一条提示、写进日志），**两种情况都不会静默**。
   */
  onCorrupt?: (corrupt: CorruptFile) => void
}

export interface WriteJsonOptions {
  ops?: Partial<StoreFileOps>
  /** 缩进，默认 2（和这些文件一直以来的样子一致，diff 才看得懂）。 */
  indent?: number
}

const opsOf = (injected: Partial<StoreFileOps> | undefined): StoreFileOps => ({ ...nodeStoreFileOps, ...injected })

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * 人可读、可排序、**同一毫秒不撞名**的时间戳。
 *
 * 精确到毫秒是必要的：一次启动里连续读坏两个文件（书签和设置同时被截断，很常见）落在同一毫秒里，
 * 秒级时间戳会让第二个备份覆盖第一个——那就等于把「留一份副本」又做回了丢数据。
 */
const stamp = (ms: number): string => {
  const at = new Date(ms)
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0')
  return (
    at.getFullYear() +
    pad(at.getMonth() + 1) +
    pad(at.getDate()) +
    '-' +
    pad(at.getHours()) +
    pad(at.getMinutes()) +
    pad(at.getSeconds()) +
    '-' +
    pad(at.getMilliseconds(), 3)
  )
}

/**
 * 坏文件副本的路径：`<file>.corrupt-<时间戳>`，撞名再挂序号。
 *
 * 序号这一段和毫秒时间戳是两道独立的保险，不是重复：时间戳由时钟决定，而时钟可以被同一个毫秒里的
 * 两次调用、被系统时间回拨、被测试里的固定 `now` 重复；`exists` 检查看的是磁盘的真相，那才是唯一的
 * 判据。两条都不省，是为了「同一毫秒两次坏读不能互相覆盖」这条不用靠运气成立。
 */
const backupPathFor = (file: string, ops: StoreFileOps): string => {
  const base = file + '.corrupt-' + stamp(ops.now())
  let candidate = base
  for (let attempt = 2; ops.exists(candidate); attempt += 1) candidate = base + '-' + attempt
  return candidate
}

/**
 * 读一个 JSON 文件，把坏文件复制到一边，再交回默认值。
 *
 * 顺序是硬要求：**备份必须在返回之前完成**。如果先返回、再（在下一个 tick 或下一次写入里）备份，
 * 调用方写完新值之后原文件已经没了，备份就成了空操作。所以这里是同步的、阻塞在返回值之前的。
 *
 * 复制而不是改名：改名会让原文件当场消失。进程在「读」和「下一次写」之间随时可能被杀掉（崩溃、
 * 用户强退、更新重启），那时改名过的副本还在（这一点没问题），但原文件名下什么都没有，别的工具
 * 或用户按名字去找会找不到。复制则两种情况下都有东西可看。代价是原文件仍在，下一次写入会覆盖它——
 * 这正是设计：副本已经是安全的，原路径该继续当原路径用。
 */
export const readJsonFile = <T>(
  file: string,
  parse: (raw: unknown) => T,
  fallback: T,
  options: ReadJsonOptions = {}
): JsonFileRead<T> => {
  const ops = opsOf(options.ops)

  if (!ops.exists(file)) return { ok: 'missing', value: fallback }

  let bytes: Buffer
  try {
    bytes = ops.readBytes(file)
  } catch (error) {
    // 文件在、但读不出来（权限、被占用）。这既不是 missing（它存在，覆盖它就可能丢数据），
    // 也不能假装 read。没有字节可备份，就把「读不出来」如实报上去。
    return recover<T>(ops, file, null, '无法读取文件：' + reasonOf(error), fallback, options)
  }

  const text = bytes.toString('utf8')
  // BOM 不是损坏：被记事本、某些导出工具碰过的 JSON 开头会多一个 U+FEFF，JSON.parse 会拒绝它。
  // 为一个不可见的字符把用户的好文件判成坏文件，是这层最不该犯的错。
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text

  let parsed: unknown
  try {
    parsed = JSON.parse(body) as unknown
  } catch (error) {
    return recover<T>(ops, file, bytes, 'JSON 无法解析：' + reasonOf(error), fallback, options)
  }

  try {
    return { ok: 'read', value: parse(parsed) }
  } catch (error) {
    // 结构对但内容不可用（校验器拒绝）同样是「用户的文件坏了」，同样要留副本：只备份语法错，
    // 会让 `{"bookmarks": {"a":1}}` 这种半结构化的文件在下一次写入时无声消失。
    return recover<T>(ops, file, bytes, '内容未通过校验：' + reasonOf(error), fallback, options)
  }
}

const recover = <T>(
  ops: StoreFileOps,
  file: string,
  bytes: Buffer | null,
  reason: string,
  fallback: T,
  options: ReadJsonOptions
): JsonFileRead<T> => {
  let backup: string | null = null
  if (bytes !== null) {
    try {
      const fixed = options.backup
      const target = fixed === undefined ? backupPathFor(file, ops) : fixed.path
      if (fixed?.keepFirst === true && ops.exists(target)) {
        // 已经留过一份了：这一份坏字节没有新信息，再写一次只会让目录里多一个同名兄弟。
        backup = target
      } else {
        // 权限跟着原文件：设置文件是 0600 且持有 API key，复制成默认权限的副本就等于自己开了个口子。
        ops.writeBytes(target, bytes, ops.mode(file) ?? undefined)
        backup = target
      }
    } catch {
      // 副本复制不出来也要继续启动，但 backup=null 会告诉调用方「这次没有副本」——不能假装留住了。
      backup = null
    }
  }

  const corrupt: CorruptFile = { file, backup, reason }
  options.onCorrupt?.(corrupt)
  return { ok: 'recovered', value: fallback, ...corrupt }
}

/** rename 的重试次数：总尝试次数 = 1 + RENAME_RETRIES。 */
const RENAME_RETRIES = 1
/** 重试前的等待。杀毒软件扫描的占用通常是几十毫秒级，等到下一次它是划算的。 */
const RENAME_PAUSE_MS = 40

let tempCounter = 0

/**
 * 临时文件名：pid + 毫秒 + 自增序号。
 *
 * 三样都要：pid 让两个进程不撞，序号让同一进程里同一毫秒的两次写不撞（紧接着的两次 setAppearance
 * 完全可能落在同一毫秒），毫秒让日志里能看出时序。撞名的后果不是「写慢一点」——两个写者会互相
 * rename 对方写到一半的临时文件。
 */
const tempPathFor = (file: string, ops: StoreFileOps): string => {
  tempCounter += 1
  return file + '.' + process.pid + '-' + ops.now() + '-' + tempCounter + '.tmp'
}

/**
 * 原子写：临时文件 → fsync → rename。
 *
 * 为什么 rename 要重试一次：Windows 上这不是理论问题。目标文件被别的进程握着一小会儿（杀毒软件
 * 扫描刚写出的文件、索引服务、备份工具、另一个句柄还没关），`renameSync` 会以 EPERM/EBUSY/EACCES
 * 失败。而这时唯一正确的动作是**等 40ms 再试一次**，不是把用户刚输入的设置丢掉。重试一次而不是三次，
 * 是因为真的被长期占用时，早点把错误交给调用方比拖着一个同步的 UI 线程更诚实。
 *
 * 失败时抛错（并清掉临时文件）：写入失败必须能被调用方看见，静默吞掉就是本模块要消灭的那类 bug。
 */
export const writeJsonFileAtomic = (file: string, value: unknown, options: WriteJsonOptions = {}): void => {
  const ops = opsOf(options.ops)
  const text = JSON.stringify(value, null, options.indent ?? 2) + '\n'

  ops.mkdir(dirname(file))
  const temporary = tempPathFor(file, ops)
  // 现有权限沿用，不放大：设置文件是 0600，原子写不该把它变成 0644。
  const mode = ops.mode(file) ?? undefined

  ops.writeBytes(temporary, Buffer.from(text, 'utf8'), mode)

  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        ops.rename(temporary, file)
        return
      } catch (error) {
        if (attempt >= RENAME_RETRIES) throw error
        ops.sleep(RENAME_PAUSE_MS)
      }
    }
  } catch (error) {
    // 留下无主的临时文件会让人以为「写了一半」，而且下次启动没人清它。
    try {
      ops.remove(temporary)
    } catch {
      // 清理失败不掩盖真正的错误。
    }
    throw error
  }
}
