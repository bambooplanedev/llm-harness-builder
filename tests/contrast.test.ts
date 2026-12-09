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
/** Any two layers can touch: tools is 0 in prompted mode, and history can be under a pixel of a column. */
const PAIRS = LAYERS.flatMap((a, i) => LAYERS.slice(i + 1).map(b => [a, b]))
test('anatomy layers meet 3:1 on surface and on bg (where the strip sits), and any two differ 1.4:1, in both themes', () => {
  for (const th of [light, dark]) {
    for (const l of LAYERS) for (const bg of ['surface', 'bg']) expect(contrast(tok(th, l), tok(th, bg)), `${l} on ${bg}`).toBeGreaterThanOrEqual(3)
    for (const [a, b] of PAIRS) expect(contrast(tok(th, a), tok(th, b)), `${a}/${b}`).toBeGreaterThanOrEqual(1.4)
  }
})

/** OKLab of a colour, or of the colour a protanope or deuteranope sees (Machado 2009, severity 1), as the dataviz validator computes it. */
const CVD = { protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]] }
const mul = (m: number[][], v: number[]) => m.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2])
function oklab(hex: string, sim?: number[][]): number[] {
  let v = [1, 3, 5].map(i => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  if (sim) v = mul(sim, v).map(c => Math.min(1, Math.max(0, c)))
  const lms = mul([[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]], v).map(Math.cbrt)
  return mul([[0.2104542553, 0.7936177850, -0.0040720468], [1.9779984951, -2.4285922050, 0.4505937099], [0.0259040371, 0.7827717662, -0.8086757660]], lms)
}
const dE = (a: string, b: string, sim?: number[][]) => { const [x, y] = [oklab(a, sim), oklab(b, sim)]; return 100 * Math.hypot(...x.map((c, i) => c - y[i])) }
const chroma = (hex: string) => Math.hypot(...oklab(hex).slice(1))
const hue = (hex: string) => { const [, a, b] = oklab(hex); return (Math.atan2(b, a) * 180 / Math.PI + 360) % 360 }

test('any two anatomy layers are told apart: OKLab ΔE >= 15, and >= 8 as a protanope or deuteranope sees them, in both themes', () => {
  for (const th of [light, dark]) for (const [a, b] of PAIRS) {
    expect(dE(tok(th, a), tok(th, b)), `${a}/${b}`).toBeGreaterThanOrEqual(15)
    for (const [k, m] of Object.entries(CVD)) expect(dE(tok(th, a), tok(th, b), m), `${a}/${b} ${k}`).toBeGreaterThanOrEqual(8)
  }
})

test('the layers every turn repeats (system, tools) are grey; the ones that grow (history, results) take hues >= 40° from --ok, --warn, --err and --accent, apart from them to a protanope or deuteranope too', () => {
  for (const th of [light, dark]) {
    for (const l of ['l-system', 'l-tools']) expect(chroma(tok(th, l))).toBeLessThan(0.03)
    for (const l of ['l-history', 'l-results']) {
      expect(chroma(tok(th, l))).toBeGreaterThanOrEqual(0.1)
      for (const k of ['ok', 'warn', 'err', 'accent']) {
        const d = Math.abs(hue(tok(th, l)) - hue(tok(th, k))); expect(Math.min(d, 360 - d)).toBeGreaterThanOrEqual(40)
        // and a protanope or deuteranope does not see a status colour in it either
        for (const m of Object.values(CVD)) expect(dE(tok(th, l), tok(th, k), m), `${l}/${k}`).toBeGreaterThanOrEqual(8)
      }
    }
  }
})

test('a stubbed mark on an error line meets 4.5:1 in both themes', () => {
  expect(contrast(tok(light, 'stub'), tok(light, 'err-bg'))).toBeGreaterThanOrEqual(4.5)
  expect(contrast(tok(dark, 'stub'), tok(dark, 'err-bg'))).toBeGreaterThanOrEqual(4.5)
})

test('--muted meets 3:1 on surface and accent-bg in both themes', () => {
  for (const th of [light, dark]) for (const bg of ['surface', 'accent-bg']) expect(contrast(tok(th, 'muted'), tok(th, bg))).toBeGreaterThanOrEqual(3)
})

test('field borders meet 3:1 (WCAG 1.4.11) on the field and on both backgrounds a field sits on, in both themes', () => {
  for (const th of [light, dark]) for (const bg of ['surface', 'bg']) expect(contrast(tok(th, 'field-border'), tok(th, bg))).toBeGreaterThanOrEqual(3)
  expect(css).toMatch(/input\[type=text\][^{]*textarea \{[^}]*border: 1px solid var\(--field-border\)/)
  // the folder picker hangs over Workdir's bottom edge: drawn in --line it would cut that edge
  expect(css.match(/\.picker \{([^}]*)\}/)?.[1]).toContain('border: 1px solid var(--field-border)')
})

test('a button busy with its own press (aria-disabled) looks as off as a disabled one, and takes no hover', () => {
  expect(css).toContain('button:is(:disabled, [aria-disabled=true]) { color: var(--muted);')
  expect(css).toContain('button.primary:is(:disabled, [aria-disabled=true]) {')
  const hovers = css.match(/^button(\.primary)?:hover:not\([^)]*\)/gm) ?? [] // the plain and primary hovers; a tab is never aria-disabled
  expect(hovers).toHaveLength(2)
  for (const h of hovers) expect(h).toContain('[aria-disabled=true]')
})

test('a disabled field takes --sunk as background-color only: the shorthand would wipe a select\'s chevron', () => {
  const off = css.match(/input:disabled, select:disabled, textarea:disabled \{([^}]*)\}/)?.[1] ?? ''
  expect(off).toContain('background-color: var(--sunk)')
  expect(off).not.toMatch(/background:/)
})
