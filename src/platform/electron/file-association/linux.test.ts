// ============================================================================
// linux.test.ts -- MIME association via mimeapps.list + .desktop (D-M7-12)
// Real fs against a temporary HOME.
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createLinuxAdapter,
  desktopFilePath,
  mimeAppsPath,
  buildExecValue,
  updateMimeApps,
  writeDesktopFile,
  clearLinuxAssociations,
  STATIC_DEFAULT_MIME_TYPES,
  AssociationError,
  type LinuxAssocDeps,
} from './linux'

let home: string
let logs: string[]
let deps: LinuxAssocDeps

function readMimeApps(): string {
  return fs.readFileSync(mimeAppsPath(deps), 'utf-8')
}

function keyOf(content: string, mime: string): string | null {
  const prefix = `${mime}=`
  for (const line of content.split(/\r?\n/)) {
    if (line.startsWith(prefix)) return line.slice(prefix.length)
  }
  return null
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-linux-assoc-'))
  logs = []
  deps = {
    fs,
    homedir: () => home,
    env: {},
    execPath: '/opt/OncePad/oncepad',
    runTool: async () => {},
    log: (line) => logs.push(line),
  }
})

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

describe('first write', () => {
  it('creates mimeapps.list; writeDesktopFile creates OncePad.desktop atomically', async () => {
    await updateMimeApps(deps, ['text/markdown'], true)
    expect(readMimeApps()).toContain('[Default Applications]')
    expect(readMimeApps()).toContain('text/markdown=OncePad.desktop;')
    await writeDesktopFile(deps, ['text/markdown'])
    const dp = desktopFilePath(deps)
    expect(fs.existsSync(dp)).toBe(true)
    const content = fs.readFileSync(dp, 'utf-8')
    expect(content).toContain('[Desktop Entry]')
    expect(content).toContain('Exec="/opt/OncePad/oncepad" %F')
    expect(content).toContain('text/markdown')
    // no temp leftovers next to the desktop file
    const leftovers = fs.readdirSync(path.dirname(dp)).filter((f) => f.includes('.tmp-'))
    expect(leftovers).toHaveLength(0)
  })
})

describe('enable puts OncePad first, keeps user order', () => {
  it('prepends OncePad.desktop to an existing list, leaves other keys', async () => {
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    fs.writeFileSync(
      mimeAppsPath(deps),
      '# my comment\n[Default Applications]\ntext/markdown=vim.desktop;gedit.desktop;\napplication/json=kate.desktop;\n',
    )
    await updateMimeApps(deps, ['application/json'], true)
    const out = readMimeApps()
    expect(out).toContain('application/json=OncePad.desktop;kate.desktop;')
    expect(out).toContain('text/markdown=vim.desktop;gedit.desktop;')
    expect(out).toContain('# my comment')
  })
})

describe('disable removes only our entry', () => {
  it('keeps the key with remaining entries', async () => {
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    fs.writeFileSync(
      mimeAppsPath(deps),
      '[Default Applications]\ntext/markdown=OncePad.desktop;vim.desktop;gedit.desktop;\n',
    )
    await updateMimeApps(deps, ['text/markdown'], false)
    expect(readMimeApps()).toContain('text/markdown=vim.desktop;gedit.desktop;')
  })

  it('deletes the key when the list becomes empty; keeps other keys', async () => {
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    fs.writeFileSync(
      mimeAppsPath(deps),
      '[Default Applications]\ntext/csv=OncePad.desktop;\ntext/plain=gedit.desktop;\n',
    )
    await updateMimeApps(deps, ['text/csv'], false)
    const out = readMimeApps()
    expect(out).not.toContain('text/csv')
    expect(out).toContain('text/plain=gedit.desktop;')
  })
})

describe('comments and other sections survive', () => {
  it('keeps comments and [Added Associations] byte-for-byte', async () => {
    const raw = '# top comment\n[Added Associations]\napplication/x-demo=foo.desktop;\n[Default Applications]\ntext/markdown=a.desktop;\n'
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    fs.writeFileSync(mimeAppsPath(deps), raw)
    await updateMimeApps(deps, ['text/markdown'], true)
    const out = readMimeApps()
    expect(out).toContain('# top comment')
    expect(out).toContain('[Added Associations]\napplication/x-demo=foo.desktop;')
    expect(out).toContain('text/markdown=OncePad.desktop;a.desktop;')
  })
})

describe('corrupted file -> .bak keeps old bytes, new file rebuilt', () => {
  it('backs up corrupted content and rebuilds a valid structure', async () => {
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    const garbage = '[Default Applications]\u0000garbage\r\nno-equals-line\n'
    fs.writeFileSync(mimeAppsPath(deps), garbage)
    await updateMimeApps(deps, ['text/markdown'], true)
    const bak = fs.readFileSync(`${mimeAppsPath(deps)}.bak`, 'utf-8')
    expect(bak).toBe(garbage)
    const out = readMimeApps()
    expect(out).toContain('[Default Applications]')
    expect(out).toContain('text/markdown=OncePad.desktop;')
  })
})

describe('missing keys land inside [Default Applications] (B-P1-1)', () => {
  function parseSections (content: string): Record<string, string[]> {
    const sections: Record<string, string[]> = { '': [] }
    let cur = ''
    for (const line of content.split(/\r?\n/)) {
      const m = line.match(/^\s*\[([^\]]+)\]\s*$/)
      if (m) { cur = m[1]; sections[cur] = sections[cur] ?? []; continue }
      sections[cur].push(line)
    }
    return sections
  }

  it('Default first + Added Associations last: new key goes into Default, Added kept verbatim', async () => {
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    const raw = '[Default Applications]\ntext/markdown=a.desktop;\n[Added Associations]\napplication/x-demo=foo.desktop;\n'
    fs.writeFileSync(mimeAppsPath(deps), raw)
    await updateMimeApps(deps, ['application/json'], true)
    const out = readMimeApps()
    const sections = parseSections(out)
    expect(sections['Default Applications']).toContain('application/json=OncePad.desktop;')
    expect(sections['Default Applications'].join('\n')).not.toContain('Added')
    // [Added Associations] section content byte-for-byte after the new key
    const addedIdx = out.indexOf('[Added Associations]')
    const jsonIdx = out.indexOf('application/json=OncePad.desktop;')
    expect(jsonIdx).toBeGreaterThan(-1)
    expect(jsonIdx).toBeLessThan(addedIdx)
    expect(out).toContain('[Added Associations]\napplication/x-demo=foo.desktop;\n')
  })

  it('Default in the middle (other sections before and after): new key stays inside Default', async () => {
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    const raw = '[Added Associations]\napplication/x-demo=foo.desktop;\n[Default Applications]\ntext/markdown=a.desktop;\n[Default Cached]\nx=y;\n'
    fs.writeFileSync(mimeAppsPath(deps), raw)
    await updateMimeApps(deps, ['application/json'], true)
    const out = readMimeApps()
    const sections = parseSections(out)
    expect(sections['Default Applications']).toContain('application/json=OncePad.desktop;')
    expect(sections['Default Cached'].filter((l) => l.trim().length > 0)).toEqual(['x=y;'])
    const jsonIdx = out.indexOf('application/json=OncePad.desktop;')
    const cachedIdx = out.indexOf('[Default Cached]')
    expect(jsonIdx).toBeGreaterThan(-1)
    expect(jsonIdx).toBeLessThan(cachedIdx)
    expect(out).toContain('[Added Associations]\napplication/x-demo=foo.desktop;\n')
  })

  it('corrupted file rebuilt with Default first: missing keys still go into the Default section', async () => {
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    const garbage = '[Default Applications]\u0000garbage\r\nno-equals-line\r\n'
    fs.writeFileSync(mimeAppsPath(deps), garbage)
    await updateMimeApps(deps, ['text/markdown'], true)
    const out = readMimeApps()
    const sections = parseSections(out)
    expect(sections['Default Applications']).toContain('text/markdown=OncePad.desktop;')
  })
})

describe('.desktop fixed keys + hicolor icon (B-P2-2)', () => {
  function hicolorIcon(h: string): string {
    return path.join(h, '.local', 'share', 'icons', 'hicolor', '32x32', 'apps', 'oncepad.png')
  }

  it('writes StartupWMClass / Categories / Icon keys into the desktop entry', async () => {
    await writeDesktopFile(deps, ['text/markdown'])
    const c = fs.readFileSync(desktopFilePath(deps), 'utf-8')
    expect(c).toContain('StartupWMClass=OncePad')
    expect(c).toContain('Categories=Utility;TextEditor;')
    expect(c).toContain('Icon=oncepad')
  })

  it('copies the injected icon to hicolor 32x32 when the source exists', async () => {
    const src = path.join(home, 'icon-src', 'tray-icon.png')
    fs.mkdirSync(path.dirname(src), { recursive: true })
    fs.writeFileSync(src, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))
    const d = { ...deps, iconSourcePath: src }
    await writeDesktopFile(d, ['text/markdown'])
    const dst = hicolorIcon(home)
    expect(fs.existsSync(dst)).toBe(true)
    expect(fs.readFileSync(dst).equals(fs.readFileSync(src))).toBe(true)
    // no temp leftovers next to the icon
    const leftovers = fs.readdirSync(path.dirname(dst)).filter((f) => f !== 'oncepad.png')
    expect(leftovers).toHaveLength(0)
  })

  it('skips the copy when the source is missing; .desktop still writes Icon=oncepad', async () => {
    const d = { ...deps, iconSourcePath: path.join(home, 'missing', 'tray-icon.png') }
    await expect(writeDesktopFile(d, ['text/markdown'])).resolves.toBeUndefined()
    expect(fs.readFileSync(desktopFilePath(d), 'utf-8')).toContain('Icon=oncepad')
    expect(fs.existsSync(hicolorIcon(home))).toBe(false)
  })

  it('clear removes the copied hicolor icon', async () => {
    const dst = hicolorIcon(home)
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.writeFileSync(dst, 'x')
    await clearLinuxAssociations(deps, ['text/markdown'])
    expect(fs.existsSync(dst)).toBe(false)
  })
})

describe('write hardening (B-P2-2②③)', () => {
  it('② retries with a fresh tmp name when the first write hits EEXIST (flag wx)', async () => {
    const realWrite = fs.promises.writeFile.bind(fs.promises)
    let writeCalls = 0
    const d = {
      ...deps,
      fs: {
        ...fs,
        promises: new Proxy(fs.promises, {
          get (t, p, recv) {
            if (p === 'writeFile') {
              return async (p2: Parameters<typeof fs.promises.writeFile>[0], data: Parameters<typeof fs.promises.writeFile>[1], opts: Parameters<typeof fs.promises.writeFile>[2]) => {
                writeCalls++
                if (writeCalls === 1) {
                  const e = new Error('EEXIST') as Error & { code?: string }
                  e.code = 'EEXIST'
                  throw e
                }
                return realWrite(p2, data, opts)
              }
            }
            return Reflect.get(t, p, recv)
          },
        }),
      },
    }
    await updateMimeApps(d, ['text/markdown'], true)
    expect(writeCalls).toBe(2) // collided once -> new tmp name -> success
    expect(readMimeApps()).toContain('text/markdown=OncePad.desktop;')
  })

  it('③ concurrent enables of two groups both survive (serialized read-modify-write)', async () => {
    await Promise.all([
      updateMimeApps(deps, ['text/markdown'], true),
      updateMimeApps(deps, ['text/csv'], true),
    ])
    const out = readMimeApps()
    expect(out).toContain('text/markdown=OncePad.desktop;')
    expect(out).toContain('text/csv=OncePad.desktop;')
  })
})

describe('invalid MIME is rejected', () => {
  it('throws AssociationError E_INVALID_MIME and writes nothing', async () => {
    await expect(updateMimeApps(deps, ['bad mime\n'], true)).rejects.toMatchObject({
      code: 'E_INVALID_MIME',
    })
    await expect(updateMimeApps(deps, ['md\n=text'], true)).rejects.toBeInstanceOf(AssociationError)
    expect(fs.existsSync(mimeAppsPath(deps))).toBe(false)
  })
})

describe('Exec value: APPIMAGE first + Desktop Entry escaping', () => {
  it('prefers env.APPIMAGE over execPath', () => {
    const v = buildExecValue({ ...deps, env: { APPIMAGE: '/tmp/.mount_App/AppRun' } })
    expect(v).toBe('"/tmp/.mount_App/AppRun" %F')
  })

  it('quotes and escapes quotes/backslashes/percent in execPath', () => {
    const v = buildExecValue({ ...deps, execPath: '/opt/a"pp\\x%1' })
    expect(v).toBe('"/opt/a\\"pp\\\\x%%1" %F')
  })
})

describe('clear order: mimeapps first, then .desktop', () => {
  it('updates mimeapps before removing the desktop file', async () => {
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    fs.writeFileSync(mimeAppsPath(deps), '[Default Applications]\ntext/markdown=OncePad.desktop;\n')
    await writeDesktopFile(deps, ['text/markdown'])
    expect(fs.existsSync(desktopFilePath(deps))).toBe(true)
    await clearLinuxAssociations(deps, ['text/markdown'])
    expect(fs.existsSync(desktopFilePath(deps))).toBe(false)
    expect(readMimeApps()).not.toContain('OncePad.desktop')
    const iMime = logs.findIndex((l) => l.includes('mimeapps-updated'))
    const iDesk = logs.findIndex((l) => l.includes('desktop-removed'))
    expect(iMime).toBeGreaterThanOrEqual(0)
    expect(iDesk).toBeGreaterThan(iMime)
  })
})

describe('adapter', () => {
  it('setGroup(enable) writes both files and calls update-desktop-database', async () => {
    const tools: string[] = []
    const d = { ...deps, runTool: async (cmd: string, args: string[]) => { tools.push(`${cmd} ${args.join(' ')}`) } }
    const adapter = createLinuxAdapter(d)
    await adapter.setGroup({ id: 'data', name: 'Data Files', description: '', exts: ['csv'], progId: '' }, true)
    expect(fs.existsSync(desktopFilePath(d))).toBe(true)
    expect(tools.some((t) => t.startsWith('update-desktop-database'))).toBe(true)
  })

  it('setGroup(disable) only touches mimeapps; missing files are fine', async () => {
    const adapter = createLinuxAdapter(deps)
    await expect(adapter.setGroup({ id: 'data', name: '', description: '', exts: ['csv'], progId: '' }, false)).resolves.toBeUndefined()
    expect(fs.existsSync(desktopFilePath(deps))).toBe(false)
  })

  it('clearAll removes every key then the desktop file', async () => {
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    fs.writeFileSync(mimeAppsPath(deps), '[Default Applications]\ntext/csv=OncePad.desktop;\ntext/tab-separated-values=OncePad.desktop;other.desktop;\n')
    await writeDesktopFile(deps, ['text/markdown'])
    const adapter = createLinuxAdapter(deps)
    await adapter.clearAll()
    expect(readMimeApps()).not.toContain('OncePad.desktop')
    expect(readMimeApps()).toContain('other.desktop;')
    expect(fs.existsSync(desktopFilePath(deps))).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Static default MIME types (packed .desktop parity): the AppImage runtime
// has no installer, so the runtime-written .desktop and mimeapps.list must
// also cover the types the Windows installer registers statically
// (package.json build.linux.mimeTypes).
// ---------------------------------------------------------------------------

describe('static default MIME types (packed .desktop parity)', () => {
  const dataGroup = { id: 'data', name: 'Data Files', description: '', exts: ['csv', 'tsv', 'sql'], progId: 'OncePad.DataFile' }

  it('.desktop MimeType = static defaults first + dynamic group mimes, deduplicated', async () => {
    await writeDesktopFile(deps, ['text/csv', 'text/plain'])
    const c = fs.readFileSync(desktopFilePath(deps), 'utf-8')
    expect(c).toMatch(/^MimeType=text\/markdown;text\/x-markdown;text\/plain;application\/json;application\/yaml;text\/csv;$/m)
  })

  it('enabling any group also makes the static defaults default apps in mimeapps.list', async () => {
    const adapter = createLinuxAdapter(deps)
    await adapter.setGroup(dataGroup, true)
    const out = readMimeApps()
    expect(keyOf(out, 'text/markdown')).toBe('OncePad.desktop;')
    expect(keyOf(out, 'text/x-markdown')).toBe('OncePad.desktop;')
    expect(keyOf(out, 'text/plain')).toBe('OncePad.desktop;')
    expect(keyOf(out, 'application/json')).toBe('OncePad.desktop;')
    expect(keyOf(out, 'application/yaml')).toBe('OncePad.desktop;')
    // dynamic group types are still recorded
    expect(keyOf(out, 'text/csv')).toBe('OncePad.desktop;')
  })

  it('keeps the user order: text/markdown=gedit.desktop becomes OncePad.desktop;gedit.desktop', async () => {
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    fs.writeFileSync(mimeAppsPath(deps), '[Default Applications]\ntext/markdown=gedit.desktop;\ntext/plain=gedit.desktop;\n')
    const adapter = createLinuxAdapter(deps)
    await adapter.setGroup(dataGroup, true)
    const out = readMimeApps()
    expect(keyOf(out, 'text/markdown')).toBe('OncePad.desktop;gedit.desktop;')
    expect(keyOf(out, 'text/plain')).toBe('OncePad.desktop;gedit.desktop;')
  })

  it('clearAll removes the static-default entries pointing at OncePad and keeps user entries', async () => {
    fs.mkdirSync(path.dirname(mimeAppsPath(deps)), { recursive: true })
    fs.writeFileSync(mimeAppsPath(deps), '[Default Applications]\ntext/plain=gedit.desktop;\n')
    const adapter = createLinuxAdapter(deps)
    await adapter.setGroup(dataGroup, true)
    expect(keyOf(readMimeApps(), 'text/plain')).toBe('OncePad.desktop;gedit.desktop;')
    await adapter.clearAll()
    const out = readMimeApps()
    expect(out).not.toContain('OncePad.desktop')
    expect(keyOf(out, 'text/plain')).toBe('gedit.desktop;')
  })

  it('clearAll drops the static-default keys entirely when nothing else references them', async () => {
    const adapter = createLinuxAdapter(deps)
    await adapter.setGroup(dataGroup, true)
    expect(keyOf(readMimeApps(), 'text/markdown')).toBe('OncePad.desktop;')
    await adapter.clearAll()
    const out = readMimeApps()
    expect(keyOf(out, 'text/markdown')).toBe(null)
    expect(keyOf(out, 'application/json')).toBe(null)
    expect(keyOf(out, 'text/csv')).toBe(null)
    expect(fs.existsSync(desktopFilePath(deps))).toBe(false)
  })

  it('STATIC_DEFAULT_MIME_TYPES == package.json build.linux.mimeTypes (drift guard)', () => {
    const pkg = JSON.parse(fs.readFileSync(new URL('../../../../package.json', import.meta.url), 'utf-8')) as {
      build: { linux: { mimeTypes: string[] } }
    }
    const packed = pkg.build.linux.mimeTypes
    // set equality ...
    expect(new Set(STATIC_DEFAULT_MIME_TYPES)).toEqual(new Set(packed))
    // ... and the constant mirrors the packed declaration order
    expect([...STATIC_DEFAULT_MIME_TYPES]).toEqual(packed)
  })
})
