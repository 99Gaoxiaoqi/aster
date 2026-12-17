import type { AgentState } from '../../shared/types'
import { readableError } from './surface-error'

type Translate = (key: string, params?: Record<string, string | number>) => string

export interface AgentRunControlsProps {
  agent: AgentState
  readOnly: boolean
  t: Translate
  onState: (state: AgentState | undefined) => void
  onError: (message: string) => void
}

/** Retry notice, queued messages, and the in-place retry action below the transcript. */
export const AgentRunControls = ({ agent, readOnly, t, onState, onError }: AgentRunControlsProps) => {
  const runAction = (work: Promise<AgentState>): void => {
    void work.then(onState).catch((caught: unknown) => onError(readableError(caught)))
  }
  const canRetry = agent.status === 'error' || (agent.status === 'idle' && agent.runStopReason !== undefined)
  return (
    <>
      {agent.retry ? (
        <div className="agent-retry" role="status">
          {t('agent.retrying', {
            attempt: agent.retry.attempt,
            max: agent.retry.maxAttempts,
            seconds: Math.max(1, Math.round(agent.retry.delayMs / 1000))
          })}
        </div>
      ) : null}
      {agent.queue && agent.queue.length > 0 ? (
        <section aria-label={t('agent.queueLabel')} className="agent-queue">
          {agent.queue.map((item) => (
            <div className="queue-item" key={item.id}>
              <span className="queue-tag">{item.mode === 'steer' ? t('agent.queueSteerTag') : t('agent.queueFollowUpTag')}</span>
              <p>{item.text}</p>
              <button className="queue-send" onClick={() => runAction(window.aster.agent.sendNow(item.id))} type="button">
                {t('agent.sendNow')}
              </button>
              <button
                aria-label={t('agent.removeQueued')}
                className="queue-remove"
                onClick={() => runAction(window.aster.agent.queueRemove(item.id))}
                title={t('agent.removeQueued')}
                type="button"
              >
                ×
              </button>
            </div>
          ))}
        </section>
      ) : null}
      {!readOnly && canRetry ? (
        <button className="agent-retry-turn" onClick={() => runAction(window.aster.agent.retry())} type="button">
          {t('agent.retryLast')}
        </button>
      ) : null}
    </>
  )
}
