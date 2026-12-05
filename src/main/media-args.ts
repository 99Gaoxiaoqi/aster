/**
 * What an external media command may do, decided before it runs.
 *
 * This is a denylist, not a sandbox: the programs are powerful and users legitimately need most of their
 * options. The list refuses the options that start another program or load code (a page could talk the
 * agent into those), and it names the folders a command would write to. Writing outside Downloads and
 * running without an OS sandbox are the two things the permission card asks about.
 *
 * yt-dlp runs in the Downloads folder and writes relative paths there. ffmpeg/ffprobe take local files,
 * and ffmpeg's bare path arguments are outputs. Absolute outputs and yt-dlp `--paths` values are checked
 * against the Downloads folder; a folder grant is what lets one through for good.
 */

import { homedir } from 'node:os'
import { dirname, isAbsolute, resolve } from 'node:path'
import { inside } from './media-grants'
import type { MediaRisk, MediaToolName } from '../shared/media'

/** yt-dlp options that run another program or load code/configuration. */
const YTDLP_REFUSED = new Set([
  '--exec',
  '--exec-before-download',
  '--netrc-cmd',
  '--plugin-dirs',
  '--config-locations',
  '--use-postprocessor',
  '--downloader',
  '--downloader-args',
  '--external-downloader',
  '--external-downloader-args',
  '--alias'
])

/** yt-dlp options whose value is somewhere it writes. */
const YTDLP_WRITE_OPTIONS = new Set([
  '-P',
  '--paths',
  '-o',
  '--output',
  '--cache-dir',
  '--download-archive',
  '--print-to-file'
])
/** ffmpeg options whose value is a file it writes. */
const FFMPEG_WRITE_OPTIONS = new Set([
  '-passlogfile',
  '-vstats_file',
  '-sdp_file',
  '-progress',
  '-stats_file',
  '-dump_attachment',
  '-hls_segment_filename',
  '-segment_list'
])
/** ffprobe can write its report to a file too (`-o`), which is a write like any other. */
const FFPROBE_WRITE_OPTIONS = new Set(['-o', '-progress', '-stats_file'])
/** ffmpeg options whose value is a file it reads. */
const FFMPEG_READ_OPTIONS = new Set(['-i', '-attach', '-fpre'])
/** ffmpeg filters that load code or write files. */
const DANGEROUS_FILTER = /(ladspa|lv2|frei0r)(?=[=@,;[\s]|$)|(?<![\w-])(?:file|stats_file|log_path)=/i

export interface CommandReview {
  /** Why the command will not run at all, if it will not. */
  refused?: string
  /** What the user may be asked to allow, always including the unsandboxed run. */
  risks: MediaRisk[]
}

const optionValue = (args: readonly string[], index: number): { name: string; value?: string } => {
  const argument = args[index] as string
  const equals = argument.indexOf('=')
  if (equals > 0) return { name: argument.slice(0, equals), value: argument.slice(equals + 1) }
  return { name: argument, ...(args[index + 1] !== undefined ? { value: args[index + 1] } : {}) }
}

/** A path argument resolved against the folder the command runs in. */
const resolveArgument = (value: string, downloads: string): string => {
  // yt-dlp expands a leading ~ itself; the check must resolve it the same way.
  const expanded = value === '~' || value.startsWith('~/') || value.startsWith('~\\')
    ? homedir() + value.slice(1)
    : value
  return isAbsolute(expanded) ? resolve(expanded) : resolve(downloads, expanded)
}

/** Whether a yt-dlp output template names an absolute folder outside Downloads. */
const outputFolder = (template: string, downloads: string): { folder: string; outside: boolean } | null => {
  // Templates can interpolate fields; only a literal folder prefix before the first `%` is a location.
  const literal = template.slice(0, template.indexOf('%') < 0 ? template.length : template.indexOf('%'))
  const folder = literal.endsWith('/') || literal.endsWith('\\') ? literal : dirname(literal)
  if (folder === '' || folder === '.') return null
  const resolved = resolveArgument(folder, downloads)
  return { folder: resolved, outside: !inside(downloads, resolved) }
}

const outsideRisk = (detail: string, downloads: string): MediaRisk | null => {
  const folder = dirname(detail)
  if (inside(downloads, detail)) return null
  return {
    kind: 'outside',
    detail,
    folder
  }
}

/**
 * Read a command's options and answer what it reaches.
 *
 * The first risk is always the unsandboxed run: every platform this build runs a media program on hands
 * it the user's full filesystem permissions. The rest are the writes outside Downloads, one per folder
 * already de-duplicated by `withGrants` when a yes is remembered.
 */
export const reviewCommand = (
  program: MediaToolName,
  args: readonly string[],
  downloads: string
): CommandReview => {
  const risks: MediaRisk[] = [{ kind: 'unsandboxed', detail: program }]
  if (program === 'yt-dlp') {
    for (let index = 0; index < args.length; index++) {
      const argument = args[index] as string
      if (!argument.startsWith('-')) continue
      const { name, value } = optionValue(args, index)
      if (YTDLP_REFUSED.has(name)) {
        return { refused: `${name} starts another program, which the media tool does not allow.`, risks: [] }
      }
      if (name === '--print-to-file' && args[index + 2] !== undefined) {
        const resolved = resolveArgument(args[index + 2] as string, downloads)
        const risk = outsideRisk(resolved, downloads)
        if (risk !== null) risks.push(risk)
        index += 2
        continue
      }
      if (YTDLP_WRITE_OPTIONS.has(name) && value !== undefined && value !== '') {
        // `home:path`, `temp:path` and the bare form all end with the folder.
        const target = /^(?:home|temp):(.*)$/i.exec(value)?.[1] ?? value
        if (name === '--cache-dir') {
          const resolved = resolveArgument(target, downloads)
          if (!inside(downloads, resolved)) risks.push({ kind: 'outside', detail: resolved, folder: resolved })
        } else if (name === '-o' || name === '--output') {
          const folder = outputFolder(target, downloads)
          if (folder?.outside === true) risks.push({ kind: 'outside', detail: folder.folder, folder: folder.folder })
        } else {
          const resolved = resolveArgument(target, downloads)
          if (!inside(downloads, resolved)) risks.push({ kind: 'outside', detail: resolved, folder: resolved })
        }
      }
    }
    return { risks }
  }

  if (program === 'ffprobe') {
    for (let index = 0; index < args.length; index++) {
      const argument = args[index] as string
      if (!argument.startsWith('-')) continue
      const { name, value } = optionValue(args, index)
      if (FFPROBE_WRITE_OPTIONS.has(name) && value !== undefined && value !== '') {
        const resolved = resolveArgument(value, downloads)
        const risk = outsideRisk(resolved, downloads)
        if (risk !== null) risks.push(risk)
      }
    }
    return { risks }
  }

  // A URL output is a way out for a local file (and not a file in Downloads): refused, not asked.
  const remoteOutput = args.find((argument) => /^(?:https?|ftp|rtmp|tcp|udp):/i.test(argument))
  if (remoteOutput !== undefined) {
    return { refused: 'ffmpeg does not use network addresses here; fetch web media with yt-dlp first.', risks: [] }
  }

  // ffmpeg: options first (some take a value that is read or written), then its bare output path.
  const filterOptions = new Set(['-vf', '-af', '-filter', '-filter_complex', '-lavfi', '-filter_script', '-filter_complex_script'])
  for (let index = 0; index < args.length; index++) {
    const argument = args[index] as string
    if (!argument.startsWith('-')) continue
    const { name, value } = optionValue(args, index)
    if (filterOptions.has(name) && value !== undefined && DANGEROUS_FILTER.test(value)) {
      return { refused: 'That filter loads code or writes a file, which the media tool does not allow.', risks: [] }
    }
    if (FFMPEG_WRITE_OPTIONS.has(name) && value !== undefined && value !== '' && !value.startsWith('pipe:')) {
      const resolved = resolveArgument(value, downloads)
      const risk = outsideRisk(resolved, downloads)
      if (risk !== null) risks.push(risk)
    }
    if (FFMPEG_READ_OPTIONS.has(name)) index++
  }
  // ffmpeg's output is the last argument that is not an option; only a path outside Downloads is a risk.
  const output = [...args].reverse().find((argument) => argument !== '' && !argument.startsWith('-'))
  if (output !== undefined && !output.startsWith('pipe:') && output !== 'null' && output !== '-') {
    const resolved = resolveArgument(output, downloads)
    const risk = outsideRisk(resolved, downloads)
    if (risk !== null) risks.push(risk)
  }
  return { risks }
}

/** The folder section of a risk, for the card's "Writes to" row. */
export const riskFolder = (risk: MediaRisk): string => risk.folder ?? dirname(risk.detail)

/** Paths in a home folder render as ~/… in cards. */
export const tildePath = (path: string, home = homedir()): string =>
  path === home || path.startsWith(`${home}/`) || path.startsWith(`${home}\\`) ? `~${path.slice(home.length)}` : path
