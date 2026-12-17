import { describe, expect, it } from 'vitest'
import type { PaletteEntry } from './entries'
import { pieces, search } from './match'

const entry = (label: string, keywords?: string[]): PaletteEntry => ({
  value: label,
  label,
  ...(keywords && { keywords }),
  target: { kind: 'command', id: 'new-query' }
})

const labels = (names: (string | PaletteEntry)[], query: string): string[] =>
  search(
    names.map((n) => (typeof n === 'string' ? entry(n) : n)),
    query
  ).map((f) => f.entry.label)

describe('search', () => {
  it('finds nothing for no text', () => {
    expect(labels(['books'], '')).toEqual([])
    expect(labels(['books'], '   ')).toEqual([])
  })

  it('puts the exact name first, then names that start with it, then words, then the rest', () => {
    // Last, the one that only has its letters in order: b-o-o-k…s.
    expect(
      labels(['notebooks', 'audio_books', 'bookmarks', 'books', 'books_archive'], 'books')
    ).toEqual(['books', 'books_archive', 'audio_books', 'notebooks', 'bookmarks'])
  })

  it('ignores case, and among equals puts the shorter name first', () => {
    expect(labels(['Bookmarks', 'BOOKS'], 'book')).toEqual(['BOOKS', 'Bookmarks'])
  })

  it('finds a name by the first letters of its words', () => {
    expect(labels(['order_items', 'orderItems', 'Save Query As…', 'oil'], 'oi')).toEqual([
      'oil',
      'orderItems',
      'order_items'
    ])
    expect(labels(['Save Query As…'], 'sqa')).toEqual(['Save Query As…'])
  })

  it('finds a half-remembered name by its letters in order, but not from two letters', () => {
    expect(labels(['user_profiles', 'products'], 'usrprof')).toEqual(['user_profiles'])
    // "bo": a b, then an o. Not a match.
    expect(labels(['Split Tab to the Right', 'books'], 'bo')).toEqual(['books'])
  })

  it('needs every word, in any order', () => {
    expect(
      labels(['Open ER Diagram of books', 'Show Data of books', 'books'], 'books diagram')
    ).toEqual(['Open ER Diagram of books'])
  })

  it('finds an entry by a keyword, below those found by name', () => {
    expect(
      labels([entry('Reformat SQL', ['beautify']), entry('beautiful_things')], 'beaut')
    ).toEqual(['beautiful_things', 'Reformat SQL'])
    // A table in a schema, typed as schema.table.
    expect(
      labels([entry('books', ['shop.books']), entry('authors', ['shop.authors'])], 'shop.bo')
    ).toEqual(['books'])
  })

  it('keeps the order given among entries that match equally', () => {
    const a = { ...entry('books'), value: 'a' }
    const b = { ...entry('books'), value: 'b' }
    expect(search([a, b], 'books').map((f) => f.entry.value)).toEqual(['a', 'b'])
  })

  it('says which parts of the name matched', () => {
    const ranges = (label: string, query: string): [number, number][] | undefined =>
      search([entry(label)], query)[0]?.ranges
    expect(ranges('books', 'bo')).toEqual([[0, 2]])
    expect(ranges('audio_books', 'books')).toEqual([[6, 11]])
    expect(ranges('order_items', 'oi')).toEqual([
      [0, 1],
      [6, 7]
    ])
    // Two words that touch are one part.
    expect(ranges('Show Data', 'show data')).toEqual([
      [0, 4],
      [5, 9]
    ])
    expect(ranges('notebooks', 'note book')).toEqual([[0, 8]])
    // Found by a keyword only: nothing in the name to mark.
    expect(search([entry('Reformat SQL', ['beautify'])], 'beautify')[0].ranges).toEqual([])
  })
})

describe('pieces', () => {
  it('cuts the name at the matched parts', () => {
    expect(pieces('audio_books', [[6, 11]])).toEqual([
      { text: 'audio_', hit: false },
      { text: 'books', hit: true }
    ])
    expect(pieces('books', [])).toEqual([{ text: 'books', hit: false }])
    expect(
      pieces('order_items', [
        [0, 1],
        [6, 7]
      ])
    ).toEqual([
      { text: 'o', hit: true },
      { text: 'rder_', hit: false },
      { text: 'i', hit: true },
      { text: 'tems', hit: false }
    ])
  })
})
