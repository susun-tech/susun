import { BrowserWindow, dialog, type MessageBoxOptions } from 'electron'
import type { HostCheck, HostKeys } from './db/ssh'
import { store } from './store'

// The SSH servers' host keys the user trusted, in susun.db, and the question asked about a key
// seen for the first time or changed since.

export const sshHostKeys: HostKeys = {
  get(host, port) {
    const row = store()
      .prepare('select fingerprint from ssh_hosts where host = ? and port = ?')
      .get(host, port) as { fingerprint: string } | undefined
    return row?.fingerprint
  },
  set(host, port, fingerprint) {
    store()
      .prepare(
        'insert into ssh_hosts (host, port, fingerprint) values (?, ?, ?) on conflict (host, port) do update set fingerprint = excluded.fingerprint'
      )
      .run(host, port, fingerprint)
  }
}

// Asks in a native dialog, over the window last focused. Cancel is the default.
export const askToTrustHost: HostCheck = async (host, port, fingerprint, known) => {
  const server = port === 22 ? host : `${host}:${port}`
  const options: MessageBoxOptions = known
    ? {
        type: 'warning',
        message: `The SSH server ${server} has a different host key`,
        detail: `It was ${known}\nIt is now ${fingerprint}\n\nSomeone may be intercepting the connection. Trust the new key only if the server’s administrator says it was changed.`,
        buttons: ['Trust the new key', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true
      }
    : {
        type: 'question',
        message: `Trust the SSH server ${server}?`,
        detail: `Susun hasn’t connected to it before. Its host key’s fingerprint is\n${fingerprint}\n\nIf you can, check it with the server’s administrator. Once trusted, Susun connects without asking, unless the key changes.`,
        buttons: ['Trust', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true
      }
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const { response } = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options)
  return response === 0
}
