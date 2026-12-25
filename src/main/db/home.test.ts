import { homedir } from 'os'
import { describe, expect, it } from 'vitest'
import { expandHome } from './home'

describe('expandHome', () => {
  it('puts the user’s folder in place of a leading ~, with either slash', () => {
    expect(expandHome('~')).toBe(homedir())
    expect(expandHome('~/.ssh/id_ed25519')).toBe(`${homedir()}/.ssh/id_ed25519`)
    expect(expandHome('~\\.ssh\\id_ed25519')).toBe(`${homedir()}\\.ssh\\id_ed25519`)
  })

  it('leaves any other path alone', () => {
    for (const path of ['', '/etc/ssl/ca.pem', 'C:\\keys\\ca.pem', '~other/key', 'a/~/b'])
      expect(expandHome(path)).toBe(path)
  })
})
