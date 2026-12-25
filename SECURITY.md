# Security

## Reporting a vulnerability

Please report it privately, not in a public issue: on this repository's **Security** tab, choose
**Report a vulnerability**. That opens a report only the maintainer can read.

Say which version of Susun and which system you used, what you did, and what happened that
shouldn't have. A proof of concept helps but isn't required.

Susun is maintained by one person, so a reply may take a few days. You'll be told when the
report is confirmed and when a fix is released, and credited in the release notes if you'd like.

## Supported versions

Fixes go into the latest release only.

## What Susun does to protect you

- Saved passwords and API keys are encrypted with the system keychain. Susun refuses to save one
  when no keychain is available.
- A window's page can reach the rest of the app only through a fixed list of functions, and can
  load nothing from the internet.
- Nothing is sent anywhere unless you allow it or start it: update checks and anonymous usage
  reports, each only if you said yes when asked, feedback you pressed Send on, a message in the AI
  chat, or what an AI app you connected reads.
- AI access is off until you turn it on, listens on this computer only, needs a token, and runs
  its queries in a read-only session. On a server connection it stays off until you choose
  which account it uses.
- An AI can ask to change data only on a saved connection where you turned that on. Susun shows you
  the whole statement in a window of its own, and it runs only if you press Run there.

## Known limits

- The read-only session's own checks can't be complete. Give AI access an account that can only
  read: the app offers the SQL to make one.
- Anything the AI reads is sent to the AI provider you chose.
- macOS builds are signed and notarized. Windows and Linux builds are not signed yet.
