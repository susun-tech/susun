import { homedir } from 'os'

// A path as typed, with ~ for the user's folder: `~/.ssh/id_ed25519`, or `~\.ssh\id_ed25519` on
// Windows.
export function expandHome(path: string): string {
  return /^~(?=$|[\\/])/.test(path) ? homedir() + path.slice(1) : path
}
