import type { UpdateState } from '@shared/types'

// What choosing Download leads to, in an offer's words.
export function afterDownload(state: UpdateState): string {
  return state.installsOnQuit
    ? 'Download it now, and it installs when you quit Susun.'
    : 'Download it now, then choose Update now when you want it installed.'
}
