// The command palette's search: which entries a typed text finds, best first. Pure, so it is
// unit-tested. Susun's own rather than the command list's fuzzy filter, which found "Split Tab to
// the Right" for "bo" (a b, then an o), and so that a long list of tables can be cut to the best
// few before anything is drawn.
import type { PaletteEntry } from './entries'

export interface Found {
  entry: PaletteEntry
  // The parts of the label the text matched, as [from, to) offsets in order, to show in bold.
  ranges: [number, number][]
}

// How well one typed word matches a label, best first. Each is worth more than any number of
// the next, so a table named exactly what was typed is always above one that merely holds it.
const EXACT = 6
const PREFIX = 5
const WORD_START = 4
const INITIALS = 3
const INSIDE = 2
const IN_ORDER = 1
// Found only by a keyword (a table by its schema.table, a command by another name for it).
const KEYWORD = 1

// A letter or digit that starts a word: the label's first, one after a separator
// (order_items, public.books, "Save Query"), or a capital after a lower-case letter (orderItems).
function wordStarts(label: string): number[] {
  const starts: number[] = []
  for (let i = 0; i < label.length; i++) {
    const c = label[i]
    if (!/[\p{L}\p{N}]/u.test(c)) continue
    const before = label[i - 1]
    if (
      before === undefined ||
      !/[\p{L}\p{N}]/u.test(before) ||
      (/\p{Lu}/u.test(c) && /\p{Ll}/u.test(before))
    ) {
      starts.push(i)
    }
  }
  return starts
}

interface WordMatch {
  rank: number
  ranges: [number, number][]
}

// The best way `word` (lower case) is found in `label`, or null.
function matchWord(label: string, lower: string, starts: number[], word: string): WordMatch | null {
  if (lower === word) return { rank: EXACT, ranges: [[0, label.length]] }
  if (lower.startsWith(word)) return { rank: PREFIX, ranges: [[0, word.length]] }
  for (const start of starts) {
    if (lower.startsWith(word, start)) {
      return { rank: WORD_START, ranges: [[start, start + word.length]] }
    }
  }
  // The first letters of words in a row: "oi" for order_items.
  if (word.length > 1 && word.length <= starts.length) {
    for (let first = 0; first + word.length <= starts.length; first++) {
      const picked = starts.slice(first, first + word.length)
      if (picked.every((at, i) => lower[at] === word[i])) {
        return { rank: INITIALS, ranges: picked.map((at) => [at, at + 1]) }
      }
    }
  }
  const inside = lower.indexOf(word)
  if (inside !== -1) return { rank: INSIDE, ranges: [[inside, inside + word.length]] }
  // Its letters in order, for a name half remembered ("usrprof"). Not for a word or two of
  // letters, which are in order in almost anything.
  if (word.length >= 3) {
    const ranges: [number, number][] = []
    let from = 0
    for (const letter of word) {
      const at = lower.indexOf(letter, from)
      if (at === -1) return null
      ranges.push([at, at + 1])
      from = at + 1
    }
    return { rank: IN_ORDER, ranges }
  }
  return null
}

// Ranges in order, with those that touch or overlap made one.
function merged(ranges: [number, number][]): [number, number][] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  const out: [number, number][] = []
  for (const [from, to] of sorted) {
    const last = out.at(-1)
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else out.push([from, to])
  }
  return out
}

// The entries every word of `query` finds, best first, and among equals in the order given.
// A word is looked for in the label, then in the keywords.
export function search(entries: PaletteEntry[], query: string): Found[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const found: { found: Found; score: number; index: number }[] = []
  entries.forEach((entry, index) => {
    const lower = entry.label.toLowerCase()
    const starts = wordStarts(entry.label)
    const ranges: [number, number][] = []
    let score = 0
    for (const word of words) {
      const match = matchWord(entry.label, lower, starts, word)
      if (match) {
        // A power of a number larger than any count of words keeps the ranks apart.
        score += 100 ** match.rank
        ranges.push(...match.ranges)
      } else if (entry.keywords?.some((keyword) => keyword.toLowerCase().includes(word))) {
        score += 100 ** KEYWORD
      } else return
    }
    found.push({ found: { entry, ranges: merged(ranges) }, score, index })
  })
  return found
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.found.entry.label.length - b.found.entry.label.length ||
        a.index - b.index
    )
    .map((f) => f.found)
}

// The label in pieces, each marked when the search matched it, for drawing.
export function pieces(
  label: string,
  ranges: [number, number][]
): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = []
  let at = 0
  for (const [from, to] of ranges) {
    if (from > at) out.push({ text: label.slice(at, from), hit: false })
    out.push({ text: label.slice(from, to), hit: true })
    at = to
  }
  if (at < label.length) out.push({ text: label.slice(at), hit: false })
  return out
}
