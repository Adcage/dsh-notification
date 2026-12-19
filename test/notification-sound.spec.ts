import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isNotificationSoundSupported,
  playNotificationChime,
  type SoundAudioEnv,
} from '../src/client/notification-sound.ts'

interface FrequencyCall {
  readonly value: number
  readonly time: number
}

interface GainCall {
  readonly kind: 'set' | 'linear' | 'exponential'
  readonly value: number
  readonly time: number
}

interface MockAudioFixture {
  readonly AudioContext: new () => MockAudioContextInstance
  readonly instances: MockAudioContextInstance[]
}

interface MockOscillatorInstance {
  type: string
  readonly frequency: {
    value: number
    setValueAtTime: ReturnType<typeof vi.fn>
    readonly calls: FrequencyCall[]
  }
  onended: (() => void) | null
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
}

interface MockGainInstance {
  readonly gain: {
    value: number
    setValueAtTime: ReturnType<typeof vi.fn>
    linearRampToValueAtTime: ReturnType<typeof vi.fn>
    exponentialRampToValueAtTime: ReturnType<typeof vi.fn>
    readonly calls: GainCall[]
  }
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
}

interface MockAudioContextInstance {
  state: 'running' | 'suspended' | 'closed'
  currentTime: number
  readonly destination: { readonly kind: 'destination' }
  readonly oscillators: MockOscillatorInstance[]
  readonly gains: MockGainInstance[]
  resume: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
  createOscillator: ReturnType<typeof vi.fn>
  createGain: ReturnType<typeof vi.fn>
}

function createMockAudioFixture(options?: {
  readonly initialState?: 'running' | 'suspended' | 'closed'
  readonly currentTime?: number
  readonly onResume?: (ctx: MockAudioContextInstance) => Promise<void> | void
  readonly onClose?: (ctx: MockAudioContextInstance) => Promise<void> | void
  readonly onOscillatorStart?: () => void
}): MockAudioFixture {
  const instances: MockAudioContextInstance[] = []

  class MockAudioContext implements MockAudioContextInstance {
    state: 'running' | 'suspended' | 'closed' = options?.initialState ?? 'running'
    currentTime = options?.currentTime ?? 10
    readonly destination = { kind: 'destination' as const }
    readonly oscillators: MockOscillatorInstance[] = []
    readonly gains: MockGainInstance[] = []

    resume = vi.fn(async () => {
      if (options?.onResume) {
        await options.onResume(this)
        return
      }
      this.state = 'running'
    })

    close = vi.fn(async () => {
      if (options?.onClose) {
        await options.onClose(this)
        return
      }
      this.state = 'closed'
    })

    createOscillator = vi.fn(() => {
      const freqCalls: FrequencyCall[] = []
      const osc: MockOscillatorInstance = {
        type: 'sine',
        frequency: {
          value: 440,
          calls: freqCalls,
          setValueAtTime: vi.fn((value: number, time: number) => {
            freqCalls.push({ value, time })
          }),
        },
        onended: null,
        connect: vi.fn((dest: unknown) => dest),
        disconnect: vi.fn(),
        start: vi.fn(() => {
          options?.onOscillatorStart?.()
        }),
        stop: vi.fn(),
      }
      this.oscillators.push(osc)
      return osc
    })

    createGain = vi.fn(() => {
      const gainCalls: GainCall[] = []
      const gain: MockGainInstance = {
        gain: {
          value: 1,
          calls: gainCalls,
          setValueAtTime: vi.fn((value: number, time: number) => {
            gainCalls.push({ kind: 'set', value, time })
          }),
          linearRampToValueAtTime: vi.fn((value: number, time: number) => {
            gainCalls.push({ kind: 'linear', value, time })
          }),
          exponentialRampToValueAtTime: vi.fn((value: number, time: number) => {
            gainCalls.push({ kind: 'exponential', value, time })
          }),
        },
        connect: vi.fn((dest: unknown) => dest),
        disconnect: vi.fn(),
      }
      this.gains.push(gain)
      return gain
    })

    constructor() {
      instances.push(this)
    }
  }

  return { AudioContext: MockAudioContext, instances }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('notification sound chime', () => {
  it('detects support across AudioContext, webkitAudioContext, and unsupported environments', () => {
    const fixture = createMockAudioFixture()

    expect(isNotificationSoundSupported({})).toBe(false)
    expect(isNotificationSoundSupported({ AudioContext: null, webkitAudioContext: 'invalid' })).toBe(false)
    expect(isNotificationSoundSupported({ AudioContext: fixture.AudioContext })).toBe(true)
    expect(isNotificationSoundSupported({ webkitAudioContext: fixture.AudioContext })).toBe(true)
  })

  it('returns unsupported when neither AudioContext nor webkitAudioContext exists', async () => {
    const env: SoundAudioEnv = {}
    const result = await playNotificationChime(env)
    expect(result).toEqual({ ok: false, reason: 'unsupported' })
  })

  it('plays a subtle two-note chime (~587Hz -> ~880Hz, ~220ms) on a running AudioContext and closes on ended', async () => {
    const fixture = createMockAudioFixture({ initialState: 'running', currentTime: 1.5 })

    const result = await playNotificationChime({ AudioContext: fixture.AudioContext })

    expect(result).toEqual({ ok: true })
    expect(fixture.instances).toHaveLength(1)

    const ctx = fixture.instances[0]!
    expect(ctx.resume).not.toHaveBeenCalled()
    expect(ctx.oscillators).toHaveLength(1)
    expect(ctx.gains).toHaveLength(1)

    const osc = ctx.oscillators[0]!
    const gain = ctx.gains[0]!

    expect(osc.connect).toHaveBeenCalledWith(gain)
    expect(gain.connect).toHaveBeenCalledWith(ctx.destination)

    // Verify two-note frequency progression (~587Hz -> ~880Hz)
    expect(osc.frequency.calls.length).toBeGreaterThanOrEqual(2)
    expect(osc.frequency.calls[0]!.value).toBeCloseTo(587.33, 0)
    expect(osc.frequency.calls[0]!.time).toBeCloseTo(1.5, 4)
    expect(osc.frequency.calls[1]!.value).toBeCloseTo(880, 0)
    expect(osc.frequency.calls[1]!.time).toBeGreaterThan(1.5)
    expect(osc.frequency.calls[1]!.time).toBeLessThan(1.72)

    // Verify gentle gain envelope (never blasts full volume 1.0)
    expect(gain.gain.calls.length).toBeGreaterThanOrEqual(3)
    const maxGain = Math.max(...gain.gain.calls.map((c) => c.value))
    expect(maxGain).toBeGreaterThan(0)
    expect(maxGain).toBeLessThanOrEqual(0.2)

    // Verify ~220ms playback duration
    expect(osc.start).toHaveBeenCalledWith(1.5)
    expect(osc.stop).toHaveBeenCalledTimes(1)
    const stopTime = osc.stop.mock.calls[0]![0] as number
    expect(stopTime - 1.5).toBeCloseTo(0.22, 2)

    // Context stays open during playback and closes cleanly once ended
    expect(ctx.close).not.toHaveBeenCalled()
    expect(typeof osc.onended).toBe('function')
    osc.onended?.()
    expect(ctx.close).toHaveBeenCalledTimes(1)
    expect(osc.disconnect).toHaveBeenCalledTimes(1)
    expect(gain.disconnect).toHaveBeenCalledTimes(1)

    // Subsequent ended callbacks are idempotent
    osc.onended?.()
    expect(ctx.close).toHaveBeenCalledTimes(1)
  })

  it('supports webkitAudioContext fallback and closes via fallback timer if onended never fires', async () => {
    vi.useFakeTimers()
    const fixture = createMockAudioFixture({ initialState: 'running', currentTime: 0 })

    const result = await playNotificationChime({ webkitAudioContext: fixture.AudioContext })
    expect(result).toEqual({ ok: true })

    const ctx = fixture.instances[0]!
    expect(ctx.close).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    expect(ctx.close).toHaveBeenCalledTimes(1)

    // Late onended after fallback timer must not double-close
    ctx.oscillators[0]!.onended?.()
    expect(ctx.close).toHaveBeenCalledTimes(1)
  })

  it('resumes a suspended AudioContext when allowed, plays cleanly, and closes after playback', async () => {
    const fixture = createMockAudioFixture({
      initialState: 'suspended',
      onResume: (ctx) => {
        ctx.state = 'running'
      },
    })

    const result = await playNotificationChime({ AudioContext: fixture.AudioContext })

    expect(result).toEqual({ ok: true })
    const ctx = fixture.instances[0]!
    expect(ctx.resume).toHaveBeenCalledTimes(1)
    expect(ctx.oscillators).toHaveLength(1)
    expect(ctx.oscillators[0]!.start).toHaveBeenCalledTimes(1)

    ctx.oscillators[0]!.onended?.()
    expect(ctx.close).toHaveBeenCalledTimes(1)
  })

  it('returns autoplay-blocked and safely closes ctx when resume throws NotAllowedError', async () => {
    const notAllowed = Object.assign(new Error('The play() request was not allowed'), {
      name: 'NotAllowedError',
    })
    const fixture = createMockAudioFixture({
      initialState: 'suspended',
      onResume: async () => {
        throw notAllowed
      },
    })

    const result = await playNotificationChime({ AudioContext: fixture.AudioContext })

    expect(result).toEqual({ ok: false, reason: 'autoplay-blocked' })
    const ctx = fixture.instances[0]!
    expect(ctx.resume).toHaveBeenCalledTimes(1)
    expect(ctx.createOscillator).not.toHaveBeenCalled()
    expect(ctx.close).toHaveBeenCalledTimes(1)
  })

  it('returns autoplay-blocked and safely closes ctx when resume resolves but state stays suspended', async () => {
    const fixture = createMockAudioFixture({
      initialState: 'suspended',
      onResume: async () => {
        // State intentionally remains 'suspended'
      },
    })

    const result = await playNotificationChime({ AudioContext: fixture.AudioContext })

    expect(result).toEqual({ ok: false, reason: 'autoplay-blocked' })
    const ctx = fixture.instances[0]!
    expect(ctx.resume).toHaveBeenCalledTimes(1)
    expect(ctx.createOscillator).not.toHaveBeenCalled()
    expect(ctx.close).toHaveBeenCalledTimes(1)
  })

  it('returns failed and immediately closes ctx on unexpected scheduling or close errors without unhandled rejections', async () => {
    const fixture = createMockAudioFixture({
      initialState: 'running',
      onOscillatorStart: () => {
        throw new Error('audio graph failure')
      },
      onClose: async () => {
        throw new Error('close rejected')
      },
    })

    const result = await playNotificationChime({ AudioContext: fixture.AudioContext })

    expect(result).toEqual({ ok: false, reason: 'failed' })
    const ctx = fixture.instances[0]!
    expect(ctx.close).toHaveBeenCalledTimes(1)
  })

  it('returns failed when resume throws a non-NotAllowedError error', async () => {
    const fixture = createMockAudioFixture({
      initialState: 'suspended',
      onResume: async () => {
        throw new Error('hardware device disconnected')
      },
    })

    const result = await playNotificationChime({ AudioContext: fixture.AudioContext })

    expect(result).toEqual({ ok: false, reason: 'failed' })
    expect(fixture.instances[0]!.close).toHaveBeenCalledTimes(1)
  })

  it('swallows rejected close() after normal playback without unhandled rejections', async () => {
    const fixture = createMockAudioFixture({
      initialState: 'running',
      onClose: async () => {
        throw new Error('already closed')
      },
    })

    const result = await playNotificationChime({ AudioContext: fixture.AudioContext })
    expect(result).toEqual({ ok: true })

    // Triggering onended must not throw or produce an unhandled promise rejection
    expect(() => fixture.instances[0]!.oscillators[0]!.onended?.()).not.toThrow()
    await Promise.resolve()
    expect(fixture.instances[0]!.close).toHaveBeenCalledTimes(1)
  })
})
