/**
 * Types for `check-tokens.mjs`.
 *
 * The checker is a plain ES module because it is also a CLI (`node scripts/check-tokens.mjs`),
 * and the test suite is TypeScript. Rather than duplicate the rules in two languages -
 * which would drift the day one of them is edited - the implementation lives in the .mjs
 * and this file gives the test enough shape to compile. Anything exported there and not
 * declared here fails typecheck, so the two cannot silently diverge in one direction.
 */

export interface Declaration {
  selector: string
  property: string
  value: string
  line: number
}

export interface Violation {
  rule:
    | 'colour-literal'
    | 'font-step'
    | 'font-scale-undefined'
    | 'radius-step'
    | 'shadow-token'
    | 'motion-duration'
    | 'motion-layout'
  line: number
  selector: string
  property: string
  value: string
  detail: string
}

export interface CheckResult {
  violations: Violation[]
  scanned: number
}

export const FONT_STEPS: string[]
export const PAGE_FONT_STEPS: string[]
export const FONT_SCALE_TOKEN: string
export const RADIUS_STEPS: string[]
export const LADDER: number[]
export const SHADOW_TOKENS: string[]
export const PILL_SELECTORS: string[]
export const MOTION_DURATION_TOKENS: { transition: string[]; animation: string[] }
export const MOTION_LAYOUT_PROPERTIES: string[]

export function declarations(css: string, lineOffset?: number): Declaration[]
export function tokenValues(css: string): Map<string, string>
export function resolveValue(value: string, tokens: Map<string, string>, depth?: number): string | null
export function scaledFontSize(value: string, tokens: Map<string, string>): string | null
export function inlineStyleBlocks(source: string): Array<{ css: string; line: number }>
export function codeColourLiterals(source: string): Array<{ line: number; text: string; kind: string }>
export function colourLiteralsIn(value: string): Array<{ kind: string; text: string }>
export function checkCss(css: string, lineOffset?: number, options?: { fontSteps?: string[] }): CheckResult



