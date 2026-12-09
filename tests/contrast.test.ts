import { test, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Reads the colour tokens from style.css (both themes) and checks WCAG 2 contrast on the pairs the UI puts together.
const css = readFileSync(fileURLToPath(new URL('../web/src/style.css', import.meta.url)), 'utf8')
const light = tokens(css.match(/^:root \{([^}]*)\}/m)?.[1] ?? '')
const dark = tokens(css.match(/@media \(prefers-color-scheme: dark\) \{\s*:root \{([^}]*)\}/)?.[1] ?? '')

function tokens(block: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of block.matchAll(/--([\w-]+):\s*(#[0-9A-Fa-f]{6})\b/g)) out[m[1]] = m[2]
  return out
}
function tok(map: Record<string, string>, name: string): string {
  if (!map[name]) throw new Error(`missing --${name}`)
  return map[name]
}
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

test('placeholder colour meets 4.5:1 on the field background in both themes', () => {
  expect(contrast(tok(light, 'faint'), tok(light, 'surface'))).toBeGreaterThanOrEqual(4.5)
  expect(contrast(tok(dark, 'faint'), tok(dark, 'surface'))).toBeGreaterThanOrEqual(4.5)
})

test('primary button text (--bg on --accent) meets 4.5:1 in both themes', () => {
  expect(contrast(tok(light, 'bg'), tok(light, 'accent'))).toBeGreaterThanOrEqual(4.5)
  expect(contrast(tok(dark, 'bg'), tok(dark, 'accent'))).toBeGreaterThanOrEqual(4.5)
})

test('the interval band meets 3:1 on the surface in both themes', () => {
  expect(contrast(tok(light, 'ci'), tok(light, 'surface'))).toBeGreaterThanOrEqual(3)
  expect(contrast(tok(dark, 'ci'), tok(dark, 'surface'))).toBeGreaterThanOrEqual(3)
  // the band is drawn in it as it is: an opacity would undo the ratio
  const band = css.match(/\.ci \.range \{([^}]*)\}/)?.[1] ?? ''
  expect(band).toContain('background: var(--ci)')
  expect(band).not.toContain('opacity')
})

test('the interval band meets 3:1 on accent-bg too', () => {
  for (const th of [light, dark]) expect(contrast(tok(th, 'ci'), tok(th, 'accent-bg'))).toBeGreaterThanOrEqual(3)
})

test('the base interval is drawn as brackets [ ] in --text, not as lines like the ticks (--muted), and shows over the band', () => {
  // the rule whose whole selector is `sel`: at a line's start or after another rule's }, never inside a list of selectors
  const rule = (sel: string) => css.match(new RegExp(`(?:^|\\} )${sel.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`, 'm'))?.[1] ?? ''
  expect(rule('.ci .base-lo, .ci .base-hi')).toContain('border: 1px solid var(--text)')
  expect(rule('.ci .base-lo')).toContain('border-right: 0')
  // `]` ends at hi whatever its width: it is moved back by its own width, never by a number that must match it
  expect(rule('.ci .base-hi')).toMatch(/border-left: 0; transform: translateX\(-100%\)/)
  expect(rule('.ci .base-hi')).not.toContain('margin-left')
  expect(rule('.ci .tick')).toContain('background: var(--muted)')
  for (const th of [light, dark]) expect(contrast(tok(th, 'text'), tok(th, 'ci'))).toBeGreaterThanOrEqual(3)
})

const LAYERS = ['l-system', 'l-tools', 'l-history', 'l-results']
test('anatomy layers meet 3:1 on surface and 1.4:1 to their neighbour, in both themes', () => {
  for (const th of [light, dark]) LAYERS.forEach((l, i) => {
    expect(contrast(tok(th, l), tok(th, 'surface'))).toBeGreaterThanOrEqual(3)
    if (i) expect(contrast(tok(th, l), tok(th, LAYERS[i - 1]))).toBeGreaterThanOrEqual(1.4)
  })
})

test('anatomy layers are neutral: the R/G/B spread is <= 24, and none equals --ok, --warn, --err or --accent', () => {
  for (const th of [light, dark]) for (const l of LAYERS) {
    const c = [1, 3, 5].map(i => parseInt(tok(th, l).slice(i, i + 2), 16))
    expect(Math.max(...c) - Math.min(...c)).toBeLessThanOrEqual(24)
    for (const k of ['ok', 'warn', 'err', 'accent']) expect(tok(th, l).toLowerCase()).not.toBe(tok(th, k).toLowerCase())
  }
})

test('a stubbed mark on an error line meets 4.5:1 in both themes', () => {
  expect(contrast(tok(light, 'stub'), tok(light, 'err-bg'))).toBeGreaterThanOrEqual(4.5)
  expect(contrast(tok(dark, 'stub'), tok(dark, 'err-bg'))).toBeGreaterThanOrEqual(4.5)
})

test('--muted meets 3:1 on surface and accent-bg in both themes', () => {
  for (const th of [light, dark]) for (const bg of ['surface', 'accent-bg']) expect(contrast(tok(th, 'muted'), tok(th, bg))).toBeGreaterThanOrEqual(3)
})
