/**
 * Host-side VAPID P-256 keypair generator and atomic persistent store.
 *
 * Generates RFC 8292 P-256 (prime256v1) EC keys using built-in `node:crypto`,
 * persists them atomically with best-effort 0o600 permissions, and redacts
 * `privateKey` from stringification, JSON serialization, inspection, and errors.
 */

import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { inspect } from 'node:util'

export const DEFAULT_VAPID_SUBJECT = 'mailto:dsh-notification@localhost.invalid'

export interface VapidKeyPair {
  /** Base64url-encoded 65-byte uncompressed P-256 point (0x04 || x || y). */
  readonly publicKey: string
  /** Base64url-encoded 32-byte raw P-256 private scalar (d). */
  readonly privateKey: string
  /** VAPID contact subject (mailto: or https://). */
  readonly subject: string
}

export interface VapidStoreOptions {
  readonly filePath?: string
  readonly subject?: string
}

interface PersistedVapidPayload {
  readonly version: 1
  readonly publicKey: string
  readonly privateKey: string
  readonly subject: string
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/
const CONTROL_OR_SPACE_RE = /[\s\x00-\x1f\x7f]/
const MAX_SUBJECT_LENGTH = 256

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function validateSubject(rawSubject: string): string {
  const subject = rawSubject.trim()
  if (
    subject.length === 0 ||
    subject.length > MAX_SUBJECT_LENGTH ||
    CONTROL_OR_SPACE_RE.test(subject)
  ) {
    throw new Error('Invalid VAPID subject')
  }
  if (!subject.startsWith('mailto:') && !subject.startsWith('https://')) {
    throw new Error('VAPID subject must use mailto: or https://')
  }
  return subject
}

function padCoordinateBytes(base64url: string, expectedBytes: number): Buffer {
  if (!BASE64URL_RE.test(base64url)) {
    throw new Error('Invalid EC JWK coordinate encoding')
  }
  const decoded = Buffer.from(base64url, 'base64url')
  if (decoded.length === expectedBytes) return decoded
  if (decoded.length < expectedBytes) {
    const padded = Buffer.alloc(expectedBytes)
    decoded.copy(padded, expectedBytes - decoded.length)
    return padded
  }
  throw new Error('Invalid EC JWK coordinate length')
}

function createRedactedKeyPair(
  publicKey: string,
  privateKey: string,
  subject: string,
): VapidKeyPair {
  const pair: VapidKeyPair = { publicKey, privateKey, subject }
  Object.defineProperties(pair, {
    toJSON: {
      enumerable: false,
      value() {
        return { publicKey, subject }
      },
    },
    toString: {
      enumerable: false,
      value() {
        return '[VapidKeyPair]'
      },
    },
    [inspect.custom]: {
      enumerable: false,
      value() {
        return '[VapidKeyPair]'
      },
    },
  })
  return Object.freeze(pair)
}

function validateVapidKeyPair(
  publicKey: unknown,
  privateKey: unknown,
  subject: unknown,
): VapidKeyPair {
  if (typeof publicKey !== 'string' || !BASE64URL_RE.test(publicKey)) {
    throw new Error('Invalid VAPID public key')
  }
  if (typeof privateKey !== 'string' || !BASE64URL_RE.test(privateKey)) {
    throw new Error('Invalid VAPID private key')
  }
  if (typeof subject !== 'string') {
    throw new Error('Invalid VAPID subject')
  }

  const validSubject = validateSubject(subject)
  const pubBytes = Buffer.from(publicKey, 'base64url')
  const privBytes = Buffer.from(privateKey, 'base64url')

  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('Invalid VAPID public key format')
  }
  if (privBytes.length !== 32) {
    throw new Error('Invalid VAPID private key format')
  }

  const x = pubBytes.subarray(1, 33).toString('base64url')
  const y = pubBytes.subarray(33, 65).toString('base64url')
  const d = privBytes.toString('base64url')

  try {
    const privKeyObj = createPrivateKey({
      key: { kty: 'EC', crv: 'P-256', x, y, d },
      format: 'jwk',
    })
    const derivedPub = createPublicKey(privKeyObj).export({ format: 'jwk' })
    if (
      typeof derivedPub.x !== 'string' ||
      typeof derivedPub.y !== 'string' ||
      padCoordinateBytes(derivedPub.x, 32).compare(pubBytes.subarray(1, 33)) !== 0 ||
      padCoordinateBytes(derivedPub.y, 32).compare(pubBytes.subarray(33, 65)) !== 0
    ) {
      throw new Error('VAPID keypair mismatch')
    }
  } catch {
    throw new Error('Invalid persisted VAPID keypair')
  }

  return createRedactedKeyPair(publicKey, privateKey, validSubject)
}

/** Generate a fresh P-256 VAPID keypair using Node's built-in crypto module. */
export function generateVapidKeyPair(subject = DEFAULT_VAPID_SUBJECT): VapidKeyPair {
  const validSubject = validateSubject(subject)
  const { privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  })

  const jwk = privateKey.export({ format: 'jwk' })
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string' || typeof jwk.d !== 'string') {
    throw new Error('Failed to export generated P-256 JWK')
  }

  const xBytes = padCoordinateBytes(jwk.x, 32)
  const yBytes = padCoordinateBytes(jwk.y, 32)
  const dBytes = padCoordinateBytes(jwk.d, 32)

  const uncompressedPoint = Buffer.concat([Buffer.from([0x04]), xBytes, yBytes])
  return createRedactedKeyPair(
    uncompressedPoint.toString('base64url'),
    dBytes.toString('base64url'),
    validSubject,
  )
}

async function atomicWriteRestrictedFile(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 })
    await chmod(tmpPath, 0o600).catch(() => undefined)
    await rename(tmpPath, filePath)
    await chmod(filePath, 0o600).catch(() => undefined)
  } catch {
    await unlink(tmpPath).catch(() => undefined)
    throw new Error('Failed to persist VAPID keypair')
  }
}

export class VapidStore {
  private readonly filePath?: string
  private readonly subject: string
  private readonly hasExplicitSubject: boolean
  private cached: VapidKeyPair | undefined
  private pendingLoad: Promise<VapidKeyPair> | undefined

  constructor(options?: VapidStoreOptions) {
    this.filePath = options?.filePath
    this.hasExplicitSubject = options?.subject !== undefined
    this.subject = validateSubject(options?.subject ?? DEFAULT_VAPID_SUBJECT)
  }

  async getKeyPair(): Promise<VapidKeyPair> {
    if (this.cached) return this.cached
    if (!this.pendingLoad) {
      this.pendingLoad = this.loadOrGenerate().finally(() => {
        this.pendingLoad = undefined
      })
    }
    return this.pendingLoad
  }

  async getPublicKey(): Promise<string> {
    const pair = await this.getKeyPair()
    return pair.publicKey
  }

  toJSON(): { readonly publicKey: string | null; readonly subject: string } {
    return {
      publicKey: this.cached?.publicKey ?? null,
      subject: this.subject,
    }
  }

  toString(): string {
    return '[VapidStore]'
  }

  [inspect.custom](): string {
    return '[VapidStore]'
  }

  private async loadOrGenerate(): Promise<VapidKeyPair> {
    if (this.filePath) {
      const existing = await this.tryLoadFromDisk(this.filePath)
      if (existing) {
        this.cached = existing
        return existing
      }
    }

    const generated = generateVapidKeyPair(this.subject)
    if (this.filePath) {
      const serialized: PersistedVapidPayload = {
        version: 1,
        publicKey: generated.publicKey,
        privateKey: generated.privateKey,
        subject: generated.subject,
      }
      await atomicWriteRestrictedFile(this.filePath, `${JSON.stringify(serialized, null, 2)}\n`)
    }
    this.cached = generated
    return generated
  }

  private async tryLoadFromDisk(filePath: string): Promise<VapidKeyPair | undefined> {
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT') return undefined
      throw new Error('Failed to read persisted VAPID keypair')
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error('Failed to parse persisted VAPID keypair')
    }

    if (!isPlainRecord(parsed)) {
      throw new Error('Invalid persisted VAPID keypair structure')
    }

    const effectiveSubject = this.hasExplicitSubject
      ? this.subject
      : typeof parsed.subject === 'string'
        ? parsed.subject
        : this.subject

    return validateVapidKeyPair(parsed.publicKey, parsed.privateKey, effectiveSubject)
  }
}
