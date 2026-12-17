/**
 * Stop markers for one conversation's transcript, foreground or background.
 *
 * The shell's stop reason is foreground-only; a background chat keeps its own on its runtime and updates
 * its own mapper/rows, so stopping one chat cannot paint "stopped" on another chat's messages.
 */
import type { SkillStopReason } from '../shared/types'
import { patchUnchecked, recordRunStopReason } from './session-owner'
import type { ChatRuntime } from './chat-runtime'

export function createStopMarks(
  isForeground: (rt: ChatRuntime) => boolean,
  foregroundRuntime: () => ChatRuntime
) {
  const markStopReason = (reason: SkillStopReason, rt: ChatRuntime = foregroundRuntime()): void => {
    rt.runStopReason = reason
    // The state publishes `runStopReason()`; the messages keep a copy for the archive.
    if (isForeground(rt)) recordRunStopReason(reason)
    if (rt.live !== null && rt.live.chatId === rt.record.id) {
      rt.live.mapper.markStopReason(reason)
      return
    }
    if (isForeground(rt)) {
      patchUnchecked((message) => message.status === 'stopped', () => ({ stopReason: reason }))
      return
    }
    rt.record.messages = rt.record.messages.map((message) =>
      message.status === 'stopped' ? { ...message, stopReason: reason } : message
    )
  }

  const markStopped = (rt: ChatRuntime = foregroundRuntime()): void => {
    if (rt.live !== null && rt.live.chatId === rt.record.id) {
      rt.live.mapper.markStopped()
      return
    }
    if (isForeground(rt)) {
      patchUnchecked((message) => message.status === 'running', () => ({ status: 'stopped', endedAt: Date.now() }))
      return
    }
    rt.record.messages = rt.record.messages.map((message) =>
      message.status === 'running' ? { ...message, status: 'stopped', endedAt: Date.now() } : message
    )
  }

  return { markStopReason, markStopped }
}
