#!/usr/bin/env bash
# Puts sqlite3, which the end-to-end tests make and read databases with, on the PATH.
set -euo pipefail
file="$RUNNER_TEMP/sqlite.zip"
curl -fsSL --retry 3 -o "$file" "$SQLITE_URL"
got="$(openssl dgst -sha3-256 -r "$file" | cut -d' ' -f1)"
if [ "$got" != "$SQLITE_SHA3" ]; then
  echo "::error::sqlite's checksum is $got"
  exit 1
fi
mkdir -p "$RUNNER_TEMP/sqlite"
# Windows' own tar, which opens a zip. Git's can't.
"$SYSTEMROOT/System32/tar.exe" -xf "$(cygpath -w "$file")" -C "$(cygpath -w "$RUNNER_TEMP/sqlite")"
exe="$(find "$RUNNER_TEMP/sqlite" -name sqlite3.exe | head -1)"
"$exe" --version
cygpath -w "$(dirname "$exe")" >> "$GITHUB_PATH"
