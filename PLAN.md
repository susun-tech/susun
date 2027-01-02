# Susun build plan

Progress tracker for building Susun. Tick steps off as they land and keep "Open decisions" current.
Architecture and conventions are in `CLAUDE.md`; this file is the order of work.

## Open decisions (ask the user before acting)

- Firebird (step 17): the pure JavaScript driver, `node-firebird`, is MPL-2.0, which isn't among
  the licenses Susun allows (MIT, ISC, BSD, Apache-2.0, the Unlicense); the MIT driver,
  `node-firebird-driver-native`, needs Firebird's own client library installed on each machine.
  The user chose to skip Firebird for now (12 Dec 2026).

- Packaging (step 13): the exact project email address for the Linux packages' maintainer (the user
  chose a project address on susun.tech, 5 Dec 2026, rather than a personal one).

## Later (noted, to look at after step 11)

- The rest of a table's right-click menu: Rename (the Structure view can), Duplicate, Hide. (Export,
  CSV import and SQL: Create table are done: step 17.)
- Disconnecting or quitting while a query runs, or with a transaction open, stops it with no prompt (since
  step 21 there's none about unsaved SQL either, which used to come up first; Disconnect's old
  confirmation asked about running queries too).
- Found by reading the code (26 Dec 2026), not fixed: a window closed while it is connecting leaves that
  connection open until Susun quits (`connect` in `ipc.ts` doesn't look whether its window is still there).
- On Windows, found by reading the code (26 Dec 2026), not fixed: the SSH login “SSH agent” only knows
  Pageant, not Windows' own OpenSSH agent, and probably can't start its helper from inside the installed
  app's archive; a path pasted from Explorer's Copy as path keeps its quotes and isn't found; and the
  menu bar is hidden until Alt, so Send Feedback and Support Susun are hard to find.
- On Windows, from what Untai's tests found, not tried in Susun (26 Dec 2026): Ctrl+= doesn't zoom in,
  only Ctrl and +.
- Windows shutting down waits for an answer about unsaved work since 26 Dec 2026, tested with the message
  Windows sends a window but not with a real shutdown. Its screen can't say why Susun holds it up:
  Electron has no way to give Windows a reason. SQL typed in the last second before it may still be lost.
- In macOS full screen the traffic lights hide, but the 80 px left for them in the top band stays empty.

## Decided

- **Packaging choices** (the user's, 5 Dec 2026): macOS as two downloads, arm64 and x64, not a
  universal build; the first public version is `0.1.0`; Linux ships an AppImage and a deb, no snap (it
  needs Snapcraft and a Snap Store account, and can come later); Windows installers are unsigned at
  first; the Linux packages' maintainer is the project, with an address on susun.tech, not a person.
- **The website gets its own repo**, `susun-tech/website` (the user's choice, 5 Dec 2026), beside this
  one. Not to be started until the user says so.
- **MIT** (the user's choice, 10 Nov 2026, after a day on Apache-2.0 with a NOTICE file forks had to
  keep). Anyone may use, fork, change and ship Susun, closed-source included, keeping only the license
  and its copyright notice.
- **The Unlicense is allowed for dependencies** (the user's choice, 12 Dec 2026): `tweetnacl`, which
  ssh2 brings through `bcrypt-pbkdf`, is under it. It gives the code to the public domain and asks
  nothing, not even a notice, so it fits an MIT app; CLAUDE.md lists it with the others.
- **UI SDK for menus, selects, tooltips, the switch and segmented controls; Lucide for icons** (the
  user's choices: shadcn/ui on Base UI until 5 Dec 2026, then Vercel's UI SDK, `@ui-sdk/react`, in beta
  and pinned). Its unstyled parts are wrapped in `components/ui-sdk/` in Susun's compact look and
  colours, without animations. Not for the simple controls (buttons, inputs), the pane splits or the
  resizable side panels (Susun's panels are sized in pixels).
- **A sidebar with an activity bar, and a connection bar** (the user's choices, after Beekeeper Studio's
  layout). The left side has views for tables, saved queries and recent queries, and at its foot the
  connection's name and type, whose menu disconnects, edits or switches the connection. Saved queries lists
  the `.sql` files saved or opened while connected to that database (not a list kept inside Susun); recent
  queries are that connection's runs, the last 1,000. Edit connection disconnects and opens the form. The
  connection's name and Disconnect leave the top bar.
- **Unsaved SQL: a save prompt, query files and a Settings window** (the user's choices). Closing a query tab
  with unsaved SQL, disconnecting, closing the window or quitting asks first, in the native dialog (a sheet on
  macOS) with Save, Don't Save, Cancel and "Don't ask again"; Disconnect uses it too, in place of its
  two-click confirmation. Save writes a `.sql` file, through the Save dialog, and the tab stays on that file
  (rather than a saved-queries list inside Susun). "Don't ask again" turns off a setting in a separate
  Settings window (Susun > Settings…, Cmd+,), which needs a custom app menu.
- **Split panes, as in VS Code.** The tab area splits right or down, nested, into resizable panes, each with
  its own tabs; tabs move between panes by dragging, or onto a pane's edge to split it. One of the reasons
  for building Susun: Beekeeper Studio shows one tab at a time.
- **Each query tab has its own database session**, opened on its first run and closed with the tab; the
  sidebar and table tabs share the connection's own session. Sharing one session was already wrong with one
  tab visible (measured on Postgres with two tabs running: Cancel in tab B stopped tab A's query and B's ran
  on; a statement from tab B ran inside the transaction tab A had opened). Own sessions let tabs run side
  by side, make Cancel stop only its tab, and keep BEGIN, temp tables and SET in their tab. Costs: one
  server connection per query tab that has run, about 2 MB on a Postgres server (measured) and a slot of
  its `max_connections`, which on a production database it shares with the application; on SQLite one more
  process, about 15 MB (measured), and a tab holding a write transaction makes other tabs' writes wait
  (better-sqlite3's 5-second busy timeout, then "database is locked"). Opening one took 32 ms on local
  Postgres and 61 ms on SQLite. No extra compute: idle sessions run nothing (Susun sends no keepalive
  queries), and a serverless database (Neon, Aurora Serverless v2) is kept awake by any open connection,
  which the connection's own session already is. Uncommitted work in a tab isn't seen by other tabs, table
  tabs or the sidebar. Not done: closing sessions that have been idle a while (would free connection slots,
  and let a serverless database scale to zero, at the cost of the session's state).
- **One connection per window.** Panes split the tabs of the window's connection; a New Window command opens
  another connection beside it. Tabs record their connection, so mixing connections in one window could be
  added later (the sidebar, the session store and the accent would need to know about several).
- **Results stay under each query tab's editor**, not in one panel shared by all panes. A shared panel was
  built and dropped before committing: it gave results the full width, but showed one result at a time (so
  two queries side by side couldn't be compared, which is much of the point of split panes), put results
  away from the query that made them, and redrew the grid on each switch. DataGrip, DBeaver and TablePlus
  also keep results with their editor. For room, a pane can be maximized instead (step 10c).

- **No Beekeeper Studio code.** None of it is copied or ported, GPLv3 or commercial. The clone is only for
  seeing how it approaches a problem.
- **Scripts: one result per statement, split by Susun.** The editor's SQL is split into statements and they
  run one at a time on the connection, stopping at the first error, as psql, the mysql client and sqlite3 do:
  each commits on its own unless the script has its own BEGIN/COMMIT, and statements before an error keep
  their effect. No mysql2 `multipleStatements`. The splitter is our own, in `src/shared/`, following each
  database's lexical rules. sql-query-identifier 3.2.0 (MIT) was tried and rejected: it splits inside MySQL
  strings with a backslash-escaped quote (`'it\'s'`, MySQL's default escaping), Postgres `E'…'` strings and
  nested comments, and SQLite `[bracketed]` names, and it passes `DELIMITER` lines through as statements.
- **Cancel for all three databases.** SQLite moves from a worker thread to an Electron `utilityProcess` per
  connection, because `better-sqlite3` has no interrupt and `worker.terminate()` waits for the running native
  call (so today a SQLite query can't be stopped, and quitting waits for it: measured 8.4 s). Cancelling kills
  the process and reopens the file, which rolls back an open transaction and loses temp tables, attached
  databases and PRAGMA settings; the UI says so. Postgres (`pg_cancel_backend`) and MySQL (`KILL QUERY`) cancel
  from a short-lived second connection and stop only the running statement.
- **SQLite off the main process: worker thread per connection** (option 1 of three; the others were a
  utility process for all drivers as Beekeeper Studio does, or leaving it). Measured during a 9.8 s SQLite
  query: Postgres answered in 3–7 ms, and a second SQLite connection in 3 ms. It doesn't make queries
  cancellable, so step 9c replaces the worker with a utility process per connection (see above).
- **SSL: `ssl: 'off' | 'require' | 'verify'`** on Postgres/MySQL configs (`src/main/db/tls.ts`). Require encrypts
  but accepts any certificate, so it doesn't stop a man in the middle; Verify checks the chain against Node's
  bundled CAs plus the OS store, and the host name. MySQL refuses Verify with an IP host, because mysql2 checks
  the certificate against "localhost" there. A CA certificate file field (for RDS without installing its CA)
  can come later. Tested against Postgres 18 and MariaDB 13 with a test CA, untrusted and then trusted through
  `NODE_EXTRA_CA_CERTS`; a CA installed in the macOS keychain is untested.

- **Row limit: keep the first 10,000 rows of each statement, no "load more".** Loading more later would
  mean holding the query open between clicks: on Postgres that keeps a transaction open (holding its locks
  and snapshot) and the session busy, which was then the connection every tab shared and since step 10a is
  the tab's own, and mysql2 can't do it at all. Re-running with a higher limit would repeat a
  statement's changes. The table tab pages with its own `LIMIT`; getting every row of a big query would be
  an export to a file, not planned yet.
- **A lost connection reconnects when next used, and is never replayed.** A session (`ReconnectingClient`,
  `src/main/db/reconnecting.ts`, with unit tests) notices the driver's connection ending and replaces it at
  its next call. Before this, on Postgres every run failed until the tab closed, and on MySQL any query after a
  drop, or running during one, never settled, because mysql2 tells a query with no callback only through an
  'error' event on the connection, so the tab said Running... for good.
  - **Nothing runs twice.** A statement running when the connection went fails, saying it may not have
    finished, since nobody can tell. A script stops there, as at any error.
  - **A new connection isn't the old session.** If what ran on the session could have left something on it (an
    open transaction, a setting, a temporary table, a lock), the next statement is held back with an error
    saying what's gone, once, and the run after it goes ahead. Otherwise `commit` would do nothing and say
    nothing, the second half of a transaction would commit by itself, and a statement could run under another
    `search_path`. psql does the same. A session that only read and changed rows reconnects with no message
    (`mayKeepState`: anything unrecognized counts as keeping state), because holding back every first run
    would be a nuisance on a server that closes idle connections or a database that scales to zero.
  - **No reconnecting in the background, and no pings.** Either would wake a serverless database that had
    scaled to zero, and go on waking it. So the connection's own session reconnects when the sidebar or a table
    tab next needs it, or on the connection bar's Reconnect. It holds no state, so it never holds anything back.
  - **The connection bar says "Disconnected"**, in muted colours rather than as an alarm, since servers close
    idle connections as a matter of course. It speaks for the connection's own session only; a tab's session
    tells the tab, on its next run.
  - **TCP keep-alive after 30 s idle**, on both server clients. A network drop sends nothing, so otherwise a
    connection looks fine until a query hangs on it. The checks are below SQL, so they don't wake anything.
  - An in-memory SQLite database is gone with its process, so that always says so, and the next run starts a
    new, empty one.
    Tested in the built app against Postgres 18 and MariaDB 13 (also over TLS) and SQLite, in
    `dropped-e2e`: sessions killed idle, in a transaction, after SET and mid-query; the server's own idle timeouts
    (`idle_session_timeout`, `wait_timeout`); a mid-script kill leaving the rest of the script unrun; the server
    stopped and restarted (table list, table tab and Reconnect say why, then recover by themselves); Cancel
    reaching the new connection; a kill during a save; no sessions left on the server afterwards; SQLite's
    process killed, for a file and `:memory:`; through a proxy, a connection reset, and a network gone silent
    (Cancel reports it after 10 s; closing the tab and Disconnect don't wait). A 50-second query and as long
    idle stayed connected, keep-alive having started. Not tested: keep-alive noticing a really dead network,
    which needs firewall rules (root); only that sockets get the option. A query sent after the network went, and
    before keep-alive noticed, waits on the OS's own retransmission timeout; closing its tab works at once.

## Steps

- [x] **1. Prerequisites** — Node 24.22.1, pnpm 11.24.0.
- [x] **2. Scaffold** — electron-vite `react-ts` template; `pnpm dev` opens the window.
- [x] **3. Dependencies** — also set `nodeLinker: hoisted`, removed the Electron download mirror, and deleted
      the template's `base.css` (its unlayered resets would override Tailwind's layered utilities).
  - Add `better-sqlite3: true` under `allowBuilds` in `pnpm-workspace.yaml` first.
  - Main process: `pnpm add pg mysql2 better-sqlite3` and `pnpm add -D @types/pg @types/better-sqlite3`.
  - Renderer: `pnpm add zustand ag-grid-community ag-grid-react @uiw/react-codemirror @codemirror/lang-sql @codemirror/lang-json`.
  - Styling: `pnpm add -D tailwindcss @tailwindcss/vite`; add `tailwindcss()` to `renderer.plugins` in
    `electron.vite.config.ts`; put `@import "tailwindcss";` at the top of `src/renderer/src/assets/main.css`
    and remove the template's demo styles.
- [x] **4. Folder layout** — `src/shared/types.ts`; `src/main/{ipc.ts,connections.ts,db/}`;
      `src/renderer/src/{store,features/{connect,sidebar,query,table,json-viewer}}`. Add an `@shared` alias in all
      three sections of `electron.vite.config.ts` and in `paths` of both `tsconfig.node.json` and `tsconfig.web.json`
      (and include `src/shared` in both). Done: empty folders hold a `.gitkeep` (delete it when the first file lands);
      `src/shared/types.ts` has `DB_TYPES`/`DbType`; the template's `ping` handler moved into `registerIpc()` in
      `ipc.ts`. `connections.ts` is left for step 7 rather than added as an empty module.
- [x] **5. `DbClient` interface** — `src/main/db/client.ts` with `connect`, `disconnect`, `listTables`,
      `listColumns`, `query(sql, params?)`. `TableInfo`, `ColumnInfo`, `QueryResult` (`columns`, `rows`, `rowCount`,
      `durationMs`) in `src/shared/types.ts`. Implement `postgres.ts`, `mysql.ts`, `sqlite.ts`. Done, plus
      `ConnectionConfig`/`TableRef` in shared types and `createClient(config)` in `src/main/db/index.ts`. Contract
      in `CLAUDE.md`. Tested by hand against Postgres 18, MariaDB 13 and SQLite 3.53 (no test runner yet).
- [x] **6. IPC** — `src/main/ipc.ts` keeps a `Map` of open clients by connection id and registers `ipcMain.handle`
      for `db:connect`, `db:disconnect`, `db:listTables`, `db:listColumns`, `db:query`. Preload exposes matching
      methods on `window.api` via `ipcRenderer.invoke`; type them in `src/preload/index.d.ts`. Done as
      `window.api.db.*`, typed by `Api` in `src/shared/api.ts`. `connect` returns a UUID connection id, errors reach the
      renderer as plain `Error`s with the driver's message, and a window's connections close when it closes or
      reloads. Tested end to end in the built app over the DevTools protocol (Postgres 18, MariaDB 13, SQLite).
- [x] **7. Saved connections** — SQLite file under `app.getPath('userData')` via `better-sqlite3`; encrypt
      passwords with `safeStorage.encryptString()`. Done as `src/main/connections.ts` (`susun.db`, one
      `connections` table, `pragma user_version` migrations) and `api.connections.list/save/remove`. Uses the async
      `safeStorage` calls instead, which don't block the main process during a keychain prompt and re-encrypt after
      a key rotation. Passwords come back decrypted to the renderer. Tested end to end in the built app with a
      scratch userData folder and the mock keychain: round trips, update, restart, a corrupted password, a saved
      Postgres config connecting. Not tested against the real Keychain.
- [x] **8. App shell** — `App.tsx` renders `ConnectScreen` or `Workspace` from state. Connect screen: saved list +
      form (type, host, port, user, password, database, SSL mode defaulting to Off; file path for SQLite) + Test and
      Connect. Label Require as not protecting against a man in the middle. Workspace: tables
      left, tab bar + active tab centre, JSON viewer right. Tabs in a Zustand store `{ tabs, activeId }`, each tab
      `{ type: 'query', sql }` or `{ type: 'table', table }`. Saved connections: `list()` gives each full config,
      so the form edits it directly and Connect passes it to `api.db.connect`. Every non-empty password is saved; a
      "don't save password" option would need a password prompt on connect (and is the only way to save at all on
      Linux without a keyring, where `save` throws). Done. Also: `api.dialog.openSqliteFile()` for the file picker,
      double-click on a saved connection connects, a two-click delete, and per-database-type accent colours (see
      CLAUDE.md). The query tab is a plain text area and the table tab lists the table's columns, until steps 9
      and 11; the row panel is a placeholder (step 12) that the header button hides. Replaced the template's demo UI
      and `ping` handler; the window is now 1280x800 (min 960x600). Tested by driving the built app over the
      DevTools protocol, with screenshots in light and dark; the native file picker is untested.
      Not done: resizable side panels (since done, under step 10), keyboard shortcuts for tabs (Cmd+W would need a
      custom app menu, since the default menu closes the window), and noticing a dropped connection (since done:
      see "Decided").
- [x] **9. Query tab** — in four parts, each committed on its own.
  - [x] **9a. Editor and results** — CodeMirror with `sql()`; Cmd+Enter runs the selection or whole editor.
        Results in AG Grid with row count and run time; show database errors in place of the grid. Register AG
        Grid modules once in `main.tsx` with `ModuleRegistry.registerModules([AllCommunityModule])`. Rows arrive
        as arrays: give each grid column the index as its `field` (or a `valueGetter`), not the column name, which
        may repeat. Only the active tab is mounted, so keep each tab's last result in the tabs store (or keep tabs
        mounted), or switching tabs throws it away. Done: `QueryTab` (editor, a bar with Run and
        the run's status, results) with a draggable, keyboard-resizable split; `ResultGrid` shows NULL in muted
        italics (unlike the text 'NULL'), binary as hex (first 32 bytes) and JSON as text, and sizes columns to
        their contents up to 360 px. Dates and times now arrive as strings as the database formats them (see
        CLAUDE.md). Tested in the built app against Postgres 18, MariaDB 13 and SQLite. Not done: completing
        table and column names (the editor completes keywords only). A row limit came in 9d.
  - [x] **9b. Scripts** — the splitter in `src/shared/` (quotes, comments and identifiers per database,
        Postgres dollar quoting, MySQL `DELIMITER`, trigger and procedure bodies), with Vitest as the test runner.
        A result tab per statement that returns rows, a one-line summary for the rest, and an error that names
        the failing statement and its line. Done: `splitStatements` in `src/shared/split.ts` with 54
        Vitest cases; the results pane shows a tab per statement with rows and a Statements list (line, first
        line of SQL, outcome, time; a line number selects that statement in the editor; the failing statement's
        error under it). Until one is picked, a finished script shows its last rows, a failed one the list.
        Tested in the built app by restoring a `pg_dump --inserts` (533 statements: plpgsql trigger, `BEGIN
ATOMIC` function) and a `mariadb-dump --routines --triggers` (84 statements: `DELIMITER ;;` trigger and
        procedure) into empty databases, and a SQLite trigger script. Not handled: psql meta-commands (`\connect`,
        and the `\restrict` lines pg_dump 18 writes) go to the server and fail; pg_dump's default `COPY ... FROM
stdin` format needs psql.
  - [x] **9c. Cancel** — first check that killing a utility process is immediate while it is inside a
        long native SQLite call (the 10-second query test). Then SQLite in a `utilityProcess`, and
        `api.db.cancel(connectionId)` for all three; Cancel also stops a script. Done. Measured first in a
        bare Electron app: killing the process exited 5–14 ms after the kill, mid-query; a large insert
        killed midway left the file passing `integrity_check` with the insert rolled back, in both rollback
        and WAL journal modes. In the app, Run becomes Cancel while a run is going; closing a tab cancels
        its query, and Postgres and MySQL `disconnect` cancel first. Tested in the built app: Postgres and
        SQLite queries stop within milliseconds of Cancel and the connection keeps working (a SQLite temp
        table is gone afterwards, as the message says); closing a tab mid-`pg_sleep` leaves nothing running on
        the server; disconnecting or quitting during a long SQLite query takes about 0.2 s (it used to wait for
        the query). MariaDB's `BENCHMARK()` stops early on `KILL QUERY` but returns a row, so a run Cancel was
        asked for shows as cancelled even when its last statement returned. Not done: a keyboard shortcut for
        Cancel.
  - [x] **9d. Row limit** — each statement keeps its first 10,000 rows (`ROW_LIMIT`), and the status says so:
        "Stopped after 10,000 rows" for a Postgres or SQLite SELECT, which stops running at the limit (a function it
        calls that changes data runs for only the first 10,001 rows: tested); "First 10,000 rows" for an
        INSERT/UPDATE/DELETE ... RETURNING, which has made all its changes; "First 10,000 of 2,000,000 rows" on
        MySQL, which reads every row anyway. A tooltip says which happened and why. Postgres reads through
        `pg-cursor` (new dependency) and SQLite steps row by row, both stopping at the limit; MySQL streams and
        drops the rest (see CLAUDE.md). Measured with a 2-million-row select through `window.api`: before, 47 s
        until the renderer had the rows (1.4 s of it in the driver, the rest copying them over IPC), with peak
        memory of 576 MB in the main process and 728 MB in the renderer; after, 0.16 s on Postgres and 0.8 s on
        MariaDB, with no growth in the renderer and at most 13 MB in the main process. Tested in the built app
        against Postgres 18, MariaDB 13 and SQLite (and `stopsAtLimit` in Vitest): exactly 10,000 rows isn't marked
        as cut short, 10,001 is; a DELETE ... RETURNING of 25,000 rows (and a Postgres data-modifying CTE, and a
        MariaDB and SQLite INSERT ... RETURNING) still changes all 25,000; types, params, transactions across calls,
        VACUUM and CREATE INDEX CONCURRENTLY work through the cursor; Cancel works during a Postgres cursor read and
        while MariaDB streams 100 million rows.
- [x] **10. Panes and sessions** — in five parts, each committed on its own (see "Decided").
  - [x] **10a. A session per query tab** — `api.db.openSession`/`closeSession`; `query` and `cancel` take a
        session id (or a connection id, for the connection's own session). A query tab opens its session on its
        first run and closes it with the tab, which stops a query still running there; disconnecting or closing
        the window closes them all. The status says "Connecting…" while a tab's session opens; if it can't open,
        "Couldn't connect" and the server's error, with nothing run (the next run tries again). Cancel while
        connecting stops the run once the session is open. An in-memory SQLite database (`:memory:`) has only
        the connection's session, which its tabs share. Tested in the built app against Postgres 18, MariaDB 13
        and SQLite, checking the server's own list of sessions: one session after connecting, one more per query
        tab that has run; a 1 s query in one tab finished in 1 s while another tab ran a 3 s one; Cancel in one
        tab left the other tab's query running to the end; a row inserted in a tab's open transaction wasn't
        seen by another tab until COMMIT; `SET`, MySQL `USE` and SQLite temp tables stayed in their tab, and a
        temp table survived a SQLite Cancel in another tab; closing a tab mid-query ended its session and the
        query on the server; reloading and disconnecting (also mid-query) closed every session; a role limited
        to one connection showed "Couldn't connect: too many connections for role" in its tab while the sidebar
        worked; a SQLite write behind another tab's open write transaction failed after 5.4 s with "database is
        locked", and worked after that tab committed. The step 9 tests still pass, including both dump restores.
        Not done: noticing a session that died (a server restart, a network drop, a serverless database scaling
        to zero); the tab then showed the driver's error on each run until it was closed, as the connection's own
        session did (since done: see "Decided").
  - [x] **10b. Split panes** — the tabs store holds a tree of panes (`store/panes.ts`), each with its tabs and
        active tab; splits run side by side or one above another, nested, with draggable splitters (also moved
        with the arrow keys; a pane isn't resized below 160 px wide or 100 px tall). One pane is focused (the
        accent line on its active tab): New query and the sidebar act on it. As in VS Code, Split (the tab bar's
        button, Alt-click for down, `Cmd+\`, or the tab's right-click menu) opens a copy of the tab in a new pane:
        a query tab with the same SQL, or the same table; "Move to a new pane on the right / below" in the menu
        moves it instead. New panes in a split of equal panes even them out, otherwise they take half the pane
        split (VS Code's default). `Cmd+1` to `Cmd+9` focus a pane. Closing a pane's last tab removes the pane.
        Opening a table already open in another pane goes to that pane. The editor's share of a query tab is now
        per tab (new ones start with the last share set); `store/layout.ts` is gone. Tested in the built app
        against Postgres: two queries in two panes ran at once (two 2 s queries done in 2.0 s); split, move,
        the menu (moves disabled for a pane's only tab; Escape closes it), a query still running when its tab
        moved to a new pane finished there, `Cmd+1`/`Cmd+3`/`Cmd+\`, dragging and arrow keys on a splitter,
        closing a pane's only tab (its session closed too), and disconnecting back to one empty pane; the tree
        functions have 11 unit tests. The 10a session tests and the 9a query tests still pass.
  - [x] **10c. Maximize a pane** — as in VS Code: a pane fills the tab area until restored (a tab bar button
        shown when there are several panes, double-clicking a tab, or the tab menu). The other panes stay
        mounted but hidden, so their editors and grids keep their state. Focusing another pane, splitting, or
        closing the pane restores the layout. No keyboard shortcut yet (VS Code's is the chord Cmd+K Cmd+M).
        Also fixes a 10b bug found while testing it: a pane whose place in the tree changed (the pane being
        split, which moves into a new split) was remounted, losing its editor's undo history and cursor and its
        grid's scroll. Panes are now one flat list keyed by id, absolutely positioned from the tree, so they
        never remount. Tested in the built app: the maximized pane filled the tab area (752x728) with the others
        hidden and no splitters; the grid kept its scroll and the editors their undo history (Cmd+Z after a
        split and after maximizing undid an earlier edit); the button, double-click and menu item toggle it;
        Cmd+3, splitting and closing the maximized pane's last tab restored the layout; with one pane the
        button is hidden and the menu item disabled. The 10a, 10b and step 9 tests still pass.
  - [x] **Resizable side panels** (asked for after 10c) — the saved connections list, the tables list and the
        row panel: drag the line at their inner edge, or focus it and use the arrow keys (16 px a press);
        double-clicking it restores the default width. `components/SidePanel.tsx`; the widths are in
        `store/layout.ts`, kept in localStorage between launches. Minimums: connections 180 px, tables 160 px,
        row 200 px. The main area beside them keeps at least 400 px, so a drag stops there, and in a narrower
        window the panels shrink first, down to their minimums. Also: the window's background now matches the
        theme, so a quick resize of the window no longer shows white strips in dark mode. Tested in the built
        app: drags, the minimums and the 400 px limit, keys, double-click, the widths surviving a reload and the
        row panel being hidden and shown, the panels giving way at 960 px wide, and the tables list's edge
        taking the pointer over the editor's gutter, which has its own z-index.
  - [x] **Design review fixes** (from a review against design-engineering principles; the user chose fixes 1-5
        together, then 6 on its own) —
    1. Disconnect asks for a second click ("Close 2 query tabs and disconnect") when a query tab has SQL or a
       running query; clicking elsewhere or Escape takes it back. Closing a query tab or the window still
       loses its SQL with no warning or undo.
    2. No layout shift: the connect form's buttons keep their labels while busy (the status line says
       "Connecting…", "Testing the connection…"), Cancel stays "Cancel" while cancelling (the status says
       so), and the selected Type/SSL option and result tab no longer turn bolder.
    3. A tab bar or a script's result tabs scroll the selected tab into view (`useRevealSelected`).
    4. Reloading the tables list keeps the old list, and its scroll, until the new one arrives.
    5. Connection errors whose driver message is only a code say what's wrong in plain words, with the
       driver's message beneath (`src/main/db/errors.ts`). Testing them found that pg pointed at a MySQL or
       MariaDB port threw inside its socket handler, uncatchable, which in the main process would have been
       an uncaught exception and a connect that never settled; a guarded socket now fails the connect.
       Tested in the built app: refused, host not found, Postgres to the MariaDB port, MySQL to the Postgres
       port (10 s timeout) and a bad password (unchanged); button, option and tab widths before and during
       each state; 14 tabs and 30 result tabs scrolled to the selected one; no "Loading tables…" on reload;
       Disconnect with real mouse clicks. The 10a-10c, 9a and 9c tests still pass.
  - [x] **Keyboard navigation** (design review fix 6) — a tab bar, a script's result tabs and the tables list
        are each one Tab stop (`components/roving.ts`): the arrow keys, Home and End move within them. In a tab
        bar the arrows move the focus and Enter opens the tab (opening one focuses its editor, which would end
        the arrowing); Delete or Backspace closes the focused tab, since the close buttons aren't Tab stops; the
        result tabs show the result as the arrows reach it. In the tables list Down and Up move, Up from the
        first table returns to the filter, and in the filter Down enters the list and Enter opens the only
        match (or, with several, goes to the first). A tab menu choice returns the focus to the tab before it
        runs, and Split, Move and Close then focus the pane they leave active, as Cmd+\ does. Tested in the
        built app with real key presses; the 10b, 10c and fixes 1-5 tests still pass.
  - [x] **Title bar in the theme** (asked for after the design fixes) — macOS can't recolour its title bar, so
        on macOS the window has none (`titleBarStyle: 'hidden'`) and the page's 40 px top band takes its place:
        the workspace header (with "Susun" centred in it, as a window title is), or on the connect screen the
        sidebar's name row and an empty band over the form.
        The traffic lights sit at (14, 13) in its first 80 px; the band drags the window, and what's clickable
        in it is marked no-drag. Windows and Linux keep their system title bar. Tested in the built app: no
        title bar (content starts at the window's top), the bands' sizes and drag regions, the header's buttons
        and the side panel's edge left clickable. Not checked by eye in the test, since the traffic lights
        aren't in page screenshots. Not done: in macOS full screen the lights hide but the 80 px stays empty.
  - [x] **Run row** (asked for after the title bar) — the bar between editor and results was a full-width
        strip with a fill and borders; the run status and the Run (or Cancel) button now sit along the editor's
        foot in its own colour, status on the left and Run on the right, above a single line that drags to
        resize (it was the strip's top edge). Tested in the built app: no fill or borders, Run 8 px from the
        pane's edge, the line following a 100 px drag; the 9a, fixes and keyboard tests still pass.
  - [x] **10d. Drag tabs** — reorder within a tab bar, move to another pane, or drop on a pane's edge to split.
        Tabs drag with HTML drag and drop (data type `application/x-susun-tab`; `store/drag.ts` says which tab
        is being dragged). A tab bar shows an accent line where the tab would land (before the tab whose middle is
        past the pointer, or after the last) and moves it there (`moveTab`, a reorder in its own pane). While a tab
        is dragged, each pane's content gets a layer over its editor or grid (which would otherwise take the drag)
        with drop zones: the outer quarter on each side splits the pane there (`moveTabToSide`), shading the half
        the new pane would take; the middle moves the tab into the pane. A drop that would change nothing (a tab
        onto its own pane's middle, or a pane's only tab onto its edge) shows no zone. A pane a tab leaves empty
        is removed. Unit tests for both moves; tested in the built app with real drags (started with the mouse,
        intercepted and delivered with `Input.dispatchDragEvent`): reordering both ways with the line showing,
        splitting at an edge with the zone showing, moving onto another pane's tab bar and into another pane's
        middle (removing the emptied pane), splitting downwards, and a pane's only tab over its own edge.
  - [x] **Save prompts, query files and Settings** (asked for after the Run row; see "Decided") —
    - An app menu (`menu.ts`): Settings… (Cmd+,); File: New Query (Cmd+T), Open… (Cmd+O), Save (Cmd+S), Save
      As… (Cmd+Shift+S), Close Tab (Cmd+W; with no tab, or in Settings, it closes the window), Close Window
      (Cmd+Shift+W); Edit; View (Reload and DevTools only in development, since reloading loses the tabs);
      Window. The File commands go to the focused window's page (`AppCommand`, `commands.ts`).
    - Query tabs on files: Open and Save As through the native dialogs; the tab is titled with the file's
      name (its path in the tooltip), Cmd+S writes it without asking, opening a file already open goes to its
      tab, and splitting a tab on a file gives a copy on the same file. A tab with unsaved SQL (changed since
      read or saved, or not on a file and not empty) shows a dot in place of its close button until hovered.
      A window writes only files its user picked in its own dialogs.
    - The save prompt (`api.app.confirmSave`): one tab names it ("Do you want to save the changes to
      “Query 1”?"); several are listed, with Save All, which shows each tab as its Save dialog opens and stops
      at the first one cancelled. The message says why: before disconnecting, closing the window or quitting.
    - Closing a main window is held back until its page has settled its unsaved tabs (`windows.ts`); a
      cancelled close also cancels a quit, which starts again once the window may close.
    - Settings: a `settings` table in susun.db (migration 2; `store.ts` now holds the migrations) and a
      Settings window with one setting, "Ask to save a query tab's SQL before closing it", which "Don't ask
      again" turns off and every window hears about at once.
      Tested in the built app, with the main process's dialogs replaced by stubs from its inspector: each
      prompt's text and buttons and each answer (Cancel, Save, Save with the Save dialog cancelled, Don't Save,
      Save All stopping at a cancelled dialog, "Don't ask again"), Open, Cmd+S, Save As, the Settings window
      showing and changing the setting, Cmd+W there, Disconnect, closing the window and quitting (cancelled,
      then not; then a window closed after a cancelled quit closing only itself, which first quit the app: a
      bug the test found), and quitting with nothing unsaved. The 9a, 9c, 10a-10c, fixes and keyboard tests
      still pass with the prompt turned off. Not done: a running query on a tab whose SQL is saved closes with
      no prompt (Disconnect's old confirmation asked about it), and a query tab's SQL still isn't kept when
      the app quits without saving.
  - [x] **Sidebar views and the connection bar** (asked for after the save prompts; see "Decided") —
    - An activity bar at the left of the sidebar picks Tables, Saved queries or Recent queries (kept in
      localStorage); arrow keys move between them. The views stay mounted while hidden.
    - Saved queries: the connection's `.sql` files, most recently used first, with their folder; one
      that's moved or deleted shows as missing; × takes it off the list; a folder button opens a file.
    - Recent queries: each finished run (the SQL as written, when, how it went, how long), newest first,
      filterable; double-clicking one (or Enter) opens its SQL in a new tab, and a click only selects it; the bin
      clears the history after a second click.
    - The connection bar: the name and type; its menu opens upward with Disconnect, Edit connection, and
      Switch connection, a submenu of the other saved connections, most recently used first, and All
      connections…. Switching connects to the other one first, so there's no blank moment, then (since
      26 Dec 2026, as the tabs can be changed meanwhile) asks about unsaved SQL ("before switching
      connections"), and on failure opens the connect screen on its form with the error. Edit connection disconnects and opens the form (with the saved connection selected).
    - Main process: migration 3 (`connections.last_used`, `query_files`, `query_history`), `library.ts`,
      `api.history`, and `api.files.list/readSql/forget`; `api.db.connect` takes the saved connection's id.
    - The top bar keeps only the row panel button.
      Tested in the built app (dialogs stubbed): history entries and their summaries, filtering, opening one;
      Save and Open adding files, reopening from the list, a deleted file shown as missing, removing one; the
      menu's position above the bar, the submenu on hover and from the keyboard, Escape closing the submenu
      then the menu; switching with an unsaved tab (prompt, then a fresh workspace, a separate history, and
      the recent order updated); switching to a server that's down; Edit connection; Disconnect. The 9a, 9c,
      10a-10c, fixes, keyboard and save-prompt tests pass with their selectors updated (the sessions test
      once stopped partway and didn't again in three reruns).
  - [x] **Lucide icons and shadcn/ui components** (asked for after the sidebar; see "Decided") — the 17 icons
        are Lucide's (`lucide-react`), still named in `components/icons.tsx`. shadcn/ui (CLI 4.23, the `base-nova`
        style on Base UI 1.9) replaces the hand-made menu: each tab's right-click menu is its ContextMenu, the
        connection bar's menu its DropdownMenu (with a submenu for Switch connection); icon buttons, the
        activity bar and Run/Cancel have its Tooltip (400 ms before the first, then at once); the Settings
        checkbox is its Switch. The components are restyled to Susun's tokens and sizes, without animations.
        `cn` (clsx, tailwind-merge) now lets a caller's classes override a component's. Kept as they were:
        buttons, inputs, the segmented pickers, side panels and pane splits, tab bars. Tested in the built app:
        tooltip timing and placement; the tab menu's items, disabled ones, Split right moving the focus to the
        new pane, the keyboard (Down, Enter, Escape returning the focus); the connection menu above the bar,
        its submenu on hover and with Right and Left, Escape a level at a time, Disconnect; the Settings switch.
        All earlier tests pass. Once, choosing Maximize pane with Enter left the menu open on "Restore panes";
        it didn't happen again in four reruns and three focused attempts.
  - [x] **Tables as a tree** (asked for after the hand cursor) — the Tables view has a header ("TABLES"
        with the count, or "3/10" while filtering; Close all or Open all schemas; Reload) and a folder for each
        Postgres schema, with its table count, which opens and closes; tables and views have their own icons.
        Schemas start open and stay as the user leaves them; while filtering every match shows. MySQL and SQLite
        tables have no schema, so they stay a flat list. It is an ARIA tree: Up and Down move, Right opens a
        schema or steps into it, Left closes it or steps up to it, Enter opens a table or opens and closes a
        schema; Down or Enter in the filter reaches the first row. Tested in the built app: the tree, closing
        one schema and all of them, filtering into closed schemas, the keys, opening a table.
        Later (asked for): a click or the arrow keys only select a table; double-clicking it or Enter opens it,
        so looking through the list doesn't open tabs. The selection follows the focused pane's table again
        once that changes.
  - [x] **A table's right-click menu** (asked for after the tree; the basic items first) — View data (a query
        tab running `select * … limit 100`, until the table tab shows data in step 11), View structure, Copy
        name, SQL: Select top 100 (the same, not run), Truncate… (tables only; a DELETE on SQLite) and Drop
        table… or Drop view…, each after a native confirmation whose default is Cancel; a failure shows in a
        native error dialog; dropping closes the table's tabs and reloads the list. `src/shared/sql.ts` quotes
        names per database (unit tests). A query tab opened with SQL (here, or from history) isn't unsaved until
        edited. Tested in the built app on Postgres and SQLite, on scratch tables: each item, Cancel and confirm,
        Postgres refusing to truncate a referenced table, closing untouched tabs without a prompt. Not yet:
        Rename, Duplicate, Hide, SQL: Create, Export and Import.
  - [x] **10e. New Window** — opens another connect screen in a new window, from the File menu (the app menu
        now exists). File > New Window (Cmd+N) opens a main window on the connect screen, cascading 24 px from
        the window it was opened from. Each window has its own connection and sessions (they belong to the
        window's page), tabs and layout; settings reach every window. Quitting with several windows now asks one
        window at a time, as macOS apps do: Electron asks every window to close at once, so the first one asked
        holds the quit and the others wait without asking; once it may close, quitting starts again for the
        next; if its user cancels, the page says so (`api.app.cancelClose`) and the quit stops (before, every
        window asked at once, and after Cancel in one the others still asked, as "closing the window"). Tested
        in the built app: the menu item, the cascade, a Postgres window and a SQLite window each running on
        its own connection, disconnecting one leaving the other connected, closing one leaving the other
        working, quitting with unsaved SQL in both (Cancel: one prompt, both stay and work; Don't Save twice:
        each asked in turn, then the app quits).
- [x] **11. Table tab** — 100 rows per page via `LIMIT`/`OFFSET`. Grid sort/filter become `ORDER BY`/`WHERE` with
      parameters and per-database identifier quoting (`"name"` Postgres/SQLite, `` `name` `` MySQL). Edits: collect
      changed cells, apply one `UPDATE … WHERE <primary key> = ?` per row in a transaction; tables without a
      primary key are read-only. Table tabs share the connection's own session, so a save's transaction must not
      interleave with other table tabs' queries: give the save a session of its own, or queue the others. In
      three parts, each committed on its own.
  - [x] **11a. Rows, pages and order** — the table tab opens on its rows (Data), with Structure (the columns)
        a switch away; the tab keeps its view, page, order and filter in the store. A page is 100 rows, asked for
        as 101 to know whether there's a next one (no count unless asked: "Count rows" runs `count(*)` with the
        filter). Clicking a column header sorts in the database (back to page 1; the grid only shows the arrow);
        without a sort, rows are in primary key order, so pages are stable. Rows load on the connection's own
        session; a page being fetched keeps the last one showing. The SQL is built by `src/shared/sql.ts`
        (`selectPageSql`, `countSql`; unit tests). The table menu's View data and View structure open the tab on
        either view. Tested in the built app on Postgres, MySQL and SQLite with 250-row scratch tables: pages 1
        to 3 and back, sorting by a column both ways (the whole table's order, not one page's) and its second
        page, counting, a table without a primary key, the tab keeping its page and order, Structure and back.
  - [x] **11b. Filter** — a bar above the rows: a column, an operator (=, ≠, <, >, ≤, ≥, contains, starts with,
        is null, is not null) and a value, applied with Enter or Apply (back to page 1), and Clear. The value is
        a parameter; contains and starts with compare the column as text, case-insensitively (`ilike` on
        Postgres), with `%` and `_` in the value matching literally (escaped with `!`, which every database
        takes). Count rows counts with the filter. The column and operator pickers are shadcn's Select, opening
        as a list below (not macOS-style over the trigger, which near the window's top pushed the first options
        off screen). Tested in the built app on Postgres, MySQL and SQLite: each kind of operator, a filter over
        two pages and sorted, `%_` matching only `50%_off`, case, NULLs, a quote-laden value matching nothing,
        the no-rows message, Clear.
  - [x] **11c. Edits** — in a table with a primary key, a cell edits on double-click, Enter or typing; its
        right-click menu copies it, sets it to NULL (not for a NOT NULL column) or undoes its change. Changes are
        kept in the tab by row key (`edits`: the key as read and the new values), so they outlast paging,
        sorting, filtering and switching tabs; changed cells are tinted, and an edit back to the value read is
        no change. Save sends one parameterized `UPDATE … WHERE <key>` per row (`updateRowSql`) to
        `api.db.applyChanges`, which runs them in one transaction on a session of its own (other tabs' queries on
        the connection's own session can't interleave), each having to change exactly one row: a row changed or
        deleted meanwhile, or a statement the database refuses, rolls all of it back, and the error dialog says
        which row; the changes stay. Discard drops them. A tab with changes is unsaved like a query tab with
        unsaved SQL: it shows the dot, and closing it, disconnecting or quitting asks, Save applying them.
        Tables without a primary key, and views, are read-only and say so. Values are edited as text (JSON as
        its text; bytes aren't editable) and sent as text for the database to convert. Tested in the built app on
        Postgres, MySQL and SQLite: editing, an edit back to the original, Set to NULL, Undo, changes kept
        across tabs, Save and the values in the database, a row deleted meanwhile, a CHECK violation rolling
        back the row before it, Discard, a table without a key and a view, the close prompt's Save. Found and
        fixed while testing: a save whose error dialog failed left the footer on "Saving…".
        Not yet: editing a cell to an empty string when it was NULL (an untouched editor keeps NULL).
        Adding and deleting rows (22 Dec 2026, the user's go-ahead): + and the bin at the bottom right, or
        a cell's right-click menu, one row at a time. A new row's cells left alone get their default, and
        one cleared goes back to it, so a new row can't be given an empty string. Nothing asks before a
        delete is saved: marking the row and pressing Save are already two steps. Tested on PostgreSQL 18,
        MySQL 8.4, MariaDB 13 and SQL Server 2022 (`applyChanges.conformance.test.ts`) and in the built app
        on SQLite (`e2e/rows.spec.ts`). Found and fixed on the way: on SQL Server, saving a cell of a table
        whose trigger writes other rows was refused, the trigger's rows being counted too.
- [x] **12. JSON viewer** — selected row as `JSON.stringify(row, null, 2)` in read-only CodeMirror with `json()`
      (folding included), plus a key filter box. Build the row object from `columns` (suffix repeated names, e.g.
      `id`, `id_2`). Convert first: `Uint8Array` → hex, Postgres `bigint` arrives as a
      string, dates → ISO strings. Postgres/MySQL JSON columns arrive parsed and show as nested objects.
      The Row panel shows the focused pane's active tab's selected row. A row is selected by its focused cell,
      so clicks and the arrow keys both move it. It is kept on the tab, so each tab has its own, and it comes back
      (highlighted and scrolled to) when the tab does. It goes with a new run or another result of a script, and
      when the row leaves a table's page; a table's structure view shows none. Unsaved changes show in it. The
      filter matches keys at any depth, ignoring case, keeping the objects around a match, and stays as the row
      changes. Differences from the plan above: dates stay as the database formats them (the client contract,
      which keeps microseconds), rather than ISO strings. The JSON is written out key by key, since an object
      would move integer-like column names to the front and lose a column named `__proto__`. NaN and Infinity
      show as strings, since JSON would print them as null, which reads as NULL. A binary value shows its first
      1,024 bytes and its size. SQLite has no JSON type, so JSON text there shows as a string. Tested in the built
      app on Postgres, MariaDB and SQLite (`row.test.ts` covers the JSON; `tabs.test.ts` when the selection goes):
      selecting by click and arrows, edits, Undo, Save, Refresh, paging, sorting, the structure view, tabs and
      splits each keeping their row, scripts, filtering, folding, read-only, the panel off and on, and 5 MB of
      text (about 0.65 s to select, in one measurement). Found and fixed while testing: `sizeColumns` capped widths
      right after asking for auto-size, which the grid may put off until its cells have rendered, so one long value
      could leave a column 700,000 px wide and the others off screen; the cap now goes with the request.
- [x] **ER diagram** (asked for after step 12) — "ER Diagram" in a table's right-click menu (not a view's)
      opens a tab drawing the table, the tables its foreign keys refer to and those referring to it (Related), or
      every table of its schema (Whole schema; on MySQL and SQLite, All tables), with each table's columns and
      types, a key on the primary key, a link on foreign key columns (whose tooltip says what they refer to), and a
      line per foreign key, from a crow's foot at the table with the key to a bar at the table it refers to. Drawn
      on Susun's own canvas, built on UI SDK's canvas behaviours (11 Dec 2026; React Flow before that, whose badge
      the user didn't want), laid out in groups of related tables, each by dagre, to the pane's shape (see
      `CLAUDE.md`): scroll to pan, pinch or Cmd/Ctrl-scroll to zoom, fit, an overview for more than 8 tables; a
      whole schema opens whole, as table names when too small to read; arrow keys walk between tables; a Lines
      menu chooses right-angled lines that go around tables (the default) or curves straight across;
      tables drag, and where they were left (and the pan and zoom) come back with the tab; Reset layout; Reload;
      hovering or selecting a table lights its lines; double-clicking a table or Enter opens its data; Split
      copies the tab (fitting its own pane); dropping a table closes its diagrams. New `api.db.listColumnsOf` and
      `listForeignKeys`. Tested in the built app on Postgres (a scratch database: a self-reference, a composite
      key, a key from another schema, a partitioned table), SQLite (a reference to the primary key without naming
      it, a table name in another case, a composite key out of column order) and MariaDB (a scratch server: a key
      into another database, a composite key), and on a local 76-table Postgres schema with 91 foreign keys (the
      whole schema loads in about half a second). Found while testing: a schema where most tables refer to one
      stacked them in a column too tall to read once fitted, so tall ranks now wrap, and a diagram that can't fit
      readably opens at 80% on its own table rather than at 10-25%. `model.test.ts` covers the model.
- [ ] **13. Packaging** — replace the template placeholders listed in `CLAUDE.md`; `pnpm build:mac` (or
      `build:win`/`build:linux`) writes installers to `dist/`. Sharing on macOS without warnings needs an Apple
      Developer account for signing and notarization. SQLite works in the packaged app (its utility process,
      `sqlite.process.ts`, loads the native `better-sqlite3` from inside the asar): checked on 9 Nov 2026
      in an unpacked arm64 build. macOS builds are signed and notarized (below). The app name is settled as Susun (renamed from Trowel on 9 Nov 2026):
      the userData folder and the keychain entry (`<name> Safe Storage`) are both named after it, so another
      rename would lose saved connections or list their passwords as empty.
      Still to do, in this order:
  - Done (5 Dec 2026): the template's camera, microphone, Documents and Downloads usage strings
    (`mac.extendInfo`) are gone. Electron's own `Info.plist` still has generic camera, microphone,
    audio capture and Bluetooth strings; Susun never asks for those, so they are never shown.
  - Done (5 Dec 2026): `pnpm test:e2e:packaged` packages the app (`electron-builder --dir`) and runs
    the end-to-end tests against it (`playwright.packaged.config.ts`, Playwright's `executablePath`),
    to catch what only packaging breaks, like a native module left out. All 13 pass on arm64 macOS.
  - Done (5 Dec 2026): version `0.1.0`; the snap is dropped; macOS builds a dmg and a zip for each of
    arm64 and x64 (`mac.target`), named with their architecture. An arm64 Mac packages the x64 build
    too, since better-sqlite3 ships a prebuilt binary per architecture and each app keeps only its
    own; the x64 app was packaged and its binary checked, but not run (no Intel Mac).
  - Set the Linux maintainer, once the user gives the address (see Open decisions).
  - Done (5 Dec 2026): macOS signing and notarization. electron-builder finds the Developer ID
    Application certificate in the keychain (no name in the repo; a Mac without one builds unsigned) and
    signs with the hardened runtime, with `build/entitlements.mac.plist` for the main app and for what
    it contains. `APPLE_KEYCHAIN_PROFILE=susun-notary pnpm build:mac` also notarizes and staples
    (`mac.notarize` is unset, so a build without the variable skips it); the profile was stored with
    `xcrun notarytool store-credentials susun-notary`, so the Apple ID is in the keychain, never in the
    repo. Both apps pass `codesign --verify --deep --strict`, `spctl --assess` ("Notarized Developer
    ID") and `stapler validate`, and the end-to-end tests pass on the signed arm64 app. Signing takes
    about six minutes an architecture: each file is signed by itself with a timestamp from Apple. The
    dmg itself is not signed, only the app in it, which is what Gatekeeper checks. The x64 app has
    still not been run (no Intel Mac).
  - Done (6 Dec 2026): `.github/workflows/release.yml`. On a `v*` tag (which must
    match `package.json`'s version), macOS, Windows and Linux runners each lint, type-check, test and
    build their own installers (the Mac both architectures), and a last job puts them, with
    `SHA256SUMS.txt`, on a draft GitHub Release, which the user publishes by hand. Run by hand
    (`workflow_dispatch`) it builds without a release. The Mac job signs and notarizes when the
    repo has these secrets, and builds unsigned without them: `MAC_CERTIFICATE_P12_BASE64` (the
    Developer ID certificate and key exported as a .p12, base64), `MAC_CERTIFICATE_PASSWORD`,
    `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`. Actions are pinned to commits.
    The secrets are set, and a run by hand built all three systems' installers, the Mac's signed,
    notarized and stapled (7 minutes). The workflow imports the certificate into a keychain of its
    own (`CSC_KEYCHAIN`): electron-builder's own import (`CSC_LINK`) fails on the runner, giving
    the certificate's password where the keychain's is wanted. The tag `v0.1.0` then made a draft
    release with the seven installers and `SHA256SUMS.txt`, whose sums match the files. Every
    release since has been published this way. Still to do: nobody has run the Windows or Linux
    installers.
  - Changed (22 Dec 2026, the user's choice): the Mac installers are built, signed and notarized on the
    user's Mac (`pnpm release:mac`, then `pnpm release:mac:upload` adds them to the draft), since GitHub
    can be slow to give a Mac. The workflow builds Windows and Linux only and no longer reads the five
    secrets above. `ci.yml` runs the quick checks on every push.
  - Homebrew (the user's choice, 5 Dec 2026), once the macOS build is signed and notarized: a cask in
    the organization's own tap, `susun-tech/homebrew-tap` (`Casks/susun.rb`), installed with
    `brew install --cask susun-tech/tap/susun`. Written with 0.6.0 (23 Dec 2026): the tap's own daily
    workflow moves it to the latest published release, reading its `SHA256SUMS.txt`, rather than the
    release workflow, which would need a token for another repository. It declares `auto_updates true`,
    so `brew upgrade` compares the installed app's own version and leaves one that updated itself
    (step 14) alone, and picks the arm64 or x64 download (one URL for a universal build).
    The official `homebrew/cask` comes later, once Susun meets its notability rules (GitHub stars,
    forks, watchers).
- [x] **14. Auto-updates, opt-in** — the user's choice (5 Dec 2026): users are asked before Susun ever
      checks, and a badge shows when an update is ready. Needs step 13's signed macOS build (Squirrel.Mac
      won't install an unsigned update) and its release workflow.
  - Updater: `electron-updater` (in `dependencies`, since the main process loads it) with the `github`
    provider on `susun-tech/susun`, a public repo, so releases are free to host. electron-builder then
    writes `latest*.yml` beside the installers, and macOS needs a `zip` target beside the `dmg` (the
    updater installs from the zip). Upgrade to electron-builder 27 first: it signs those update manifests
    (Ed25519, `updateManifest`) and the updater refuses one that doesn't verify, so a tampered release
    file isn't installed. Updatable: macOS, Windows' NSIS installer, the AppImage, and the deb (and rpm),
    which electron-updater installs as root through `pkexec` or `sudo`, so the user is asked for their
    password. Off in development (`app.isPackaged` false), except when testing with
    `dev-app-update.yml` and `forceDevUpdateConfig`.
  - Opt-in: a setting `checkForUpdates` (`boolean | null`, null until asked) in `Settings`. On the first
    launch of a packaged build, a small card on the connect screen asks "Check for updates
    automatically?" with Yes and No; either answer is kept, and Settings changes it later. Only a check
    reaches the network (a request to GitHub for the latest release); nothing about connections is sent.
  - Behaviour when on: check at launch and every 6 hours; `autoDownload` in the background;
    `autoInstallOnAppQuit`, so a downloaded update installs at the next quit without asking. Never
    restart by itself.
  - The badge: a pill at the right of the window's top band, on the connect screen and in the workspace
    (`app-no-drag`, so it takes clicks). "Downloading update… 40%" while it downloads, then "Update
    ready" in the accent colour. Clicking it opens a popover (UI SDK's) with the new version, a link to
    its release notes, and Restart now / Later. Restart now goes through the normal close path, which
    asks about unsaved query tabs and edited rows first, then calls `quitAndInstall`. Later hides the
    badge until the next launch (it installs at quit anyway). A failed check or download shows no badge;
    the error is in Settings.
  - Menu and Settings: Check for Updates… in the app menu (Help on Windows and Linux) works whether or not
    automatic checks are on, and says "Susun is up to date" or starts the download. Settings gets an
    Updates section: the current version, the switch, a Check now button, and the last check's time or
    error.
  - Wiring: the main process owns the updater (`src/main/updates.ts`) and keeps its state (`idle`,
    `checking`, `downloading` with a percent, `ready` with the version, `error`). Pages read it with
    `api.updates.status()`, follow it with `api.app.onUpdateChanged`, and act with `api.updates.check()`
    and `api.updates.install()`, added the usual way (`Api`, `Handlers`, preload). Every window shows the
    same state.
  - Tests: unit tests for the state machine with a fake updater; an end-to-end test that serves a fake
    release from a local `generic` provider (a newer `latest-mac.yml` and zip) and checks the first-launch
    question, the badge's states and the popover.
  - Done (7 Dec 2026), with these changes from the plan above:
    - Ask before downloading (the user's choice, 7 Dec 2026): `autoDownload` is off. A version found
      is offered in a card on the connect screen, where it interrupts nothing, and in a workspace
      only as an "Update available" pill; Download fetches it. The first-launch question and
      Settings say so. The rest is as planned: it installs at quit, Restart now is offered, and the
      app never restarts by itself.
    - electron-builder stays on 26 (stable) with electron-updater 6: version 27, which signs the
      update manifests, was still alpha. Upgrade once it is stable. Until then an update is trusted
      as a download from the GitHub release is: over HTTPS, checked against the sha512 in
      `latest*.yml`, and on macOS it must be signed by the same Developer ID.
    - The end-to-end tests don't serve a fake release: unsigned, Squirrel.Mac would refuse it. They
      replace the library's check and download and emit its events (`e2e/updates.spec.ts`).
    - Tested for real on macOS (arm64): two signed copies of the app, 0.1.0 and 0.1.1, built against
      a local `generic` feed. 0.1.0 found 0.1.1, offered it, downloaded it on Download, and Restart
      now replaced the app with 0.1.1 and started it. Not tested: an update from GitHub itself
      (needs two published releases), the x64 Mac build, Windows and Linux.
    - 0.1.0 has not been released, so the first release can already update itself. The draft
      release on GitHub was rebuilt with this step (7 Dec 2026).
  - Downloading without asking each time (the user's request, 25 Dec 2026): a setting,
    `downloadUpdates`, off until turned on in the first launch's card, beside Download or in
    Settings. A version found then downloads at once, and Update now (Restart now until then) is all
    that is left to press. It still installs at quit otherwise, and never restarts by itself.
    Found on the way and fixed: an update macOS refused after it had downloaded stayed "ready" until
    the next launch, and pressing Restart now closed the windows and installed nothing. It is now a
    failure that Settings explains and the next check tries again.
  - Choosing how updates work (the user's request, 25 Dec 2026): Change preferences…, beside Later
    and Download or Update now, opens Settings on Updates, and takes the place of the offer's
    “Download updates automatically” box. A new setting there, `installUpdates` (on, as it always
    worked), says whether a downloaded update installs at quit or only on Update now. macOS installs
    whatever its updater has been given, so an update is given to it only once it may install, and
    Update now waits for that with the windows open.
    Tried for real on macOS (arm64) with two signed copies and a local feed: with the setting off,
    quitting installs nothing and Update now installs and starts the new version; with it on, or
    turned on once an update is ready, quitting installs it; turned off after macOS has it, it still
    installs. Not tried: an update from GitHub, the x64 Mac build, Windows and Linux.
    Found on the way and fixed: an install that failed after Update now (a deb's password prompt
    dismissed, say) left Susun running with no window. It now opens one and says what went wrong.
- [x] **15. Feedback** — the user's choice (7 Dec 2026): a form in the app that posts to the
      website, so feedback is private and needs no GitHub account, and says which client and product
      it is from.
  - App: Help > Send Feedback… opens a small window with a message, an optional email for a reply
    and a line saying what is sent with it. Send posts `product` (`susun`), `client` (`desktop`),
    `version`, `platform`, `message` and `email` to `https://susun.tech/api/feedback`
    (`src/main/feedback.ts`). Nothing is sent before Send.
  - Endpoint: in the website's repo. It validates strictly, limits posts per address and per day,
    can be switched off, stores entries and sends a daily digest. The website's form uses it too,
    with `client: web` and Turnstile.
  - Not done: the app's side is tested against a stand-in for the site (unit tests and the e2e
    test), not against the real endpoint, which was still being built. Try a real send once it is
    deployed. The 0.1.0 draft on GitHub was built before this step.
- [x] **16. AI access** — the user's choice (9 Dec 2026): AI apps work in Susun over MCP, and later a
      chat sidebar in the app, with the user able to see what the AI does. One set of actions
      (`src/shared/agent.ts`) serves both. Wanted before 0.1.0.
  - [x] Part 1, read-only: the MCP server (off by default, this machine only, a token), the tools
        (`get_state`, `list_tables`, `describe_table`, `run_query`, `open_table`, `open_diagram`,
        `open_query`), read-only sessions, the “AI query” tab and the sidebar's AI activity view.
    - The protocol is written in the app (`src/main/agent/mcp.ts`), not taken from the MCP SDK,
      which would bring a web framework with it. Checked with the official SDK's client (1.32.2):
      it connected, listed the tools and called them.
    - Read-only was tried for real on PostgreSQL 18 and MariaDB 13 through that client: a plain
      write, a write in a CTE, EXPLAIN ANALYZE of a write, a function that writes, turning the
      transaction read-write, and on MariaDB DDL and a BEGIN NOT ATOMIC block were all refused and
      the rows were still there. MariaDB runs DDL inside a read-only transaction, so there the
      first-word check is what stops it. Not tried on MySQL itself, nor on Windows or Linux.
    - Not tried with a real AI app (Claude Code, Cursor) yet: only the SDK's client and the tests.
    - An AI app whose only way in is a local command (stdio), not an address, can't connect yet.
  - [x] An account for the AI (the user's choice, 9 Dec 2026, after seeing that Susun's own checks
        can't be complete and that Neon's MCP server leans on a pinned role the same way): a saved
        connection names one of its accounts for AI access, the AI's queries log in as it, and the app
        says which account that is and offers SQL to make a read-only one.
    - One list of statements a read-only session must refuse per database
      (`src/main/db/readonly.attacks.ts`), run against real servers and SQLite, so a database
      added later has to pass it. Passed on PostgreSQL 18 and MariaDB 13, as a read-only session
      and as the account the app's SQL makes. Not run on MySQL itself: the release workflow's
      `databases` job will be the first to (it has not run yet).
    - The AI's `list_tables` and `describe_table` still read through the user's own session, so
      they show table and column names the AI's account may not be able to read rows from.
    - The SQL for a read-only account was tried on PostgreSQL 18 only. On 14 and older every
      account may create tables in schema public, which that SQL can't take from one account
      alone; it says so, with the statement that ends it for all. Not tried on those versions.
    - Not done: a mode where the AI sees the schema but no rows.
  - [x] Off until the user chooses (9 Dec 2026, the user's choice): a PostgreSQL or MySQL
        connection's “AI access uses” is Not allowed, an account of the connection, or the account
        connected as. It starts as Not allowed and is always on the form.
    - Not allowed, or a connection that isn't saved, refuses every tool but `get_state`, which
      then tells only the connection's name and type. SQLite is not affected.
    - The main process refuses to open the AI's session; the page refuses the tools that read
      through the user's own session. An AI session already open stays logged in after a change
      to Not allowed, but the page stops using it.
    - Susun doesn't check that the chosen account can only read.
    - Tried on PostgreSQL 18 (`e2e/agent-account.spec.ts`). Not tried on MySQL.
  - [x] The user's tabs (9 Dec 2026): `get_state` numbers the tabs as the user sees them (through
        the panes in reading order, along each tab bar) and marks the one in front; `read_tab` reads a
        tab by number, or the one in front; `show_tab` brings one forward.
    - The user's choice, following Neon's SQL editor: an AI app reads a tab's SQL, the selection
      and each statement's error or row count, never the rows the user's own run read. To see
      data it runs a query itself, as the AI's account.
    - An error message can quote a value (a duplicate key's, say): of the user's own runs, only
      an error's first line is sent, and none for a statement that says PASSWORD or IDENTIFIED,
      whose error may quote the password. A password in any SQL sent is hidden first
      (`hidePasswords`, 19 Dec 2026, after three security reviews; best effort, since it reads
      the SQL's text).
  - [x] More to read, and previews (19 Dec 2026, the user's request for every feature MCP suits):
        `list_objects` and `read_object` (views and routines), `list_saved_queries`,
        `read_saved_query` and `list_history` (SQL and outcomes, never rows), and `preview_script`,
        which asks the user every time and only then previews the script as their own account,
        rolled back. Left out: server tools (the AI reads those catalogs with `run_query`, as its own
        account), export, import and structure editing.
    - The user's direction the same day: the schema tools read through the AI's account (a
      read-only session of its own) rather than the user's, and the history and saved queries go
      to an AI app only when AI access uses the user's own account. Tried on PostgreSQL 18
      (`e2e/agent-account.spec.ts`); not tried on MySQL or SQL Server.
  - [x] Part 2 (24 Dec 2026): writes with the user's approval in the app, statement by statement. An
        AI app or the chat asks with `run_change`; a window of its own shows the whole statement,
        the connection and the account, and it runs only if the user presses Run there.
    - The user's choices: off until turned on for a connection (“AI may ask to make changes”);
      it runs as the account AI access uses, so an account that can only read still can't write;
      one statement at a time, kept as soon as it runs, with no undo.
    - The main process holds the statement and takes the answer only from that window's page, so
      nothing else in the app can say yes. Closing it, Escape and five minutes without an answer
      run nothing; so do the AI app giving up, the chat's Stop, an account switch and a disconnect.
    - On PostgreSQL, MySQL, MariaDB, SQL Server and SQLite. On SQL Server one yes covers a whole
      batch, since a batch can't be split into its statements; the window says so. Not on an
      in-memory SQLite database, nor on a connection that isn't saved.
    - Refused without asking: accounts, databases, extensions and server settings, temporary
      tables, transactions, CALL and GRANT, and what reaches outside the database. For those, and
      for changes that must all be kept or none, the AI puts the script in a tab.
    - Tried for real: the whole thing in the built app on SQLite, on PostgreSQL 18 with an account
      of the AI's own, and from the chat with a stand-in provider; the running of a change on
      PostgreSQL 18, MySQL 8.4, MariaDB 13 and SQL Server 2022.
    - Tried with the real Claude Code (2.1, run with `-p`; 24 Dec 2026) on all five databases, with
      an account of the AI's own on the servers: changes approved, refused, denied by the database
      and with asking turned off. It found two things, both fixed the same day. Claude Code gave up
      after 60 seconds, since the answer didn't begin until the user had answered, so a tool call's
      answer is now a stream that begins at once and shows it is alive. And `describe_table` didn't
      say which columns the database numbers itself, so on PostgreSQL the AI chose the new row's
      number, which the next row the database numbers can clash with; it now says (`autoIncrement`).
    - Not tried: Cursor and other AI apps, Claude Code's interactive window, an SSH tunnel, Windows
      or Linux, the Dock's or the taskbar's notice while another app is in front.
    - Not done: a system notification, showing how many rows a statement would change before it
      runs, a script approved as a whole and run in one transaction.
  - [x] Part 3 (9 Dec 2026): a chat panel in the app, with the user's own API key. The user chose a
        panel on the right, opened from the top bar, and three providers: Claude, OpenAI, and a custom
        address for anything that speaks OpenAI's chat completions format.
    - The page keeps the conversation and carries out the tools (the same `carryOut` as MCP, so
      the same limits and the same activity view); the main process holds the keys and makes the
      requests, since the page's policy allows no remote connections.
    - Claude goes through `@anthropic-ai/sdk` (streaming, its own turns sent back unchanged,
      refusal fallbacks where the model takes them, `claude-opus-5-5` by default). OpenAI and
      custom are written against the wire format with no SDK.
    - Tested with stand-in providers only (`e2e/chat.spec.ts`): never against Anthropic, OpenAI or
      any real server, since that needs the user's key.
    - Not done: saving conversations, showing the model's thinking, attaching a table or tab by
      hand, token counts or cost, OpenAI's Responses API (reasoning models keep less between
      tool calls over chat completions).
  - Later: more tools (filter and sort a table tab, export), a tool to connect to a saved
    connection (with the user's approval), a stdio bridge, and the UI SDK's own agent tools
    (`createAgent`), which drive any of its components by name.
- [ ] **17. What HeidiSQL has that Susun doesn't** — the user's direction (10 Dec 2026): Susun should be
      able to stand in for HeidiSQL, including in a locked-down virtual desktop.
      The list is from memory of HeidiSQL, not checked against its current release; check each part against
      it before building. Don't read or copy its code (it is GPL). One part per commit, each with tests.
  - [x] Export (10 Dec 2026): rows to CSV, JSON or SQL inserts, from a table's menu (every row), a
        table tab (the rows passing its filter, in its order) and a query's result (the rows kept).
    - A table is read through a row stream on a connection of its own and written a batch at a time
      to a `.part` file renamed when complete, so its size doesn't matter, tabs keep working, and a
      failure or Cancel leaves no half-written file. The top band's pill shows progress and Cancel.
    - Tried for real: the stream on PostgreSQL 18 and MariaDB 13 (25,000 rows, parameters, an empty
      result, a batch that fails, a refused statement, cancel); the whole thing in the built app on
      SQLite and on PostgreSQL 18 (30,000 rows, and Cancel part way, after which the server had no
      statement left running). Not tried: MySQL itself (the release workflow's job will be the
      first), a MariaDB export through the app's UI, Windows or Linux, a table of millions of rows
      (memory was not measured), a disk that fills.
    - Not done: options (delimiter, line ending, a byte order mark for Excel, no header, NULL's
      spelling, guarding cells that a spreadsheet would read as a formula: CSV is written as the
      data is, so a value starting with `=`, `+`, `-` or `@` runs as one when opened in Excel), Excel, HTML, XML and Markdown, a table's CREATE statement in SQL (needs the DDL
      work below), several tables or a whole database in one file, copying rows to the clipboard,
      exporting a query's whole result beyond the 10,000 rows kept (it would mean running it
      again), an in-memory SQLite database beyond 10,000 rows.
    - CSV cells that start with `=`, `+`, `-` or `@` are written as they are: Excel may read them as
      formulas. An option to guard them is worth adding with the others.
  - [x] Import a CSV file into a table (12 Dec 2026): Import from CSV… in a table's right-click
        menu, after the Open dialog: the separator (guessed from the file's first lines), whether the
        first row is column names, each column's field (matched by name, or by position without a
        header; a column left out gets its default), and a preview of the first rows as they will go
        in. Checked against HeidiSQL 12.23's help, which says little of its dialog beyond a file
        format to describe; LOAD DATA was not used, so it works the same on every database.
    - The file is parsed as it is read (`src/shared/csv.ts`, RFC 4180, the reverse of export: an
      empty field is NULL, `""` an empty string) and inserted 100 rows to a statement (fewer for a
      very wide table), all in one transaction on a connection of its own (`src/main/import.ts`).
      A refused row rolls back the whole file and names its lines; Cancel rolls it back too. The
      top band's pill (shared with exports) shows rows and percent of the file read.
    - Values go as text for the database to convert. Found trying it on MariaDB: `true` and
      `false` are refused by a `tinyint(1)`, so in MySQL's and SQLite's boolean columns they
      become 1 and 0.
    - Tried for real: PostgreSQL 18 and MariaDB 13 (types, NULLs, rollback), the UI on SQLite and
      on PostgreSQL 18 (20,000 rows, and Cancel part way with nothing kept and nothing left
      running). Not tried: MySQL itself, Windows or Linux, a file of millions of rows.
    - Not done: encodings other than UTF-8 (a Windows-1252 file is refused, naming the line), a
      header row that isn't the first, skipping lines, other quote or escape characters, what to
      do with a duplicate key (skip or replace, as `INSERT IGNORE` and `REPLACE` would), creating
      a new table from a file, Excel files, an import button in the table tab, and LOAD DATA or
      COPY (faster, but each database's own, and LOAD DATA LOCAL is often turned off).
  - [x] SSH tunnels (and client certificates for TLS): how a bank's databases are usually reached
        (12 Dec 2026). Checked against HeidiSQL 12.23's help: it runs plink or ssh.exe with a host,
        port, user, password or key file and a local port; Susun does it in the app with `ssh2`
        (MIT, pinned), so nothing else needs installing and no local port is chosen by hand.
    - Connect through an SSH server: host, port, user, and a password, a key file (OpenSSH format,
      with a passphrase; a PuTTY .ppk is refused with how to export it) or the SSH agent. A tunnel
      is one SSH connection per login and target, shared by every session and closed after the
      last (`src/main/db/ssh.ts`, `tunneled.ts`); each database connection is a channel of its
      own over it, which the driver uses as its socket, so TLS still names the database's host.
      At first a listener on 127.0.0.1 carried them; a security review pointed out that on a
      shared machine (a virtual desktop) another user could have used it, so nothing listens. A new host key is shown and asked about once, a changed one warned about;
      trusted keys are in the `ssh_hosts` table. The SSH password and passphrase are encrypted
      in `connections.ssh_secret`.
    - TLS certificate files: a CA trusted besides the system's (with Verify), and a client
      certificate and key.
    - Tried for real: the tunnel against ssh2's own server (password, key with passphrase, wrong
      login, a refused or changed host key, a dropped SSH connection, two clients sharing one),
      PostgreSQL 18 through it in the built app (saved, restarted, not asked again) and MariaDB 13
      through it (with a cancel); a client certificate on PostgreSQL 18 (`cert` authentication,
      a CA of its own). Not tried: a real OpenSSH server, the SSH agent, Windows (Pageant), MySQL's
      client certificates.
    - Not done: a jump through more than one SSH server, keyboard-interactive login (one-time
      codes), reading `~/.ssh/config` or `known_hosts`, PuTTY keys, a TLS key with a passphrase,
      choosing ciphers.
  - [x] Structure editing (12 Dec 2026): create and alter tables, columns, indexes and foreign
        keys in the Structure view, shown as the SQL it will run before it runs. HeidiSQL 12.23's help
        says only that its table editor is "feature-rich"; this covers columns (name, type, not null,
        default, numbered, comment), the primary key, indexes, foreign keys and the table's name.
    - `src/shared/ddl.ts` (pure, unit-tested): a table's definition, the CREATE statements, and
      the plan that changes one definition into another, per database. Postgres: ALTER TABLE a
      change at a time, in one transaction. MySQL: one ALTER with every clause (a changed column
      written whole with CHANGE, keeping its collation, comment and EXTRA), foreign keys dropped
      before and added after; MySQL commits DDL as it goes, and the dialog says so. SQLite: in
      place where its ALTER TABLE can (rename, add a plain column, drop one no key or index
      uses, indexes), else the rebuild its documentation describes (new table, rows copied, old
      dropped, new renamed, indexes and triggers made again, foreign keys off and then checked
      before commit). A table with what a rebuild can't carry (CHECK, COLLATE, a generated
      column, ON CONFLICT, DEFERRABLE) is refused, with a word to use a query tab.
    - `src/main/db/describe.ts` reads the definition from each catalog with ordinary queries. An
      index on expressions, partial, or of another kind is kept whole and can only be dropped.
    - Found while trying it: Postgres reports a literal default with its type (`'none'::text`),
      shown as such; SQLite's rename during a rebuild failed on a view reading the table, fixed
      with `legacy_alter_table` around it, as SQLite's documentation suggests.
    - Tried for real: describe, create, change and rename on PostgreSQL 18, MariaDB 13 and SQLite
      (Node's, in `describe.conformance.test.ts`), including a change Postgres refuses rolling
      back whole; the editor in the built app on SQLite (`e2e/structure.spec.ts`). Not tried:
      MySQL itself, the editor's UI on a server.
    - A code review of the pull request found: typing a column's name through another column's
      name renamed both (columns now rename by row, and keep the name their references use while
      their own is taken); generated columns lost STORED or PERSISTED when written again (now
      read and kept; SQL Server can't rename a computed column at all, which the plan says); and
      SQL Server couldn't retype a primary key column (the key now moves out of the way, with a
      foreign key of the table's own that refers to it; one in another table still stops it).
      Reviewing those fixes in turn found: names that trade places, or freed by a column removed,
      left references behind (references now follow every rename at once, once no two columns
      share a name); SQL: Create table dropped NOT NULL from a generated column, and on SQLite
      wrote `generated always as (?)` (it is now the table's own CREATE statement); and Open in
      a query tab on SQL Server, stopping at a failed batch, left the change half done in an
      open transaction (it now runs under `set xact_abort on`, which rolls it all back). The
      server tests, side by side, could also meet each other's tables and sessions: they now
      run a file at a time.
    - A second review of the whole pull request found: editing a Postgres view dropped its
      options (security_invoker among them; now written into the CREATE); a split table tab
      copied its unsaved structure, which could later plan a drop of a renamed column (the copy
      has none now, and edits naming what the table no longer has are refused); drop-then-create
      edit scripts lost the object when the CREATE failed (one transaction on Postgres and
      SQLite, a warning on MySQL; a materialized view gets its indexes and grants back); SQL
      Server's drop of an account could stop half done (the login now goes first); the import
      refused a U+FFFD the file really held (bytes are now checked as they are decoded); and
      splitting the Server tab made a second one (it now moves).
    - Not done: CHECK constraints, column order (a new column goes last), partitions, table
      options (engine, charset), editing an index on expressions, a multi-column picker (columns
      are typed with commas), renaming the table in other tabs that show it, a CREATE TABLE in
      an export's SQL.
  - [x] Views, procedures, functions, triggers and events: listed in the sidebar, their SQL opened,
        edited and saved (12 Dec 2026). HeidiSQL 12.23 lists them in its database tree and edits each
        in an editor of its own whose Save runs the DDL; Susun opens the SQL in a query tab instead,
        as a script that replaces the object, so running the tab is the save.
    - A sidebar view, Views and routines, lists them by kind (`src/main/db/objects.ts` reads each
      catalog; `src/shared/objects.ts` makes the scripts, drops and templates). The script is
      CREATE OR REPLACE where the database has it (Postgres views and routines, MySQL views),
      else a DROP IF EXISTS and the database's own CREATE. A run that may have changed the
      schema (CREATE, ALTER, DROP, RENAME) makes the Tables view and this one read again.
    - Tried for real: every kind on PostgreSQL 18, MariaDB 13 and SQLite, listed, its script run
      through the app's splitter, then dropped (`objects.conformance.test.ts`); the view in the
      built app on SQLite (`e2e/objects.spec.ts`). Not tried: MySQL itself.
    - Not done: editors with fields (a routine's parameters, a trigger's timing) as HeidiSQL has,
      Postgres sequences, types and extensions, MySQL's DEFINER changed on the way, a routine's
      body hidden from an account without SHOW CREATE ROUTINE (refused, saying why).
  - [x] Server tools (12 Dec 2026): the process list with Kill, server variables and status, table
        maintenance (analyze, optimize, check, repair) and a user and privilege manager. Checked
        against HeidiSQL 12.23's release notes (its help says nothing of them): it also shows
        processes' memory and program, edits variables, and has a role manager for Postgres.
    - A Server tab (connection menu, Server tools; `features/server/`, a tab type of its own, one
      per window): Processes (`pg_stat_activity`, MySQL's processlist) with Stop query and End
      connection after a confirmation, refreshed every 5 seconds if asked; Variables and Status
      in the result grid, filtered by name; Users (Postgres's login roles, MySQL's user@host):
      add, change password, grant or revoke SELECT, INSERT, UPDATE, DELETE on a table or every
      table, drop. Each account form shows its SQL with the password hidden and runs it through
      `applyDdl`. A Postgres drop runs DROP OWNED first, which the dialog says. SQLite shows its
      pragmas and size. The SQL is in `src/shared/server.ts`.
    - Maintenance in a table's menu runs its statement in a query tab, so what it reports shows.
    - Found while trying it: MariaDB's mysql.user has no `account_locked`; the list keeps to user
      and host.
    - Tried for real: every statement on PostgreSQL 18, MariaDB 13 and SQLite, an account made,
      granted, logged in as and dropped, and Kill stopping another connection's sleep
      (`server.conformance.test.ts`); the tab in the built app on SQLite and PostgreSQL 18. Not
      tried: MySQL itself.
    - Not done: editing a variable (SET GLOBAL, ALTER SYSTEM), roles and role membership, column,
      schema and database privileges, privileges other than the four, account locking and
      expiry, memory per process.
  - [x] SQL Server (12 Dec 2026), tried against SQL Server 2022 Developer edition in Docker (the
        user allowed the download and accepted its terms). tedious 20.4.4 (MIT), pinned; it brings
        Microsoft's Azure SDK packages, all MIT. HeidiSQL reaches SQL Server through FreeTDS or ODBC;
        Susun's driver is JavaScript, so nothing else needs installing.
    - Everything item 17 added works on it: the table browser and editing, scripts split at `GO`
      into batches, export and CSV import, SSH and TLS, structure editing, views and routines
      (CREATE OR ALTER), server tools (End connection only: SQL Server can't stop another
      connection's query alone), and AI access (a rolled-back transaction, a refused-word check,
      and a db_datareader login, every attack tried on the server).
    - A security review found after the commit that the refused-word check missed a word right
      after a number: T-SQL reads `select 1commit delete from t` as a COMMIT and a DELETE, and on
      the server it did delete the rows. Fixed: a word counts unless a letter, `_`, `@`, `#` or
      `$` touches it, more words are refused, and `@@TRANCOUNT` afterwards refuses the result of a
      statement that ended its transaction. A second review found the same after a hex literal
      (`select 0xrollback delete from t` is 0x and ROLLBACK, also tried and true), so the check
      now splits the statement as T-SQL's lexer does (numbers, hex literals, then names) and
      checks each word. Such attacks are in `readonly.attacks.ts`.
    - Found while trying it: SQL Server won't alter a column an index or foreign key uses, so
      the plan drops and remakes them; its catalog names clash in collation in a UNION; the SQL a
      review showed began a transaction with `begin`, which SQL Server reads as a block.
    - Tried for real: every conformance test, the client (types, row limit, Cancel, stream), and
      the app end to end (`e2e/mssql.spec.ts`), SSH with TLS through the tunnel. Not tried:
      Azure SQL, an older SQL Server than 2022, Windows, a SQL Server that forces encryption with
      a CA's certificate (Verify).
    - Not done: Windows authentication (NTLM, Kerberos) and Azure AD logins, named instances (by
      SQL Browser), column comments (extended properties), decimals beyond 15 digits shown
      exactly, a `datetimeoffset`'s offset, Stop query in the Server tab, GO's repeat count.
  - [ ] Firebird: waiting on the user (12 Dec 2026, "skip Firebird for now"); see Open decisions.
  - Where it would run (the user, 10 Dec 2026): a company network reached only over VPN, in one of
    two layers. The first is a work computer on the VPN. The second, more restrictive, is a virtual
    desktop inside that network. Assume neither reaches the internet: no update check or download
    (GitHub), no feedback (susun.tech), no cloud AI provider. So everything must work offline, a
    failed check must stay quiet (it does), new versions arrive as an installer IT hands out, and
    AI is off or pointed at an address inside the network (the chat's Custom provider).
  - Besides HeidiSQL's features, running in a virtual desktop (Citrix) needs: a Windows build that
    has been run at all, signed and installable per machine; a setting to turn hardware acceleration
    off; the MCP server's port not fixed per machine.
- [ ] **18. Usage reports** — the user's choice (12 Dec 2026): PostHog, on its EU cloud, to see how
      many people download and use Susun and from which countries. The user was advised to make the
      app's part opt-in and agreed.
  - [x] App: one `app opened` event a start, only after a yes to the connect screen's question or
        the switch in Settings: a random id for the copy, the version and the platform, no person
        profile, the country from the request's address. `posthog-node` 6.9.0 in the main process
        (`src/main/usage.ts`, `usageReports.ts`). Turning it off forgets the id. Tested against a
        stand-in server (`e2e/usage.spec.ts`), never PostHog itself.
  - [x] The PostHog project's token is in `USAGE_TOKEN` (`src/main/usage.ts`); the project is on
        EU Cloud, and released. Not done: one real report seen arriving in PostHog.
  - [ ] In the PostHog project: turn on “Discard client IP data”, so the address is used for the
        country and not kept. The README doesn't promise this until it is on.
  - Website (its own repo): visits (cookieless) and downloads by country, and a privacy note.
  - Not done: anything beyond “opened” (which features are used), on purpose.
- [x] **19. Reformat SQL and change previews** — the user's request (16 Dec 2026), after seeing
      GitHub Next's Projections (a prototype that draws a pull request's schema change): "previews db
      migrations". Of the ways in offered, the user chose SQL scripts and the Structure view's edits,
      not ORM files.
  - [x] Reformat (`features/query/format.ts`): `sql-formatter` 15.10.1 (MIT), a statement at a
        time through Susun's own splitter, since given a whole script it broke MySQL's `DELIMITER`
        lines. A statement it can't read is left alone and its line named.
  - [x] The comparison (`src/shared/schemaDiff.ts`, pure): two lists of `TableDef`s in, each
        table's columns, indexes and foreign keys marked added, removed, changed or the same.
  - [x] The preview tab (`features/diagram/PreviewTab.tsx`): a diagram tab with a `preview`, drawn
        by the ER diagram's canvas. Changes, Before and After; the layout is worked out once, from
        the boxes at their tallest, so nothing moves between sides. Going from one side to another
        takes 260 ms: rows open and close, tables fade and grow slightly, a new key's line draws
        itself in from the table with the key, and other lines follow their rows. Reduced motion gets
        only the fades.
  - [x] From the Structure view: both sides are already known, so nothing runs.
  - [x] From a query tab (`src/main/preview.ts`): the script runs in a transaction on a client of
        its own, the tables are read, and it is rolled back. PostgreSQL, SQL Server and SQLite; MySQL
        is refused, since its DDL commits. The tables looked at closely are those whose columns or
        keys differ afterwards and those the script names.
  - Told the user "a script with COMMIT, ROLLBACK or BEGIN is refused"; built otherwise, since
    Django's `sqlmigrate` and Susun's own Open in a query tab both wrap a script in BEGIN and
    COMMIT: the script's own BEGIN and its matching COMMIT are left out, and a ROLLBACK, a COMMIT
    without a BEGIN, or a two-phase transaction is refused. On SQL Server a COMMIT or ROLLBACK can
    hide in a branch, a loop, a procedure or dynamic SQL, which no check of the text can see, so
    the database is made to refuse it: each batch runs inside an INSERT ... EXEC, where SQL
    Server allows no ROLLBACK and no COMMIT but of a transaction the batch began (see CLAUDE.md
    for what that costs: no batch that returns rows, nothing carried between batches, no USE).
  - A security review of the first version (automated, 16 Dec 2026) found three ways past the text
    check, all fixed with tests: a comment containing "to" made a ROLLBACK read as ROLLBACK TO; a
    nested comment hid a COMMIT on Postgres, or made a SQL Server batch look like CREATE
    PROCEDURE (as did a table named `proc`); and counting BEGINs and COMMITs can't follow an IF.
  - A second review (the user asked, 17 Dec 2026) found two more, both shown on real servers
    before fixing. On Postgres `-- note`, a carriage return, then `commit` is a COMMIT (a line
    comment ends at a carriage return there), and it committed the preview. On SQL Server the
    first review's fix, a transaction 32 deep, fell to `while @@trancount > 0 commit` after the
    script's own BEGIN. That was the third text check to fail there, so SQL Server's text checks
    were replaced by the INSERT ... EXEC above, which also closed the one gap left open before:
    a ROLLBACK from dynamic SQL or a procedure is now refused, with nothing kept. A second
    reader of the code found two on SQLite, which it tried on the app's own SQLite build (not
    tried again here): a NUL in a comment made a plain ROLLBACK read as ROLLBACK TO, and `pragma
journal_mode = memory` left a cancelled preview's changes in the file. A statement with a NUL
    is now refused, SQLite runs only a short list of PRAGMAs, and after each statement the
    preview checks its transaction is still open.
  - Postgres then got the same kind of block as SQL Server (the user asked, 17 Dec 2026): each
    statement runs as the EXECUTE of a DO block, where Postgres refuses a COMMIT or ROLLBACK
    however it is reached. Tried on PostgreSQL 18: a COMMIT in a block, in dynamic SQL and in a
    called procedure, savepoints, a body quoted with the preview's own tags, the lock wait and
    Cancel. SQLite has no such block, and is the one database still resting on the reading of
    the script alone.
  - Tried for real: PostgreSQL 18 and SQL Server 2022 (`preview.conformance.test.ts`: the changes
    reported, nothing kept, a failing statement, a lock another session holds, Cancel, the
    script's own transaction, a commit from dynamic SQL, in a loop or behind a branch not taken,
    a rollback from dynamic SQL or a procedure, a batch that returns rows, a procedure whose body
    rolls back); SQLite and both buttons in the built app
    (`e2e/preview.spec.ts`). The animation was looked at in slowed-down screenshots, in light and
    dark. Not tried: the server confirmation dialog and the Preview button against a server
    through the app's UI, an in-memory SQLite database's refusal, Postgres schemas other than
    `public`, a schema of hundreds of tables, reduced motion, Windows or Linux.
  - Not done: views, routines, triggers and Postgres types; a script's renames (they show as a
    drop and an add); MySQL scripts; ORM migration files; a side-by-side view or a step-by-step
    player; a menu item or shortcut for either button.

- [x] **20. Command palette** — the user asked whether one would be useful (18 Dec 2026) and
      then for it to be built. Its main use is going somewhere by typing a few letters, in a database
      with hundreds of tables; its second is being the one place every command can be found, with
      its shortcut (Reformat had to be put in the Edit menu by hand for that).
  - First version: one search field (`Cmd+P`, and View > Command Palette…) over the
    connection's tables and views, its saved queries, the other open tabs, and the commands that
    already exist as functions (new query, open, save, close tab, run, preview, reformat, split
    and maximize, the focused table's structure and ER diagram, the sidebar's views, server
    tools, edit connection, disconnect, settings). Choosing one does what its button or menu
    item does, through the same function. A command that doesn't apply now is left out.
  - Built on UI SDK's `command` part in the app's dialog, with no open or close animation.
  - The menu's commands and the palette's take their names and shortcuts from one list
    (`src/shared/commands.ts`), so they can't drift apart.
  - Left out of the first version: switching account or connection, routines and other objects,
    recent queries, a table's other actions (truncate, drop, export, import), the Row and AI
    chat panels, pages of sub-commands, and the palette on the connect screen.
  - Built otherwise than first planned: the search is Susun's own (`features/palette/match.ts`),
    not the command list's fuzzy filter, which found "Split Tab to the Right" for "bo" and, with
    the entries given to it as data, highlighted nothing and ignored the arrow keys until the
    first letter was typed. That is a bug in the pinned UI SDK version, beta.24, narrower than
    first thought: it needs `items` and a `CommandList` inside a component of one's own, which
    Susun's styled wrapper is (vercel-labs/ui#1282, open; a standalone project with only React
    and UI SDK fails on beta.24 and passes on beta.25 and beta.26, in jsdom and in Chromium,
    18 Dec 2026). Writing the items out avoided it, and lets a search of thousands of tables
    draw only the best 50.
  - UI SDK went from beta.24 to beta.26 the same day (the user's decision), released that day,
    so pnpm wrote the two versions into `minimumReleaseAgeExclude`. Its dialog now gives the
    focus back as it closes, sooner than before, which showed that an editor focused as an
    element has its caret at the start for a moment: the palette's dialog now has the editor
    take the focus itself. Unit and end-to-end tests pass on it (SQLite; the server tests
    skipped).
  - Tried in the built app on SQLite (`e2e/palette.spec.ts`): opening from the menu, the first
    entry highlighted, arrow keys, Escape and the focus going back to the editor, a table and a
    view found by name, a table tab's commands, another open tab, Reformat and New Query run
    from it, a sidebar view. With 3,000 tables a keystroke stays within a frame or two. Not
    tried: the real `Cmd+P` key press (a test can't press a menu's shortcut), a saved query
    chosen in the app (unit-tested only), a server connection, dark mode, Windows or Linux.

- [x] **21. Tabs that come back** — the user's choice (23 Dec 2026) from a list of what Susun could do
      next: the tabs open on a connection come back when it is next connected to, after a restart
      too, so quitting no longer means choosing between saving SQL to a file and losing it.
  - Each connection keeps its own: the panes and their sizes, the tabs in them and which show; a
    query tab's SQL; a table tab's view, order and filter; a diagram's scope and dragged tables;
    the Server tab. Susun still opens on the connect screen: it connects to nothing by itself.
  - Not kept, on purpose: results and rows; changed rows and structure edits, which are still
    asked about, since the table may have changed by then; the AI's query tab; previews.
  - Leaving a connection asks nothing about SQL now, only closing a tab does. If the tabs can't be
    kept, or the setting (on by default) is off, it asks as before.
  - Two windows on one connection keep a set each. A later window takes over every set no window
    has: the newest as it was, and the others' SQL.
  - A tab on a file has what the file has now. With unsaved changes of its own it keeps them, and
    if the file changed or went meanwhile it comes back on no file, so saving can't write over it.
  - Tried in the built app on SQLite (`e2e/tabs.spec.ts`): quitting, a killed app, disconnecting,
    two windows, files changed on both sides, the setting. The other tests also ran against
    PostgreSQL 18. Not tried: MySQL or SQL Server, a query file on a network drive that is gone,
    the packaged app, Windows or Linux.
  - Not done: opening the last connection at launch, the maximized pane, a table's page, a
    question when a query is running (see Later).
  - Found on the way, and there before: under load, `e2e/rows.spec.ts` sometimes lost the first
    keys typed after Tab into a new row's cell (4 of 46 runs of the version before this step, 8 of
    46 with it). It was the app, in any cell opened with Tab, and is fixed (23 Dec 2026): AG
    Grid's React wrapper has an editor select its text a second time, from a timer after it has
    opened, so what was typed by then was replaced by the next key. A person could hit it: with the
    page busy for 120 ms after Tab, typing a key every 100 ms lost the first letter every time. AG
    Grid 37.0.0 has the same code (read, not tried), so table cells have an editor of Susun's own
    (`features/table/CellEditor.ts`), which looks and works like the grid's but leaves a field that
    already has the focus alone. The test no longer waits for each editor and passed 64 of 64 runs
    with four copies at once; another holds the page's timers back, and fails every time on the
    grid's editor.
  - Also there before, and fixed (23 Dec 2026): in a table of 100 rows, the first Add row opened
    the new row's editor but left the focus on the button, so typing went nowhere, and Tab then
    Enter could press Delete row and take the new row away. The grid scrolls to the row, but React
    draws it a moment later, and an editor asked for before then opens without the focus. The row
    is now drawn before its editor is asked for (`flushSync` in `TableData.tsx`). A test in
    `e2e/rows.spec.ts` fails every time without it.
  - The user couldn't move the window on macOS by pressing and moving at once (23 Dec 2026). The cause
    is macOS 27.2, not Susun: its window server can get into a state where it refuses every window
    drag an app asks for (`performWindowDragWithEvent:`, which Electron's `app-drag` areas use), until
    the user logs out. A bare Electron window failed the same way with real drags, while an ordinary
    title bar moved. The signs are "Window move completed without beginning" from the app and "no
    client initiated window drag trait gesture to activate for mouse" from WindowServer in the system
    log. Other apps have it too (warpdotdev/warp#16508, microsoft/vscode#350518). Restarting
    the Mac cleared it (24 Dec 2026): the same build then moved every time, with no refusals logged.
    So Susun has no workaround: moving the window from the page would lose tiling and dragging to
    another Space. Think again if it comes back often.
  - Before that was known, more of the window was made to move it, since nothing shows where the band
    ends: the blank rest of the tab row (in the panes along the top), the Row and AI chat headings,
    and the blank space around the connect form and under the saved connections. Clicking that part
    of a pane's tab row no longer makes it the focused pane, since the window takes the click.
  - Two dead spots in the band itself turned up while looking: all of it while a dialog or the
    command palette was open (the popup's backdrop, as big as the window, was no-drag as the popup
    is), and a 4px strip on the connect screen, from the edge that resizes the list. Checked with
    `ELECTRON_DEBUG_DRAGGABLE_REGIONS=1` and `ELECTRON_ENABLE_LOGGING=1`, with which Electron logs
    and paints the areas it uses, and by `e2e/band.spec.ts`. By hand,
    only the top strip has been tried since macOS allowed drags again.

- [x] **22. Row-level security, to read** — the user's request (25 Dec 2026), after asking which tables
      have it: hidden rows give no error, so a table can look empty or short for no visible reason.
  - Tables with it on are marked RLS in the Tables view, and the Structure view lists their policies
    with their rules. PostgreSQL and SQL Server; MySQL, MariaDB and SQLite have no such thing.
  - SQL: Create table left a PostgreSQL table's policies out without saying so, and the table it made
    showed every row. It makes them now, and on SQL Server it names the ones it leaves out.
  - Tried on PostgreSQL 18 and SQL Server 2022, reading, the script and the app. Not tried: Azure SQL,
    SQL Server 2016 to 2019, older PostgreSQL.
  - Not done: making or changing a policy in a form, policies in a change preview.
  - Found on the way, there before, and fixed (25 Dec 2026): the Structure view and SQL: Create table
    couldn't work on SQL Server 2016, which the README says is supported, since reading a table's
    indexes used `STRING_AGG`, from 2017. A search of the SQL Server queries found
    nothing else newer than 2016. There is no container of 2016 to try it on: a database at
    compatibility level 100 on 2022 refused the old query and passes every test with the new one.
  - Found too, and not fixed: a table with a columnstore index gets a `create ... columnstore index`
    in SQL: Create table that SQL Server refuses (its columns are written as included ones).

- [x] **23. Susun tried on Windows** — the user's request (26 Dec 2026): open the app and test it on
      GitHub's Windows machines, since nobody had. `.github/workflows/windows.yml`, on the branch
      `windows` at first, and on every push to `main` since.
  - Fixed on the way, found by reading: a second copy on the same data off macOS, Susun left running
    with only its Settings window open, small windows all titled “Susun”, Zoom Out's shortcut (blocked on
    every system), New Window from a maximized one, `~\` in a key's or certificate's path.
  - Query files, on every system: one in UTF-16 opened as garbage, one in another encoding lost its
    letters when saved, a UTF-8 byte order mark broke the first statement, and an edit turned a file's
    CRLF line ends into LF.
  - A Settings button is always in sight (the user's request, the same day).
  - Ran on GitHub's Windows Server 2025 (26 Dec 2026), and all of it passed on the third run: the checks,
    160 end-to-end tests, and 74 of them again on the installed app (the 0.9.0 installer built from the
    branch: it installs, opens, keeps passwords encrypted and uninstalls without leaving its files). The
    first two runs failed on three faults of the tests, none of the app's. Pictures of the window, light and
    dark, look right, and the keyboard shortcuts work.
  - An update whose installer can't start closed Susun with nothing said (0.9.0 has this too). Fixed the
    same day, and tried on the installed app there with a real update to a build numbered 99.0.0, served
    by the test: with the download taken away Susun says so and stays, with one Windows won't run
    (`spawn UNKNOWN`) it says so and opens again, and the next try updates it and opens it.
  - Not tried: Windows 10 or 11 themselves, a high-DPI screen, SQL Server or MySQL from Windows, an SSH
    agent, an update from GitHub itself, an installer another program holds locked, the warning Windows shows for an unsigned installer.

- [x] **24. Review SQL for row changes** — the user's request (30 Dec 2026), after asking whether other
      clients show the SQL before they save. A button beside a table tab's Discard and Save shows what
      Save will run, with the values written in; Save is there too, and still takes one click without it.
  - It has no Open in a query tab, as the Structure view's has: the changes stay in the table tab, so
    running them there and then pressing Save would add each new row twice.
  - The script does what Save does on PostgreSQL 18 and MariaDB 13.1 (tried 30 Dec 2026), and SQLite's is
    checked in the app. Not tried: MySQL itself and SQL Server.

- [x] **25. A result says what its statement did** — the user's report (2 Jan 2027): a DELETE ...
      RETURNING showed the deleted row under “1 row in 15 ms”, as if it had only been read. The line now
      says “1 row deleted” (added, updated), and so does the history.
  - On SQL Server only a lone statement with OUTPUT says so; the rest still say “changed”.
  - A change an AI asks for (`run_change`) still says “1 row changed”, or “returned”.
