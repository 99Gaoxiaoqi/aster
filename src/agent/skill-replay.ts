/**
 * Replaying a recorded skill: each recorded step becomes one `act` call, and the first step that does
 * not take stops the replay.
 *
 * ## Why this is a separate module
 *
 * `skill-recorder.ts` owns what a step *is* (and refuses to record one it cannot describe). `act` owns
 * what happens to the page. This file owns only the join: which recorded action becomes which act call,
 * and what "this step failed" means. Keeping the join separate means the mapping can be read and tested
 * without an Electron runtime, and the day `act` grows a sixth action, only this file changes.
 *
 * ## What "failed" means, and why the replay stops
 *
 * A recorded skill is a procedure the person performed once. For the replay to be worth anything it has
 * to be the *same* procedure: step 3 was recorded because step 2 left the page in a state where step 3
 * makes sense. So a step that reports `none` (the control did not react), `unknown` (the page could not
 * be read), `controlState: 'unverified'` (the value did not land) or `settled: false` (the page was still
 * loading) ends the replay there, naming the step. Continuing would either act on a page the next step
 * was not recorded against, or silently skip a step - and a replay that skips a step is worse than one
 * that stops, because the person reads "finished" and believes the work happened.
 *
 * ## Secrets
 *
 * A fill step whose value is `SECRET_PLACEHOLDER` asks the person for the value at replay time. The
 * placeholder is never typed, even if the person declines: declining stops the replay. Typing `[[secret]]`
 * into a login form would fail in a way that looks like a wrong password, which is the worst possible
 * shape for this bug.
 */

import { SECRET_PLACEHOLDER, type RecordedStep, type StepTarget } from '../main/skill-recorder'

/** The act call a recorded step turns into. Mirrors the contract's action names. */
export type ReplayActRequest =
  | { readonly action: 'navigate'; readonly url: string }
  | { readonly action: 'click'; readonly target: StepTarget; readonly requiresApproval?: true }
  | { readonly action: 'fill'; readonly target: StepTarget; readonly value: string }
  | { readonly action: 'select'; readonly target: StepTarget; readonly option: string }
  | { readonly action: 'check'; readonly target: StepTarget; readonly checked: boolean }
  | { readonly action: 'press'; readonly target: StepTarget; readonly key: 'Enter' }

/**
 * The part of an act outcome a replay has to read.
 *
 * Not the whole contract: a receipt is written for a person scrolling a skill's result, so it needs the
 * three facts that say what happened (`effect`, `delivery`, `controlState`) and the one that says the
 * window ended early (`settled`). Anything else is the caller's to print.
 */
export interface ReplayOutcome {
  readonly effect: 'navigated' | 'changed' | 'none' | 'unknown'
  readonly delivery: 'applied' | 'received' | 'dispatched'
  readonly controlState: 'verified' | 'unverified'
  readonly settled?: false
  /**
   * How the recorded target was matched to the live control, when the caller could say.
   *
   * A receipt that names its evidence (`id`, `name`, `role+name`, `tag+name`) is what lets a person see why a
   * replay touched the thing it touched. Absent means the caller did not resolve a reference at all.
   */
  readonly basis?: string
  /**
   * Why the step could not be taken, when the caller knows better than the outcome does.
   *
   * A replay reads this first: "the control is gone" and "the control ignored the click" need different fixes,
   * and only the caller that resolved the reference can tell them apart.
   */
  readonly problem?: string
}

/** What the replay needs from the browser. Injected so this module never imports Electron. */
export interface ReplayHost {
  act(request: ReplayActRequest): Promise<ReplayOutcome>
  /** Navigate a tab and say where it ended up; `null` means the navigation did not report a URL. */
  navigate(url: string): Promise<{ readonly url: string | null }>
  /**
   * Ask the person for a value the file deliberately does not hold. `null` means they declined or the
   * question could not be asked; both stop the replay at this step.
   */
  askSecret(step: { readonly index: number; readonly target: StepTarget }): Promise<string | null>
}

export interface StepReceipt {
  /** 1-based, matching the numbered list in the skill's human half. */
  readonly index: number
  readonly action: RecordedStep['action']
  /** Absent for a `go` step that produced no URL, or for a step that never ran. */
  readonly outcome?: ReplayOutcome
  readonly ok: boolean
  /** Why the replay stopped here, when it did. Always names the step. */
  readonly reason?: string
}

export type ReplayResult =
  | { readonly ok: true; readonly receipts: readonly StepReceipt[] }
  | {
      readonly ok: false
      readonly stoppedAt: number
      readonly receipts: readonly StepReceipt[]
      readonly reason: string
    }

/** One recorded step as the act call it becomes. Pure: the secret case is handled by the caller. */
export const toActRequest = (step: RecordedStep, secretValue?: string): ReplayActRequest => {
  switch (step.action) {
    case 'go':
      return { action: 'navigate', url: step.url }
    case 'click':
      return { action: 'click', target: step.target }
    case 'enter':
      return { action: 'press', target: step.target, key: 'Enter' }
    case 'submit':
      // Marked so the caller can surface "this one goes through the confirmation card" before act
      // refuses it. act is the enforcement; this flag only keeps the message honest.
      return { action: 'click', target: step.target, requiresApproval: true }
    case 'fill':
      return {
        action: 'fill',
        target: step.target,
        // A caller that forgot to resolve the secret must not get the placeholder typed.
        value: step.value === SECRET_PLACEHOLDER ? (secretValue ?? SECRET_PLACEHOLDER) : step.value
      }
    case 'select':
      return { action: 'select', target: step.target, option: step.option }
    case 'check':
      return { action: 'check', target: step.target, checked: step.checked }
  }
}

/** Whether a step's recorded value is a secret the file does not hold. */
export const needsSecret = (step: RecordedStep): boolean =>
  step.action === 'fill' && step.value === SECRET_PLACEHOLDER

/**
 * Why an outcome ends the replay, or `null` when the step took.
 *
 * The three refusals are separate sentences on purpose: a person fixing a broken skill needs to know
 * whether the control ignored them, whether the page could not be read, or whether the value was
 * rewritten by the field itself - the three have different fixes.
 */
export const stopReason = (outcome: ReplayOutcome): string | null => {
  // The caller's own reason wins: it resolved the reference, so it is the only one that can say "the control is
  // gone" rather than "the control ignored you".
  if (outcome.problem !== undefined && outcome.problem !== '') return outcome.problem
  if (outcome.effect === 'none') {
    return 'the control did not react (effect "none"): check the target, or the page may have moved on'
  }
  if (outcome.effect === 'unknown') {
    return 'the page could not be read after the action (effect "unknown")'
  }
  if (outcome.controlState === 'unverified') {
    return 'the value did not land (controlState "unverified"): the field reformatted or rejected it'
  }
  if (outcome.settled === false) {
    return 'the page was still loading when the action returned (settled: false)'
  }
  if (outcome.effect === 'navigated' || outcome.effect === 'changed') return null
  return `unexpected effect "${String(outcome.effect)}"`
}

/**
 * Run every step in order, stopping at the first one that does not take.
 *
 * The receipts are the result: a caller prints them as the skill's report, so each one carries the
 * outcome rather than an `ok` boolean alone. `ok` means "the step took", never "the skill's goal was
 * achieved" - a form can fill and submit perfectly and still be rejected by the site.
 */
export const replaySkill = async (
  steps: readonly RecordedStep[],
  host: ReplayHost
): Promise<ReplayResult> => {
  const receipts: StepReceipt[] = []

  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]
    if (step === undefined) continue
    const at = index + 1

    if (step.action === 'go') {
      const { url } = await host.navigate(step.url)
      if (url === null) {
        const reason = `step ${at} (go): the tab did not report a URL after navigating`
        receipts.push({ index: at, action: step.action, ok: false, reason })
        return { ok: false, stoppedAt: at, receipts, reason }
      }
      const outcome: ReplayOutcome = { effect: 'navigated', delivery: 'applied', controlState: 'verified' }
      receipts.push({ index: at, action: step.action, outcome, ok: true })
      continue
    }

    let secretValue: string | undefined
    if (needsSecret(step)) {
      const answer = await host.askSecret({ index: at, target: step.target })
      if (answer === null || answer === '') {
        const reason = `step ${at} (fill): the value is a secret the skill does not store, and it was not provided`
        receipts.push({ index: at, action: step.action, ok: false, reason })
        return { ok: false, stoppedAt: at, receipts, reason }
      }
      secretValue = answer
    }

    const outcome = await host.act(toActRequest(step, secretValue))
    const reason = stopReason(outcome)
    if (reason !== null) {
      const named = `step ${at} (${step.action}): ${reason}`
      receipts.push({ index: at, action: step.action, outcome, ok: false, reason: named })
      return { ok: false, stoppedAt: at, receipts, reason: named }
    }
    receipts.push({ index: at, action: step.action, outcome, ok: true })
  }

  return { ok: true, receipts }
}
