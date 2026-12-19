// @vitest-environment jsdom
// ============================================================================
// components/FontSelect.test.ts — behavior contract for the v2 port of the
// upstream v1.3.2 FontSelect (commit 89b6732): a Word-style searchable font
// picker replacing the native <select>.
//
// Contract under test:
//   (1) focus expands the FULL list (capped at 200) and pins the highlight on
//       the currently saved font (marked with .font-select-current);
//   (2) typing filters the list (case-insensitive substring match);
//   (3) submit happens ONLY on an explicit pick (option click / Enter on the
//       highlighted option); typing, blur and outside clicks never submit;
//       picking the already-saved font does not re-submit;
//   (4) a no-match hint (noMatchText prop) renders when nothing matches;
//   (5) keyboard: ArrowDown/ArrowUp move the highlight, Enter confirms,
//       Escape closes and restores without submitting;
//   (6) a saved value missing from the system list is pinned as the first
//       option so the real configuration stays visible.
//
// Anti-self-proof: this file was first run against the untouched 3e75b40
// (FontSelect.tsx did not exist yet) and failed at module resolution; the red
// output is excerpted in the task report.
//
// Fixture style follows CodeMirrorEditor.command-keymap.test.ts: real
// component + React act + createRoot, dispatching real DOM events.
// ============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { FontSelect } from './FontSelect'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const FONTS = ['Arial', 'Consolas', 'Microsoft YaHei', 'SimSun', 'Segoe UI']

let host: HTMLDivElement
let root: Root

function render(overrides: { value?: string; fonts?: string[]; noMatchText?: string } = {}) {
  const onChange = vi.fn()
  act(() => {
    root.render(
      createElement(FontSelect, {
        value: overrides.value ?? 'Arial',
        fonts: overrides.fonts ?? FONTS,
        onChange,
        ...(overrides.noMatchText !== undefined ? { noMatchText: overrides.noMatchText } : {}),
      }),
    )
  })
  return onChange
}

function getOptionEls(): HTMLElement[] {
  return Array.from(host.querySelectorAll('.font-select-option')) as HTMLElement[]
}

function optionTexts(): string[] {
  return getOptionEls().map((o) => o.textContent ?? '')
}

function focusInput(): HTMLInputElement {
  const input = host.querySelector('.font-select-input') as HTMLInputElement | null
  if (!input) throw new Error('.font-select-input not rendered')
  act(() => {
    input.focus()
  })
  return input
}

/** Type into the React-controlled input via the native value setter + input event. */
function typeText(input: HTMLInputElement, text: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  act(() => {
    setter?.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function blurInput(input: HTMLInputElement): void {
  act(() => {
    input.blur()
  })
}

function pressKey(input: HTMLInputElement, key: string): void {
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

function clickOption(index: number): void {
  const opt = getOptionEls()[index]
  if (!opt) throw new Error(`option #${index} not rendered`)
  act(() => {
    opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    opt.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

/** Click outside the component (document-level mousedown, as the real user). */
function clickOutside(): void {
  act(() => {
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  })
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  // jsdom does not implement scrollIntoView; FontSelect calls it on the
  // highlighted option whenever the active index changes.
  ;(Element.prototype as unknown as { scrollIntoView?: (arg?: unknown) => void }).scrollIntoView = () => {}
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

describe('FontSelect (upstream v1.3.2 port)', () => {
  it('expands the full list on focus and pins the highlight on the saved font', () => {
    render({ value: 'Consolas' })
    focusInput()
    expect(host.querySelector('.font-select-dropdown')).not.toBeNull()
    expect(optionTexts()).toEqual(FONTS)
    const current = getOptionEls().find((o) => o.classList.contains('font-select-current'))
    expect(current?.textContent).toBe('Consolas')
    const active = getOptionEls().find((o) => o.classList.contains('font-select-active'))
    expect(active?.textContent).toBe('Consolas')
  })

  it('caps the expanded list at 200 options', () => {
    const many = Array.from({ length: 300 }, (_, i) => `Font${i}`)
    render({ value: 'Font0', fonts: many })
    focusInput()
    expect(getOptionEls()).toHaveLength(200)
  })

  it('filters options case-insensitively while typing', () => {
    render()
    const input = focusInput()
    typeText(input, 'sim')
    expect(optionTexts()).toEqual(['SimSun'])
    typeText(input, 'SIM')
    expect(optionTexts()).toEqual(['SimSun'])
    typeText(input, 'micro')
    expect(optionTexts()).toEqual(['Microsoft YaHei'])
  })

  it('submits on an explicit option click with the normalized font name', () => {
    const onChange = render({ value: 'Arial' })
    focusInput()
    clickOption(optionTexts().indexOf('SimSun'))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('SimSun')
    expect(host.querySelector('.font-select-dropdown')).toBeNull()
  })

  it('does not re-submit when picking the already-saved font', () => {
    const onChange = render({ value: 'Arial' })
    focusInput()
    clickOption(0) // Arial === current value
    expect(onChange).not.toHaveBeenCalled()
  })

  it('never submits typed text: blur restores the saved value without onChange', () => {
    const onChange = render({ value: 'Arial' })
    const input = focusInput()
    typeText(input, 'SimSun')
    expect(onChange).not.toHaveBeenCalled()
    blurInput(input)
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('Arial')
    expect(host.querySelector('.font-select-dropdown')).toBeNull()
  })

  it('closes and restores on an outside click without submitting', () => {
    const onChange = render({ value: 'Arial' })
    const input = focusInput()
    typeText(input, 'Sim')
    clickOutside()
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('Arial')
    expect(host.querySelector('.font-select-dropdown')).toBeNull()
  })

  it('shows the no-match hint when the filter matches nothing', () => {
    render({ noMatchText: 'NO_MATCH_HINT' })
    const input = focusInput()
    typeText(input, 'zzz')
    expect(getOptionEls()).toHaveLength(0)
    const empty = host.querySelector('.font-select-empty')
    expect(empty).not.toBeNull()
    expect(empty?.textContent).toBe('NO_MATCH_HINT')
  })

  it('keyboard: ArrowDown moves the highlight and Enter submits it', () => {
    const onChange = render({ value: 'Arial' })
    const input = focusInput()
    pressKey(input, 'ArrowDown') // highlight: Arial -> Consolas
    const active = getOptionEls().find((o) => o.classList.contains('font-select-active'))
    expect(active?.textContent).toBe('Consolas')
    pressKey(input, 'Enter')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('Consolas')
  })

  it('keyboard: Escape closes and restores without submitting', () => {
    const onChange = render({ value: 'Arial' })
    const input = focusInput()
    typeText(input, 'Sim')
    pressKey(input, 'Escape')
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('Arial')
    expect(host.querySelector('.font-select-dropdown')).toBeNull()
  })

  it('pins a saved value missing from the system list as the first option', () => {
    render({ value: 'Ghost Font' })
    focusInput()
    const texts = optionTexts()
    expect(texts[0]).toBe('Ghost Font')
    const current = getOptionEls().find((o) => o.classList.contains('font-select-current'))
    expect(current?.textContent).toBe('Ghost Font')
  })
})