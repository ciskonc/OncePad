import { useEffect, useMemo, useRef, useState } from 'react'
import { normalizeFontName } from '../core/feature/format'

interface FontSelectProps {
  /** Currently saved font name (shown as-is; does not need to match the list) */
  value: string
  /** System font list (already normalized) */
  fonts: string[]
  /** Called after the user explicitly picks a list item */
  onChange: (font: string) => void
  /** Fallback font for the option preview text */
  previewFallback?: string
  /** Hint shown when the filter matches nothing (i18n text passed in by the caller) */
  noMatchText?: string
}

/**
 * Ported from upstream v1.3.2 (commit 89b6732): searchable font picker
 * (Word-style), replacing the native <select> in the settings panel.
 *
 * Interaction rules (aligned with Word):
 * - The input text (query) and the filter term are separate: on focus the
 *   input shows and selects the current font name, but the filter is empty,
 *   so the dropdown shows the FULL font list and scrolls to the current font
 *   (marked with a check) — all choices are visible at a glance, and typing
 *   replaces the selection to start searching.
 * - Typing only filters; the font changes ONLY on an explicit list-item click
 *   or Enter. Hovering / focusing / clicking outside never submits, which
 *   rules out accidental saves from stray input.
 * - Only fonts that really exist in the system list can be chosen (typing
 *   "ABC" cannot be saved; the no-match hint is shown instead).
 * - Keyboard: ArrowUp/ArrowDown move the highlight, Enter confirms, Escape
 *   closes and restores.
 * - If the saved value is missing from the system list (e.g. the font was
 *   uninstalled), the value is pinned as the first option so the real
 *   configuration is always visible (no native-select "shows first item"
 *   illusion).
 */
export function FontSelect({ value, fonts, onChange, previewFallback = 'sans-serif', noMatchText }: FontSelectProps) {
  const [open, setOpen] = useState(false)
  // Input display text: synced with value while closed; on focus = current font
  // name (fully selected); after typing = user input.
  const [query, setQuery] = useState(value)
  // Actual filter term: cleared on focus (full list shown); only effective
  // after the user types (Word behavior).
  const [filter, setFilter] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Sync the input display when value changes externally (e.g. config reload)
  useEffect(() => {
    if (!open) setQuery(value)
  }, [value, open])

  // Filter: empty filter shows the first 200 items; non-empty does a
  // case-insensitive substring match.
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return fonts.slice(0, 200)
    return fonts.filter((f) => f.toLowerCase().includes(q)).slice(0, 200)
  }, [fonts, filter])

  // Pin the saved value as the first option when it is missing from the system
  // list (defensive display).
  const options = useMemo(() => {
    if (value && !fonts.includes(value)) {
      return [value, ...filtered]
    }
    return filtered
  }, [value, fonts, filtered])

  // Highlight placement: with an empty filter, position on the current font
  // (full-list scenario — current position visible at a glance); with a filter,
  // reset to the first item (search scenario).
  useEffect(() => {
    if (!open) return
    if (filter === '' && options.includes(value)) {
      setActiveIndex(options.indexOf(value))
    } else {
      setActiveIndex(0)
    }
  }, [filter, open, options, value])

  // Keep the highlighted option scrolled into view.
  useEffect(() => {
    const el = listRef.current?.children[activeIndex] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, open])

  // Click outside the component: close and restore the display (never submit —
  // only explicit selection actions count).
  useEffect(() => {
    if (!open) return
    const onDocMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false)
        setQuery(value)
        setFilter('')
      }
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  })

  // Pick a list item (the only submit path; the pinned item = current value,
  // picking it is a no-op).
  const select = (font: string) => {
    const f = normalizeFontName(font)
    if (f && f !== value) {
      onChange(f)
    }
    setOpen(false)
    setQuery(f || value)
    setFilter('')
    inputRef.current?.blur()
  }

  const closeAndRestore = () => {
    setOpen(false)
    setQuery(value)
    setFilter('')
    inputRef.current?.blur()
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) { setOpen(true); return }
      setActiveIndex((i) => Math.min(i + 1, options.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      // Submit only when a highlighted option exists (full-list scenario =
      // item near the current font; search scenario = first filtered item).
      if (open && options.length > 0 && activeIndex < options.length) {
        select(options[activeIndex])
      } else {
        closeAndRestore()
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeAndRestore()
    }
  }

  return (
    <div className="font-select" ref={rootRef}>
      <input
        ref={inputRef}
        type="text"
        className="font-select-input"
        value={query}
        placeholder={value}
        // Typing syncs the display text and the filter term (in select-all state
        // the first keystroke replaces the current font name).
        onChange={(e) => { const v = e.target.value; setQuery(v); setFilter(v); setOpen(true) }}
        // Focus: input = current font name, fully selected; filter cleared ->
        // full list + auto-scroll to the current font (Word behavior).
        onFocus={(e) => { setOpen(true); setQuery(value); setFilter(''); e.target.select() }}
        onKeyDown={handleKeyDown}
        onBlur={() => { setQuery(value); setFilter(''); setOpen(false) }}
        spellCheck={false}
      />
      {open && options.length > 0 && (
        <div className="font-select-dropdown" ref={listRef}>
          {options.map((font, i) => (
            <div
              key={font}
              className={`font-select-option${i === activeIndex ? ' font-select-active' : ''}${font === value ? ' font-select-current' : ''}`}
              // Prevent mousedown from stealing focus (which would close the
              // dropdown early); the real selection happens in onClick.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActiveIndex(i)}
              onClick={() => select(font)}
              style={{ fontFamily: `"${normalizeFontName(font)}", ${previewFallback}` }}
            >
              {font}
            </div>
          ))}
        </div>
      )}
      {open && options.length === 0 && (
        <div className="font-select-dropdown">
          <div className="font-select-empty">{noMatchText || '—'}</div>
        </div>
      )}
    </div>
  )
}