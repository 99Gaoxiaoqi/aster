/**
 * One recording in progress: the state the agent panel reads, and the steps a page change contributes.
 *
 * `skill-recorder.ts` owns what a step is; this class owns whether a recording is running and which steps have
 * arrived. It exists as its own module so the start/stop/cancel rules can be tested without an Electron window,
 * and so `index.ts` has one object to ask rather than a handful of module-level variables.
 *
 * The only production source of steps today is navigation: `browser-manager` reports every page load while a
 * recording is open, and each becomes a `go` step through `recordStep`, which is also where a non-http url and a
 * password value are refused. Clicks and typing need page-side capture; until that lands, a saved skill is a
 * sequence of page loads rather than a performance of the whole visit. That limit is stated here because a skill
 * that silently records less than the person did is the failure this project keeps naming.
 *
 * A refused step does not stop the recording: throwing away the rest of a session because one event was odd would
 * leave the person with a failed recording and no way to tell which event did it. `push` answers whether the step
 * was taken.
 */
import { recordStep, type RawStep, type RecordedStep } from './skill-recorder'

export interface SkillRecordState {
  recording: boolean
  steps: RecordedStep[]
}

export type SkillOp = 'start' | 'stop' | 'cancel' | 'state'

export class SkillRecorderSession {
  private steps: RecordedStep[] = []
  private recording = false
  /** Set by index.ts: the renderer's panel follows the session through the same event bus as everything else. */
  sink: ((event: { app: 'skill'; recording: boolean; count: number }) => void) | null = null

  handle(op: unknown): SkillRecordState {
    if (op === 'start') return this.start()
    if (op === 'stop') return this.stop()
    if (op === 'cancel') return this.cancel()
    return this.snapshot()
  }

  start(): SkillRecordState {
    this.steps = []
    this.recording = true
    this.emit()
    return this.snapshot()
  }

  stop(): SkillRecordState {
    this.recording = false
    this.emit()
    return this.snapshot()
  }

  cancel(): SkillRecordState {
    this.steps = []
    this.recording = false
    this.emit()
    return this.snapshot()
  }

  /** A page load while recording. Returns false when the step was refused or no recording is open. */
  push(raw: RawStep): boolean {
    if (!this.recording) return false
    try {
      this.steps.push(recordStep(raw))
    } catch {
      return false
    }
    this.emit()
    return true
  }

  private snapshot(): SkillRecordState {
    return { recording: this.recording, steps: [...this.steps] }
  }

  private emit(): void {
    this.sink?.({ app: 'skill', recording: this.recording, count: this.steps.length })
  }
}
