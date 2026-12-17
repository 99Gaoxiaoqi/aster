import type { ProviderConfig } from '../../shared/types'
import type { EngineSelection } from '../../shared/engines'
import { setRuntimeFailureValue } from '../runtime-error'
import { classifyEngineSay, endpointHostOf, engineSayOf } from '../../shared/engine-failure'

/** Record a pi failure with the same structured failure shape the direct runner supplies. */
export function recordPiRuntimeFailure(
  message: string,
  provider: ProviderConfig | null,
  selection: EngineSelection | null
): void {
  if (provider === null) {
    setRuntimeFailureValue(message, undefined)
    return
  }
  const statusMatch = message.match(/\b([45]\d\d)\b/)
  const status = statusMatch === null ? undefined : Number(statusMatch[1])
  setRuntimeFailureValue(message, {
    code: classifyEngineSay(message),
    ...(status === undefined ? {} : { status }),
    endpointHost: endpointHostOf(provider.baseUrl),
    model: selection?.model ?? provider.model,
    engineSay: engineSayOf(message)
  })
}
