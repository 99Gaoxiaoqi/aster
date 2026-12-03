/**
 * A CRX3 package, read and verified the way Chromium does
 * (components/crx_file/crx_verifier.cc): the header names the extension's id, and one of its proofs
 * must be by the key that id derives from, signing the header and the zip together.
 *
 * The signature is what makes the download the extension. Store downloads may come over plain HTTP
 * in some setups, so "it came from the right host" is not a guarantee this code may rely on.
 */
import { createHash, createPublicKey, verify } from 'node:crypto'

export interface Crx {
  id: string
  /** The developer's key (SubjectPublicKeyInfo, DER): what the installed manifest's `key` holds. */
  publicKey: Buffer
  /** The zip inside, past the header. */
  archive: Buffer
}

const MAGIC = 'Cr24'
const VERSION_3 = 3

/** An extension id from its public key: SHA-256's first 16 bytes, each hex digit as a–p. */
export const extensionId = (publicKey: Buffer): string => {
  const hex = createHash('sha256').update(publicKey).digest('hex').slice(0, 32)
  return [...hex].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('')
}

export const parseCrx = (buffer: Buffer): Crx => {
  if (buffer.length < 12 || buffer.toString('latin1', 0, 4) !== MAGIC) throw new Error('not a CRX')
  if (buffer.readUInt32LE(4) !== VERSION_3) throw new Error('not a CRX3')
  const headerSize = buffer.readUInt32LE(8)
  if (12 + headerSize > buffer.length) throw new Error('truncated CRX header')
  const header = buffer.subarray(12, 12 + headerSize)
  const archive = buffer.subarray(12 + headerSize)

  const rsa: Proof[] = []
  const ecdsa: Proof[] = []
  let signedData: Buffer | undefined
  for (const [field, value] of fields(header)) {
    if (field === 2) rsa.push(proof(value))
    else if (field === 3) ecdsa.push(proof(value))
    else if (field === 10000) signedData = value
  }
  if (signedData === undefined) throw new Error('CRX has no signed data')
  const idBytes = [...fields(signedData)].find(([field]) => field === 1)?.[1]
  if (idBytes === undefined || idBytes.length !== 16) throw new Error('CRX has no id')
  const id = [...idBytes.toString('hex')].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('')

  // Chromium's signed blob: a domain separator, the signed length, the bytes, then the archive.
  const length = Buffer.alloc(4)
  length.writeUInt32LE(signedData.length)
  const signed = Buffer.concat([Buffer.from('CRX3 SignedData\0', 'latin1'), length, signedData, archive])
  // The proof must be by the extension's own key: a signature by anything else proves something
  // about a different extension.
  const own = [...rsa, ...ecdsa].find((candidate) => extensionId(candidate.publicKey) === id)
  if (own === undefined) throw new Error('CRX is not signed by its own key')
  const key = createPublicKey({ key: own.publicKey, format: 'der', type: 'spki' })
  if (!verify('sha256', signed, key, own.signature)) throw new Error('CRX signature is invalid')
  return { id, publicKey: own.publicKey, archive }
}

interface Proof {
  publicKey: Buffer
  signature: Buffer
}

const proof = (buffer: Buffer): Proof => {
  let publicKey: Buffer = Buffer.alloc(0)
  let signature: Buffer = Buffer.alloc(0)
  for (const [field, value] of fields(buffer)) {
    if (field === 1) publicKey = value
    else if (field === 2) signature = value
  }
  return { publicKey, signature }
}

/** A protobuf message's length-delimited fields (the only kind CRX3 headers use); others skipped. */
function* fields(buffer: Buffer): Generator<[number, Buffer]> {
  let at = 0
  const varint = (): number => {
    let result = 0
    let shift = 0
    for (;;) {
      if (at >= buffer.length) throw new Error('truncated CRX header')
      const byte = buffer[at++] ?? 0
      result += (byte & 0x7f) * 2 ** shift
      if (byte < 0x80) return result
      shift += 7
    }
  }
  while (at < buffer.length) {
    const tag = varint()
    const type = tag % 8
    const field = Math.floor(tag / 8)
    if (type === 2) {
      const length = varint()
      if (at + length > buffer.length) throw new Error('truncated CRX header')
      yield [field, buffer.subarray(at, at + length)]
      at += length
    } else if (type === 0) varint()
    else if (type === 1) at += 8
    else if (type === 5) at += 4
    else throw new Error('bad CRX header')
  }
}
