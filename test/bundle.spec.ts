import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT_DIR = new URL('../', import.meta.url)
const PACKAGE_JSON_PATH = fileURLToPath(new URL('package.json', ROOT_DIR))
const PATCH_PATH = fileURLToPath(new URL('cordis.patch.yml', ROOT_DIR))
const HOST_ENTRY_PATH = fileURLToPath(new URL('lib/index.js', ROOT_DIR))
const CLIENT_BUNDLE_PATH = fileURLToPath(new URL('lib/client.js', ROOT_DIR))

interface LoaderEntry {
  id: string
  factory: (require: (specifier: string) => unknown) => Record<string, unknown>
}

function readPackageManifest(): Record<string, unknown> {
  return JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8')) as Record<string, unknown>
}

function loadClientBundle(): { id: string; exports: Record<string, unknown> } {
  expect(existsSync(CLIENT_BUNDLE_PATH), 'lib/client.js must exist before running bundle tests').toBe(true)

  let entry: LoaderEntry | undefined
  const globals = globalThis as { window?: unknown }
  const previous = globals.window
  globals.window = {
    __ModuleLoader__: {
      load: (candidate: LoaderEntry) => {
        entry = candidate
      },
    },
  }

  try {
    const requireFromBundle = createRequire(CLIENT_BUNDLE_PATH)
    new Function(readFileSync(CLIENT_BUNDLE_PATH, 'utf8'))()
    expect(entry, 'client bundle must register through window.__ModuleLoader__.load').toBeDefined()
    const captured = entry as LoaderEntry
    return {
      id: captured.id,
      exports: captured.factory((specifier) => requireFromBundle(specifier)),
    }
  } finally {
    if (previous === undefined) delete globals.window
    else globals.window = previous
  }
}

describe('bundle verification', () => {
  it('bundle_identity: manifest, patch row, host exports, and built files agree on @adcage/dsh-notification', async () => {
    const manifest = readPackageManifest()
    const exportsMap = manifest.exports as Record<string, unknown> | undefined
    const dsh = manifest.dsh as { bundle?: { patch?: string }; client?: { platform?: string } } | undefined
    const files = manifest.files as string[] | undefined

    expect(manifest.name).toBe('@adcage/dsh-notification')
    expect(dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(dsh?.client?.platform).toBe('web')
    expect(exportsMap?.['.']).toBeDefined()
    expect(exportsMap?.['./client']).toBe('./lib/client.js')
    expect(exportsMap?.['./cordis.patch.yml']).toBe('./cordis.patch.yml')
    expect(exportsMap?.['./package.json']).toBe('./package.json')
    expect(files).toContain('lib')
    expect(files).toContain('cordis.patch.yml')
    expect(files).toContain('LICENSE')

    expect(existsSync(PATCH_PATH), 'cordis.patch.yml must exist').toBe(true)
    const patchText = readFileSync(PATCH_PATH, 'utf8')
    expect(patchText).toMatch(/^\s*-\s*id:\s*dsh-notification\s*$/m)
    expect(patchText).toMatch(/^\s*name:\s*['"]?@adcage\/dsh-notification['"]?\s*$/m)

    expect(existsSync(HOST_ENTRY_PATH), 'lib/index.js must exist before running bundle tests').toBe(true)
    const hostModule = (await import(new URL('lib/index.js', ROOT_DIR).href)) as Record<string, unknown>
    expect(hostModule.name).toBe('dsh-notification')
    expect(typeof hostModule.apply).toBe('function')
  }, 15_000)

  it('client_factory: built client bundle registers under package name and materializes cleanly', () => {
    const { id, exports } = loadClientBundle()

    expect(id).toBe('@adcage/dsh-notification')
    expect(typeof exports.apply).toBe('function')

    const source = readFileSync(CLIENT_BUNDLE_PATH, 'utf8')
    expect(source).not.toContain('__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED')
  })
})
