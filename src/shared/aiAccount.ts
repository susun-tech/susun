import { quoteIdent } from './sql'
import type { DbType } from './types'

// The name the SQL below gives the account.
export const AI_ACCOUNT_NAME = 'susun_ai'
// What the user replaces before running it.
export const PASSWORD_PLACEHOLDER = 'CHANGE-THIS-PASSWORD'

// SQL an admin runs to make an account that can only read, for AI apps' queries (AI access): the
// database then refuses whatever that account may not do, which no check of Susun's can promise.
// Susun only shows it: the user reads it, sets a password and runs it. Null for a database with
// no accounts. A new database type gets an entry here, or says why it has none.
const SQL: Record<DbType, ((database: string) => string) | null> = {
  postgres: (database) => `-- An account that can only read, for AI access in Susun.
-- Run this as an admin, with a password of your own in place of ${PASSWORD_PLACEHOLDER}.
-- Then add the account to this connection in Susun (Edit connection) and choose it under
-- “AI access uses”.
create role ${AI_ACCOUNT_NAME} login password '${PASSWORD_PLACEHOLDER}';
grant connect on database ${quoteIdent('postgres', database || 'your_database')} to ${AI_ACCOUNT_NAME};
-- Repeat these three for each schema the AI may read. To keep a table from it, grant select on
-- the others one by one instead.
grant usage on schema public to ${AI_ACCOUNT_NAME};
grant select on all tables in schema public to ${AI_ACCOUNT_NAME};
alter default privileges in schema public grant select on tables to ${AI_ACCOUNT_NAME};
-- Its transactions start read-only. This is a default the account could turn off again (Susun's
-- own read-only session doesn't let it): the grants above are what limit it.
alter role ${AI_ACCOUNT_NAME} set default_transaction_read_only = on;
-- On PostgreSQL 14 and older, every account may create tables in schema public. To end that,
-- for every account that wasn't granted it by name (PostgreSQL 15 and newer already do this):
--   revoke create on schema public from public;
-- Every account may also make temporary tables, which hold nothing once it disconnects. To end
-- that too, for every account:
--   revoke temporary on database ${quoteIdent('postgres', database || 'your_database')} from public;
-- A new account may still call most functions. If one of yours acts outside the database
-- (sends a message, calls a service), take that right away:
--   revoke execute on function your_function(argument_types) from public;
`,
  mysql: (database) => `-- An account that can only read, for AI access in Susun.
-- Run this as an admin, with a password of your own in place of ${PASSWORD_PLACEHOLDER}.
-- Then add the account to this connection in Susun (Edit connection) and choose it under
-- “AI access uses”.
create user '${AI_ACCOUNT_NAME}'@'%' identified by '${PASSWORD_PLACEHOLDER}';
-- Only this database, and no FILE privilege, so it can't read or write the server's files.
grant select, show view on ${quoteIdent('mysql', database || 'your_database')}.* to '${AI_ACCOUNT_NAME}'@'%';
`,
  mssql: (database) => `-- An account that can only read, for AI access in Susun.
-- Run this as an admin, with a password of your own in place of ${PASSWORD_PLACEHOLDER} (SQL Server
-- asks for upper and lower case letters, a digit and a symbol). Then add the account to this
-- connection in Susun (Edit connection) and choose it under “AI access uses”.
create login ${AI_ACCOUNT_NAME} with password = '${PASSWORD_PLACEHOLDER}';
use ${quoteIdent('mssql', database || 'your_database')};
create user ${AI_ACCOUNT_NAME} for login ${AI_ACCOUNT_NAME};
-- db_datareader reads every table and view in this database, and nothing else. To keep a table
-- from it:
--   deny select on dbo.your_table to ${AI_ACCOUNT_NAME};
alter role db_datareader add member ${AI_ACCOUNT_NAME};
`,
  sqlite: null
}

export function readOnlyAccountSql(type: DbType, database: string): string | null {
  return SQL[type]?.(database) ?? null
}
