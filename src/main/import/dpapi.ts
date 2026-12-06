/**
 * Unwrapping Chromium's cookie key on Windows.
 *
 * Chromium seals the key to the current user with DPAPI, which Node does not expose. The blob goes to
 * PowerShell through **stdin** and the fixed script through `-EncodedCommand`, so no key material or
 * path is ever interpolated into a command line where it would show in the process list.
 *
 * The script is fixed text; only the blob varies. Its output is base64 on stdout.
 */
import { spawn } from 'node:child_process'

const DPAPI_SCRIPT = `
Add-Type -AssemblyName System.Security
$blob = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
$key = [System.Security.Cryptography.ProtectedData]::Unprotect($blob, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($key))
`

/** Ask the current user's DPAPI to unwrap `blob`. Rejects with a sentence that holds no key material. */
export const dpapiUnprotect = (blob: Buffer, timeoutMs = 15_000): Promise<Buffer> => {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>()
  const encoded = Buffer.from(DPAPI_SCRIPT, 'utf16le').toString('base64')
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    windowsHide: true
  })
  let out = ''
  let err = ''
  const timer = setTimeout(() => {
    child.kill()
    reject(new Error('DPAPI did not answer in time'))
  }, timeoutMs)
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => (out += chunk))
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => (err += chunk))
  child.on('error', (error) => {
    clearTimeout(timer)
    reject(error)
  })
  child.on('close', (code) => {
    clearTimeout(timer)
    if (code !== 0) {
      // The error text may name the user; it is not shown, only used to choose the sentence.
      reject(new Error(err.trim() === '' ? `powershell exited ${String(code)}` : 'DPAPI refused the key'))
      return
    }
    const key = Buffer.from(out.trim(), 'base64')
    // Chromium's cookie key is always 32 bytes; a short answer is a failed unwrap, not a valid key.
    if (key.length !== 32) reject(new Error('DPAPI returned an unexpected key length'))
    else resolve(key)
  })
  child.stdin.end(blob.toString('base64'))
  return promise
}
