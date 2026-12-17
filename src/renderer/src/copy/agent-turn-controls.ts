import type { Catalog } from '../i18n'

/** Queue and retry wording, kept beside the controls that render it. */
export const zhTurnControls: Catalog = {
  'agent.queueLabel': '排队中的消息',
  'agent.queuedTag': '调整方向',
  'agent.sendNow': '立即发送',
  'agent.queueSend': '排队发送',
  'agent.queueSteerTag': '调整方向',
  'agent.queueFollowUpTag': '稍后继续',
  'agent.removeQueued': '撤回',
  'agent.steerSend': '调整方向（Alt+Enter 稍后发送）',
  'agent.retryLast': '重试上一条',
  'agent.retrying': '自动重试 {attempt}/{max}，{seconds} 秒后开始；点停止可取消'
}

export const enTurnControls: Catalog = {
  'agent.queueLabel': 'Queued messages',
  'agent.queuedTag': 'Steering',
  'agent.sendNow': 'Send now',
  'agent.queueSend': 'Queue',
  'agent.queueSteerTag': 'Steering',
  'agent.queueFollowUpTag': 'Follow-up',
  'agent.removeQueued': 'Withdraw',
  'agent.steerSend': 'Steer (Alt+Enter queues for later)',
  'agent.retryLast': 'Retry last turn',
  'agent.retrying': 'Retrying {attempt}/{max} in {seconds}s; press Stop to cancel'
}
