import { describe, expect, it } from 'vitest'
import { ITEMS, search, sectionsWith } from './search'

describe('search', () => {
  it('finds everything for an empty query', () => {
    expect(search('  ').size).toBe(ITEMS.length)
  })

  it('finds a setting by its title, its words or its section, ignoring case', () => {
    expect([...search('CAPITALS')]).toEqual(['capitals'])
    expect([...search('autocomplete')]).toEqual(['capitals'])
    expect([...search('mcp')]).toEqual(['aiAccess'])
    expect([...search('updates')]).toEqual(['autoUpdate', 'autoDownload', 'autoInstall', 'version'])
  })

  it('needs every word, in any order', () => {
    expect([...search('key api')]).toEqual(['chat'])
    expect([...search('api telemetry')]).toEqual([])
  })

  it('matches the start of a word, and ignores accents and curly apostrophes', () => {
    expect([...search('telem')]).toEqual(['usage'])
    expect([...search('apitals')]).toEqual([])
    expect([...search("tab's")]).toEqual(['askToSave'])
    expect([...search('ánonymous')]).toEqual(['usage'])
  })
})

describe('sectionsWith', () => {
  it('lists the sections that have a match, in their order', () => {
    expect(sectionsWith(search('claude'))).toEqual(['aiAccess', 'aiChat'])
    expect(sectionsWith(search('nothing like this'))).toEqual([])
  })
})
