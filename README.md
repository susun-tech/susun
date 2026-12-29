<p align="center">
  <img src="docs/images/logo.svg" alt="Susun" width="370">
</p>

<p align="center">
  A desktop database client for PostgreSQL, MySQL, SQL Server and SQLite.<br>
  SQL editor, table browser, JSON row viewer, ER diagrams and split panes, in one window.
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/query-dark.png">
  <img src="docs/images/query-light.png" alt="Susun running a query on a shop database: the schema tree on the left, the SQL and its results in the middle, and the selected order as JSON in the Row panel on the right">
</picture>

## What "susun" means

_Susun_ (say _soo-soon_) is Malay for "to arrange" or "to stack": to put things in order, one on top
of another. You _menyusun_ books on a shelf, a _susunan_ is an arrangement, and _susun atur_ is a
layout. It's what the app does with your data, rows stacked in a grid and tabs arranged into panes,
and it's what the logo draws: three rows stacked in order, the top one tipped with copper.

## Install

On a Mac (macOS 13 or later), with [Homebrew](https://brew.sh):

```bash
brew install --cask susun-tech/tap/susun
```

Or download an installer from the [latest release](https://github.com/susun-tech/susun/releases/latest):

| System  | Download                                                                      |
| ------- | ----------------------------------------------------------------------------- |
| macOS   | the `.dmg`: `arm64` for Apple silicon, `x64` for Intel                        |
| Windows | the `-setup.exe`, for Windows 10 or later on x64 ([how to install](#windows)) |
| Linux   | the `.AppImage`, or the `.deb` for Debian and Ubuntu (both for x64)           |

The Mac app is signed and notarized by Apple. However you install it, Susun can
[update itself](#updates), and `brew upgrade` updates a copy Homebrew installed too. To remove that
copy, run `brew uninstall --cask susun`. Adding `--zap` also deletes your saved connections, open
tabs, query history and settings.

### Windows

Run the `-setup.exe`. It asks nothing: it installs Susun for your own account, adds it to the Start
menu and the desktop, and opens it. After that, Susun can [update itself](#updates).

The installer isn't signed yet, so Windows may stop it first:

- **“Windows protected your PC”** means Windows doesn't know the installer, not that it found something
  wrong with it. If you downloaded it from the
  [releases page](https://github.com/susun-tech/susun/releases/latest), choose **More info**, then
  **Run anyway**. On a work computer your organization may have turned that off.
- **Smart App Control**, on some Windows 11 computers, may block it, and Windows has no way to allow a
  single app. If it does, Susun can't be installed there until it's signed.

To make sure the download is the file we published, compare its checksum with the one in the release's
`SHA256SUMS.txt` (capital letters don't matter). In PowerShell, in the folder you downloaded it to:

```powershell
Get-FileHash susun-*-setup.exe
```

To remove Susun, open **Settings > Apps > Installed apps** (**Apps & features** on Windows 10) and
uninstall it there. That keeps your saved connections, open tabs, query history and settings, in case
you install it again. To delete those too, delete the folder `%APPDATA%\susun`.

## Features

### SQL editor

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/editor-dark.png">
  <img src="docs/images/editor-light.png" alt="A script opened from the Saved queries list: four statements that restock products running low and report on stock, and below them each statement's line, result and time">
</picture>

- Syntax highlighting and keyword completion in each database's own dialect.
- **⌘Enter** runs the selection, or the whole script. Susun splits a script into statements the way
  psql, the mysql client and sqlite3 do (quotes, comments, Postgres dollar quotes, MySQL
  `DELIMITER`, trigger and routine bodies), runs them one at a time with a result for each, and
  stops at the first error.
- **Reformat** (**⌥⇧F**, or **Edit > Reformat SQL**) lays out the selection, or the whole script,
  in the database's own dialect, one statement at a time, so comments and `DELIMITER` lines
  between statements stay as they are. One undo takes it back.
- **Preview** draws what a script would do to your tables before you run it for real: see
  [Change previews](#change-previews).
- Each query tab has its own database session, so tabs run side by side, and a transaction, temp
  tables and settings stay in the tab that made them. **Cancel** stops only that tab's query.
- Values arrive exactly as stored: 64-bit integers aren't rounded, and dates and times appear as the
  database formats them, microseconds included, without time-zone shifts.
- Results show up to 10,000 rows, and say so when a query returned more.
- Your tabs come back when you connect to a database again, after a restart too: their panes, a
  table's filter and order, and SQL you haven't saved. They are kept on your computer, without
  results or rows, and nothing runs until you run it. You can turn this off in **Settings**.
- Open and save `.sql` files (**⌘O**, **⌘S**). Susun asks before closing a tab with unsaved SQL, and
  before leaving a table with unsaved changes.
- **Saved queries** lists the `.sql` files you've saved or opened while connected to a database, and
  **Recent queries** keeps its last 1,000 runs.

### Table browser

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/table-dark.png">
  <img src="docs/images/table-light.png" alt="The customers table filtered to Selangor and sorted by name, with two edited cells highlighted and Discard and Save buttons at the bottom">
</picture>

- Double-click a table to browse it 100 rows at a time. Sorting and filtering run in the database,
  so they cover the whole table, not just the page on screen.
- Tables with a primary key can be edited in place, and their rows deleted; any table can be given
  new rows (**+**, at the bottom right), whose cells left alone get the column's default. Changes
  stay marked until you **Save**, which applies them all in one transaction, or **Discard**.
  **Review SQL…** shows the statements first, if you want to check them.
- The **Structure** view lists a table's columns, indexes and foreign keys, and changes them:
  rename, retype or add a column, change what it may hold or its default, change the primary key,
  add or drop an index or a foreign key, or rename the table. **Review SQL…** shows exactly what
  will run before it runs, and offers to open it in a query tab instead. PostgreSQL, SQL Server and
  SQLite run it in one transaction, so a failure changes nothing; on SQLite, a change its
  `ALTER TABLE` can't make rebuilds the table, keeping its rows, indexes and triggers. **New
  table** (in the Tables header) makes a table the same way, and **SQL: Create table** in a table's
  menu opens the SQL that makes it.
- Tables with row-level security on are marked **RLS** in the list (PostgreSQL and SQL Server), and
  their Structure view shows each policy: what it applies to, its rule and, on PostgreSQL, the roles
  it is for. To change one, use SQL. On PostgreSQL, **SQL: Create table** includes the policies; on
  SQL Server it names those it leaves out. SQL Server shows policies only to an account allowed to
  see them, so there a table with no mark may still hide rows.
- Right-click a table to view its data or structure, open its ER diagram, copy its name, start a
  `SELECT`, export it, import a CSV file into it, or truncate or drop it (after asking).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/structure-dark.png">
  <img src="docs/images/structure-light.png" alt="The products table's Structure view with a new weight column, a comment on stock and a new index, and over it the Review SQL dialog listing the four statements that will run in one transaction">
</picture>

### Views and routines

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/objects-dark.png">
  <img src="docs/images/objects-light.png" alt="The Views and routines list in the sidebar, with views, a materialized view, functions, a procedure and a trigger; the low_stock view is open as the script that replaces it, and its SELECT has been run, listing seven products running low">
</picture>

- The sidebar's **Views and routines** lists the database's views, functions, procedures,
  triggers and events (those it has: SQLite has views and triggers; PostgreSQL also materialized
  views).
- Click one to open the SQL that makes it in a query tab, as a script that replaces it: edit it
  and run the tab to save the change. **+** beside each kind opens a template for a new one, and a
  right-click drops one (after asking).

### Server tools

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/server-dark.png">
  <img src="docs/images/server-light.png" alt="The Server tab's Processes: four other connections to the shop database, one a checkout left idle in a transaction and one a restock waiting for it, each with Stop query and End connection buttons">
</picture>

- **Server tools** in the connection menu opens a tab with the server's **Processes** (each other
  connection, what it's running and for how long, with **Stop query** and **End connection**;
  it can read again every 5 seconds), its **Variables** and **Status**, filtered by name, and its
  **Users**: add one, change a password, grant or revoke SELECT, INSERT, UPDATE and DELETE on a
  table or every table, or drop one, each shown as its SQL (with the password hidden) before it
  runs. SQLite has no server, so it shows its settings and size.
- A table's right-click menu has **Maintenance**: Analyze, Vacuum and Reindex on PostgreSQL;
  Analyze, Check, Optimize and Repair on MySQL; Update statistics, Check and Rebuild indexes on SQL
  Server; Analyze, Check integrity and Reindex on SQLite. Each runs in a query
  tab, which shows what it reports.

### Export and import

- Export rows as **CSV**, **JSON** or **SQL inserts**: a whole table from its right-click menu,
  the rows that pass a table tab's filter (in its order) from the tab's **Export** button, or a
  query's result from the same button beside **Run**.
- A table is read on a connection of its own and written as it arrives, so it can be any size
  without filling memory, and your tabs keep working meanwhile. The top bar shows how far it is,
  and **Cancel** stops it, leaving no half-written file.
- CSV follows RFC 4180, with a header row; NULL is an empty field and an empty string is `""`.
  SQL inserts are written for the database you're connected to, 100 rows to a statement. They
  hold the rows only, not the table's definition.
- A query's result exports the rows Susun kept of it, at most 10,000.
- **Import from CSV…** in a table's right-click menu reads a CSV file into the table. Susun guesses
  the separator (comma, semicolon, tab or pipe) and whether the first row names the columns, and
  matches the file's fields to the table's columns by name; you can change any of it, and a
  preview shows the first rows as they will be inserted. A column left out gets its default.
- An empty field is NULL and `""` is an empty string, as in an export, so a file Susun exported
  comes back as it was. The database turns each field into its column's type; `true` and `false`
  go into MySQL's and SQLite's boolean columns as 1 and 0. The file must be UTF-8.
- The rows go in batches on a connection of their own, all in one transaction: if the database
  refuses one row, none of the file is kept, and Susun says which lines it was. The top bar shows
  how far it is, and **Cancel** rolls it back.

### Row panel

The selected row of whichever grid you're in, as read-only JSON, with folding and a filter by key.
A Postgres JSON column shows up nested, like the order's shipping address in the screenshot at the
top. It works for query results and table rows alike, and shows a table row's unsaved changes.

### ER diagrams

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/diagram-dark.png">
  <img src="docs/images/diagram-light.png" alt="An ER diagram of the shop schema: products, categories, suppliers, customers, orders, order items, payments and reviews, joined by crow's foot lines">
</picture>

Choose **ER Diagram** from a table's right-click menu to see that table and every table its foreign
keys link it to, or switch to **Whole schema**. Lines end in a crow's foot at the table holding the
key. Scroll to pan, and pinch or scroll with Cmd or Ctrl to zoom; a large schema opens zoomed out to
its table names, grouped by how the tables are linked. The **Lines** button chooses between
right-angled lines that go around tables and curves straight across. Tables can be dragged around, and the layout,
pan and zoom stay with the tab.

### Change previews

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/preview-dark.png">
  <img src="docs/images/preview-light.png" alt="A preview of a migration on the shop schema: a new wishlists table marked New, linked to customers and products by green lines; discontinued_at added to products in green, phone struck through in red on customers, and rating in reviews changed from smallint to integer">
</picture>

See what a change to your tables would do before it happens, as a diagram.

- **Changes** shows both sides at once: what's added is green with a plus, what's removed is red,
  struck through, with a minus, and a column that changes shows both values (`integer → bigint`).
  **Before** and **After** show one side each, and switching between them plays the change: columns
  open and close, tables and foreign key lines come and go. Tables stay where they are throughout.
- **Preview** in a table's Structure view draws the changes you've made there and not yet run.
  Nothing touches the database, and it works on every database.
- **Preview** in a query tab tries the script: Susun runs it in a transaction on a connection of its
  own, reads the tables, and rolls all of it back. If a statement fails, it tells you which, and
  the database's error. This works on PostgreSQL, SQL Server and SQLite. MySQL commits a change to
  a table as it runs, so there is nothing to roll back, and the button says so.
- A script's own `BEGIN` and `COMMIT` are left out, since the preview's transaction stands in for
  them. A script with a `ROLLBACK`, or a `COMMIT` it has no `BEGIN` for, is refused before anything
  runs.
- On PostgreSQL and SQL Server the database itself is made to refuse a `COMMIT` or `ROLLBACK`,
  wherever it hides: behind an `IF`, in a loop, in a procedure the script calls, in dynamic SQL.
  On PostgreSQL each statement runs through `EXECUTE` in a `DO` block, and on SQL Server each
  batch inside an `INSERT ... EXEC`; neither allows a transaction to be ended from there.
- That has a price. On SQL Server a batch that returns rows can't be previewed, `SET` options and
  temporary tables don't carry from one batch to the next, and a script with `USE` is refused. On
  PostgreSQL `SELECT ... INTO` a new table and `SET TRANSACTION` can't be previewed, and a
  savepoint needs a plain name.
- Trying a script is real work for the database while it lasts: it takes the locks the script
  takes, and gives up after 3 seconds of waiting for one. A rollback doesn't give back sequence
  numbers the script used, or undo what it does outside the database. On a server, Susun asks
  before the first preview.
- Not shown yet: views, routines, triggers and types; and a rename made by a script shows as one
  thing removed and another added (the Structure view knows a rename when it makes one).

### Panes and tabs

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/panes-dark.png">
  <img src="docs/images/panes-light.png" alt="Three panes: a monthly revenue query on the left, the products table top right, and the orders table's structure bottom right, with Recent queries in the sidebar">
</picture>

- Split the tab area like VS Code's editor groups: **⌘\\** splits the current tab to the side, or
  drag a tab onto another tab bar, or onto the edge of a pane to split it.
- Maximize a pane, jump between panes with **⌘1** to **⌘9**, and close a tab's neighbours from its
  right-click menu.
- Rearranging panes never reloads them: an editor keeps its undo history and a grid its scroll
  position.

### Command palette

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/palette-dark.png">
  <img src="docs/images/palette-light.png" alt="The command palette over a query tab, searching for “re”: the reviews table, Reformat SQL with its shortcut, the monthly_revenue view, the Recent Queries view, Preview Changes and Settings, with the matched letters in bold">
</picture>

- **⌘P**, or **View > Command Palette…**, opens one search field: type a few letters to go to a
  table, a view, a saved query or an open tab, or to run a command.
- It lists only the commands that apply to the tab in front, each with its shortcut, so it is also
  where to find what can be done and how.
- It finds a name by its start, by the first letters of its words (`oi` → `order_items`), or by
  its letters in order, and puts the best match first.

### Connections

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/connect-dark.png">
  <img src="docs/images/connect-light.png" alt="The connect screen, with saved SQLite, MySQL, PostgreSQL and SQL Server connections on the left and the selected connection's settings on the right: its address, accounts, AI access and SSL">
</picture>

- PostgreSQL, MySQL (and MariaDB), SQL Server and SQLite.
- SQL Server: SQL Server 2016 and newer, or Azure SQL, with a SQL login (not Windows
  authentication). A query tab's script is split at `GO` lines, and each batch goes whole, as
  SSMS sends it, so its variables last the batch. Decimals arrive as JavaScript numbers, so one
  with more than 15 significant digits is rounded on screen, and a `datetimeoffset` shows in UTC.
  Server tools can end another connection but not stop only its query.
- TLS: off, require (encrypted), or verify (also checks the certificate and host name against the
  system's trusted certificates). **Use certificate files** adds a CA to trust (such as a company's
  own) and a client certificate and key, for a server that asks for one.
- SSH tunnels: **Connect through an SSH server** reaches the database through a jump host, as
  `ssh -L` does, logging in with a password, a private key file (OpenSSH format; a passphrase if it
  has one) or your SSH agent (Pageant on Windows). The first time, Susun shows the server's host
  key fingerprint and asks whether to trust it; it warns if that key later changes. Every tab of a
  connection shares one SSH connection. The SSH password and passphrase are saved encrypted, like
  the database password.
- Saved connections keep their passwords encrypted with the system keychain.
- Keep several accounts on one connection (**Add another account**) and switch between them from the
  bar at the bottom of the sidebar, without closing your tabs, to see the database as each user does.
- Switch to a recent connection from the bar at the bottom of the sidebar.
- If the server drops the connection, Susun reconnects the next time you run something. It never
  sends a statement twice, and if the lost session held state, such as an open transaction, it
  tells you before running anything else.
- Each window (**⌘N**) has its own connection, tabs and panes.

Light and dark themes follow the system, and each database type has its own accent colour.

### Keyboard shortcuts

| Shortcut                  | Action                            |
| ------------------------- | --------------------------------- |
| **⌘Enter**                | Run the selection, or the script  |
| **⌘P**                    | Command palette                   |
| **⌥⇧F**                   | Reformat SQL                      |
| **⌘T**                    | New query                         |
| **⌘O** / **⌘S** / **⇧⌘S** | Open, save, save as a `.sql` file |
| **⌘W**                    | Close tab                         |
| **⌘\\**                   | Split the current tab to the side |
| **⌘1** to **⌘9**          | Go to pane 1 to 9                 |
| **⌘N** / **⇧⌘W**          | New window, close window          |
| **⌘,**                    | Settings                          |

On Windows and Linux, use **Ctrl** in place of **⌘**.

## Updates

Susun asks once, the first time it opens, whether it may check for updates. If you say yes, it asks
GitHub for the latest release when it opens and every few hours, and tells you when there is a new
version: in a card on the connect screen, or a small badge while you're working. Choose **Download**
to fetch it, then **Update now** to restart into it.

**Change preferences…**, beside those buttons, opens **Settings > Updates**, where you choose how much
of this Susun does by itself:

- **Check for updates automatically**: off until you say yes.
- **Download updates automatically**: off, so nothing downloads until you choose Download. On, a new
  version downloads by itself and the badge says when it's ready.
- **Install updates automatically**: on, so a downloaded update installs when you quit. Off, it
  installs only when you choose Update now.

Susun never restarts by itself, and sends nothing about your connections. **Check for Updates…** in
the menu works whatever you choose.

## AI chat

A workspace's top bar opens an **AI chat** panel on the right, where you ask about the database
you're connected to in plain words. It uses your own account with an AI provider: in **Settings >
AI chat**, choose **Claude (Anthropic)**, **OpenAI**, or **Custom** for anything that speaks
OpenAI's format at an address you give (xAI's Grok, OpenRouter, a local model in Ollama, ...), then
save your API key and pick a model. You pay the provider for what you use; Susun adds nothing.

The model works through the same tools as an AI app does (below), under the same limits: its queries
run read-only in a tab named **AI query** where you see them, it reads the SQL in your tabs but not
their results, and on a connection to a server it reads nothing until the connection's **AI
access uses** allows it. For a change to your data it puts the SQL in a tab for you to run, or asks
you first where the connection allows that. What it reads goes to the provider you chose. Your API
key is kept encrypted on your computer and goes only to that provider. A conversation isn't saved:
it ends with **New chat** or when the window closes.

## AI access

Susun can let an AI app on your computer work in it, through the Model Context Protocol (MCP),
which Claude Code, Cursor and other AI apps speak. It is off until you turn it on in **Settings >
AI access**.

With it on, the AI app can look at what you're connected to and which tabs are open, read the SQL
in a tab, list and describe tables, read the SQL of views and routines, read your saved queries and
the history of what you ran (their SQL and how each ended, not their rows), run queries that read,
open tables, diagrams and queries in tabs, and ask to preview a script. You see it happen: its SQL
runs in a tab named **AI query**, and the sidebar's **AI activity** view lists everything it did.

- **It can't change your data by itself.** Its queries run in a read-only session, where the
  database itself refuses a write. When it wants to change something, it puts the SQL in a query
  tab for you to read and run yourself, unless you let it ask.
- **It can ask to make a change, if you let it.** Turn on **AI may ask to make changes** in a saved
  connection's form (it is off until you do). The AI app, or the chat, can then ask to run one
  statement at a time. Susun shows you the whole statement in a window of its own, with the
  connection and the account it would run as, and it runs only if you press **Run** there. It runs
  as the account **AI access uses**, so an account that can only read still can't write, and it is
  kept as soon as it runs: there is no undo. On SQL Server you approve a whole batch at a time.
  Closing the window runs nothing, nor does leaving it for five minutes, and **Stop Asking**
  refuses every later request until you next connect. Changes you approved are in your query
  history, marked as asked for by AI.
- **A preview asks you every time.** To show you what a change to the schema would do, it can ask
  to preview a script, but only when AI access uses the account you're connected as: a preview
  runs as you, so an AI app with a narrower account of its own could learn from it what that
  account can't read. Such an app leaves the script in a query tab for you to preview. Susun puts the script in a query tab and asks you in a dialog, each time,
  not once per connection. Only if you agree does it run the script, as your own account and not
  the AI's, in a transaction it rolls back, and draw the preview as **Preview** in a query tab
  does (see [Change previews](#change-previews)). Agree only to a script you would be willing to
  run: a rollback doesn't undo what a script does outside the database.
- **You choose which account it uses.** On a PostgreSQL, MySQL or SQL Server connection, AI apps
  can read nothing until you say how: the connection form's **AI access uses** is **Not allowed** until
  you pick an account (and the connection must be saved, which is where the choice is kept).
  Best is an account that can only read what the AI should see: add it to the connection (**Add
  another account**) and choose it. The AI's queries, and its reads of tables, views and
  routines, then log in as it, whichever account you use yourself, and the database refuses the
  rest. On PostgreSQL, whose catalog any account may read, Susun's tools also show the AI only
  the tables and views its account can select from and the routines it can run; it could still
  find the others' names by querying the catalog itself.
- **Your history and saved queries only go with your own account.** They are Susun's, not the
  database's, so no account can limit them, and you ran and wrote them as yourself. So an AI app
  reads them only when **AI access uses** is **The account you’re connected as** (or on SQLite):
  with an account of its own, it would see through them what that account can't. The **AI activity** view says which account
  the AI is using, and copies SQL that makes a read-only one on that database for you to
  read and run. You can also choose **The account you’re connected as**. Read-only still stops
  changes to the database's data and structure then, but it can't stop everything an account with
  wide rights may do: a superuser can call functions that read the server's files or end other
  sessions, for example. Susun refuses the ones it knows. A SQLite file has no accounts and is
  opened read-only instead.
- **It is local.** The server listens on this computer only and needs a token, which Settings
  copies for you. Settings can also replace the token.
- **What it reads leaves your computer.** Rows a query returns go to the AI app, and from there to
  its AI provider. Susun sends the app at most 200 rows of a result.
- **It reads your SQL, not your results.** Ask it about “this query” or “my second tab” and it
  reads that tab's SQL, what you've selected in it, and the error or row count of its last run.
  A password in any SQL it's given (a tab, a saved query, the history, a routine) is hidden
  first, and of an error it gets only the first line, since what follows can quote a row; the
  error of a statement that holds a password is left out, since it may quote the statement.
  The rows your own run returned are never sent: to see data, the AI runs a query itself, as its
  own account, in a tab you can see.

To connect an AI app, give it the address Settings shows (`http://127.0.0.1:47811/mcp`) and the
token as an `Authorization: Bearer` header. For Claude Code, Settings copies the whole command.

## Feedback

**Help > Send Feedback…** sends a message to the people who make Susun. With it go Susun's version
and your system (macOS, Windows or Linux, and its processor type), and an email address if you give
one for a reply. Nothing is sent until you press **Send**, and nothing about your connections or
queries is ever sent.

## Usage reports

Susun asks once whether it may send anonymous usage reports, and sends none unless you say yes.
With them on, each time Susun opens it sends one report to [PostHog](https://posthog.com), which
stores it in the EU: a random id for this copy of Susun, Susun's version and your system (macOS,
Windows or Linux, and its processor type). PostHog works out your country from the address the
report came from. Nothing about your connections, queries or data is ever sent. Turn the reports
off in Settings and Susun forgets the id. A copy run from the source code sends none.

## Status

Susun is in active development. It's developed and tested on macOS; the Windows and Linux builds pass
the automated tests but haven't been tried by hand.

## Development

You'll need Node 24 and pnpm 11.

```bash
pnpm install       # also downloads Electron and rebuilds the native modules for it
pnpm dev           # run the app with hot reload
pnpm test          # unit tests (Vitest)
pnpm lint          # oxlint
pnpm typecheck     # TypeScript, main and renderer
pnpm build         # typecheck, then build into out/
pnpm build:mac     # package with electron-builder into dist/ (also build:win, build:linux)
pnpm icons         # remake the app icons from the logo (needs rsvg-convert)
```

Susun is built with Electron, React, TypeScript and Vite (electron-vite). The database drivers
(`pg`, `mysql2`, `tedious`, `better-sqlite3`) run in the main process, and the page reaches
them only through a small typed API. [`CLAUDE.md`](CLAUDE.md) describes the architecture in detail, and
[`PLAN.md`](PLAN.md) tracks what's done and what's next.

The screenshots use _kedai_ (Malay for "shop"), a made-up online shop selling kopi, kuih, batik and
crafts. Every name and contact detail in it is invented.

## License

Susun is licensed under the [MIT License](LICENSE): use it, fork it, change it and ship your own
version, as long as the license and its copyright notice go with it.
