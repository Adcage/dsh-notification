/**
 * Synthesized client-side notification chime using the Web Audio API.
 *
 * Uses zero external audio assets, respects browser autoplay policies without
 * throwing unhandled rejections, and cleans up AudioContext instances after
 * playback completes or on error.
 */

export type NotificationSoundResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'unsupported' | 'autoplay-blocked' | 'failed' }

export interface SoundAudioEnv {
  readonly AudioContext?: unknown
  readonly webkitAudioContext?: unknown
}

interface AudioParamLike {
  value?: number
  setValueAtTime?: (value: number, startTime: number) => unknown
  linearRampToValueAtTime?: (value: number, endTime: number) => unknown
  exponentialRampToValueAtTime?: (value: number, endTime: number) => unknown
}

interface AudioNodeLike {
  connect(destination: unknown): unknown
  disconnect?: () => void
}

interface OscillatorNodeLike extends AudioNodeLike {
  type?: string
  readonly frequency: AudioParamLike
  onended?: (() => void) | null
  start(when?: number): void
  stop(when?: number): void
}

interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike
}

interface AudioContextLike {
  readonly state?: string
  readonly currentTime?: number
  readonly destination?: unknown
  resume?: () => Promise<void> | void
  close?: () => Promise<void> | void
  createOscillator?: () => OscillatorNodeLike
  createGain?: () => GainNodeLike
}

type AudioContextConstructor = new () => AudioContextLike

const FIRST_NOTE_HZ = 587.33 // D5
const SECOND_NOTE_HZ = 880 // A5
const SECOND_NOTE_OFFSET_SEC = 0.095
const CHIME_DURATION_SEC = 0.22
const PEAK_GAIN = 0.08
const MID_GAIN = 0.035
const SILENCE_GAIN = 0.0001
const CHIME_CLEANUP_DELAY_MS = 320

function resolveAudioContextConstructor(env?: SoundAudioEnv): AudioContextConstructor | undefined {
  const source = env ?? (globalThis as unknown as SoundAudioEnv)
  if (!source || typeof source !== 'object') return undefined

  try {
    if (typeof source.AudioContext === 'function') {
      return source.AudioContext as AudioContextConstructor
    }
  } catch {
    // Ignore hostile property getters
  }

  try {
    if (typeof source.webkitAudioContext === 'function') {
      return source.webkitAudioContext as AudioContextConstructor
    }
  } catch {
    // Ignore hostile property getters
  }

  return undefined
}

function isNotAllowedError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  return 'name' in error && (error as { readonly name?: unknown }).name === 'NotAllowedError'
}

async function safeCloseAudioContext(ctx: AudioContextLike | null | undefined): Promise<void> {
  if (!ctx || typeof ctx.close !== 'function' || ctx.state === 'closed') return
  try {
    await Promise.resolve(ctx.close())
  } catch {
    // Best-effort cleanup; never surface close errors as unhandled rejections.
  }
}

function setParamAtTime(param: AudioParamLike, value: number, time: number): void {
  if (typeof param.setValueAtTime === 'function') {
    param.setValueAtTime(value, time)
    return
  }
  param.value = value
}

function rampParamToTime(param: AudioParamLike, value: number, endTime: number): void {
  if (typeof param.exponentialRampToValueAtTime === 'function') {
    param.exponentialRampToValueAtTime(value, endTime)
    return
  }
  if (typeof param.linearRampToValueAtTime === 'function') {
    param.linearRampToValueAtTime(value, endTime)
    return
  }
  setParamAtTime(param, value, endTime)
}

function safeDisconnect(node: AudioNodeLike | null | undefined): void {
  if (!node || typeof node.disconnect !== 'function') return
  try {
    node.disconnect()
  } catch {
    // Best-effort cleanup.
  }
}

export function isNotificationSoundSupported(env?: SoundAudioEnv): boolean {
  return resolveAudioContextConstructor(env) !== undefined
}

export async function playNotificationChime(env?: SoundAudioEnv): Promise<NotificationSoundResult> {
  const AudioContextCtor = resolveAudioContextConstructor(env)
  if (!AudioContextCtor) {
    return { ok: false, reason: 'unsupported' }
  }

  let ctx: AudioContextLike
  try {
    ctx = new AudioContextCtor()
  } catch (error) {
    return { ok: false, reason: isNotAllowedError(error) ? 'autoplay-blocked' : 'failed' }
  }

  if (ctx.state === 'suspended') {
    if (typeof ctx.resume !== 'function') {
      await safeCloseAudioContext(ctx)
      return { ok: false, reason: 'autoplay-blocked' }
    }

    try {
      await Promise.resolve(ctx.resume())
    } catch (error) {
      await safeCloseAudioContext(ctx)
      return { ok: false, reason: isNotAllowedError(error) ? 'autoplay-blocked' : 'failed' }
    }

    if (ctx.state === 'suspended') {
      await safeCloseAudioContext(ctx)
      return { ok: false, reason: 'autoplay-blocked' }
    }
  }

  if (ctx.state === 'closed') {
    return { ok: false, reason: 'failed' }
  }

  if (typeof ctx.createOscillator !== 'function' || typeof ctx.createGain !== 'function' || ctx.destination === undefined) {
    await safeCloseAudioContext(ctx)
    return { ok: false, reason: 'unsupported' }
  }

  let osc: OscillatorNodeLike | null = null
  let gain: GainNodeLike | null = null
  let cleanupTimer: ReturnType<typeof setTimeout> | undefined
  let cleanedUp = false

  const cleanupAfterPlayback = (): void => {
    if (cleanedUp) return
    cleanedUp = true
    if (cleanupTimer !== undefined) {
      clearTimeout(cleanupTimer)
      cleanupTimer = undefined
    }
    safeDisconnect(osc)
    safeDisconnect(gain)
    void safeCloseAudioContext(ctx)
  }

  try {
    const now = typeof ctx.currentTime === 'number' && Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0
    osc = ctx.createOscillator()
    gain = ctx.createGain()

    osc.type = 'sine'
    setParamAtTime(osc.frequency, FIRST_NOTE_HZ, now)
    setParamAtTime(osc.frequency, SECOND_NOTE_HZ, now + SECOND_NOTE_OFFSET_SEC)

    setParamAtTime(gain.gain, SILENCE_GAIN, now)
    rampParamToTime(gain.gain, PEAK_GAIN, now + 0.015)
    rampParamToTime(gain.gain, MID_GAIN, now + SECOND_NOTE_OFFSET_SEC - 0.005)
    rampParamToTime(gain.gain, PEAK_GAIN, now + SECOND_NOTE_OFFSET_SEC + 0.015)
    rampParamToTime(gain.gain, SILENCE_GAIN, now + CHIME_DURATION_SEC)

    osc.connect(gain)
    gain.connect(ctx.destination)

    osc.onended = () => {
      cleanupAfterPlayback()
    }

    osc.start(now)
    osc.stop(now + CHIME_DURATION_SEC)

    cleanupTimer = setTimeout(cleanupAfterPlayback, CHIME_CLEANUP_DELAY_MS)
    if (
      typeof cleanupTimer === 'object' &&
      cleanupTimer !== null &&
      'unref' in cleanupTimer &&
      typeof cleanupTimer.unref === 'function'
    ) {
      cleanupTimer.unref()
    }

    return { ok: true }
  } catch {
    if (cleanupTimer !== undefined) {
      clearTimeout(cleanupTimer)
      cleanupTimer = undefined
    }
    cleanedUp = true
    safeDisconnect(osc)
    safeDisconnect(gain)
    await safeCloseAudioContext(ctx)
    return { ok: false, reason: 'failed' }
  }
}
