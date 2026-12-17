import type { ProviderConfig } from '../../shared/types'
import type { EngineSelection } from '../../shared/engines'
import type { EngineFailure } from '../../shared/engine-failure'
import { setRuntimeFailureValue } from '../runtime-error'
import { classifyEngineSay, endpointHostOf, engineSayOf } from '../../shared/engine-failure'

/** The structured failure shape the direct runner supplies, without writing it to the foreground shell. */
export function piRuntimeFailure(
  message: string,
  provider: ProviderConfig | null,
  selection: EngineSelection | null
): EngineFailure | undefined {
  if (provider === null) return undefined
  const statusMatch = message.match(/\b([45]\d\d)\b/)
  const status = statusMatch === null ? undefined : Number(statusMatch[1])
  return {
    code: classifyEngineSay(message),
    ...(status === undefined ? {} : { status }),
    endpointHost: endpointHostOf(provider.baseUrl),
    model: selection?.model ?? provider.model,
    engineSay: engineSayOf(message)
  }
}

/** Record a pi failure with the same structured failure shape the direct runner supplies. */
export function recordPiRuntimeFailure(
  message: string,
  provider: ProviderConfig | null,
  selection: EngineSelection | null
): void {
  setRuntimeFailureValue(message, piRuntimeFailure(message, provider, selection))
}
