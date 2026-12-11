import assert from 'node:assert/strict'
import test from 'node:test'
import { observeScript } from '../src/main/interaction/observe-script'

const script = (options: Parameters<typeof observeScript>[0]): string => observeScript(options)

test('no narrowing arguments means the script carries three nulls, not three empty strings', () => {
  // 形状断言：DOM 行为在真窗口里验（scratch/probe-t90-narrow.mjs），这里只钉"缺省 = 今天的行为"。
  // 空串如果漏成 `''`，`includes('')` 恒真、`roleOf(el) !== ''` 恒真 ⇒ 看起来像收窄、实际一条都没筛。
  const plain = script({ generation: 0, format: 'dom', limit: 40, start: 0 })
  assert.match(plain, /const within = null;/)
  assert.match(plain, /const wantRole = null;/)
  assert.match(plain, /const wantText = null;/)
})

test('the three arguments reach the page script as literals', () => {
  const narrowed = script({ generation: 0, format: 'dom', limit: 40, start: 0, within: '#actions', role: 'button', text: '加入购物车 3' })
  assert.match(narrowed, /const within = "#actions";/)
  assert.match(narrowed, /const wantRole = "button";/)
  // 大小写不敏感在页面里做（labelOf 的结果 toLowerCase 后 includes）——这里只确认小写化发生在传参时。
  assert.match(narrowed, /const wantText = "加入购物车 3";/)
})

test('text is lowercased before it reaches the page, so matching is case-insensitive by construction', () => {
  const upper = script({ generation: 0, format: 'dom', limit: 40, start: 0, text: 'Add To Cart' })
  assert.match(upper, /const wantText = "add to cart";/)
})

test('scanned is reported next to total, so the model can tell how much it narrowed', () => {
  const plain = script({ generation: 0, format: 'dom', limit: 40, start: 0 })
  assert.match(plain, /scanned,/)
  // total 是过滤后的条数；scanned 是过滤前可见的条数。两者一起才说明"收窄掉了多少"。
  assert.match(plain, /const total = nodes\.length;/)
})