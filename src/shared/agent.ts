// What an AI app can do in Susun, over MCP (src/main/agent). Each tool is carried out in the
// front main window's page (features/agent/actions.ts), where the user sees it happen.

export interface AgentTool {
  name: string
  // For the model: what it does and when to use it.
  description: string
  // A JSON Schema for its arguments.
  inputSchema: {
    type: 'object'
    properties: Record<string, { type: string; description: string; enum?: string[] }>
    required?: string[]
    additionalProperties: false
  }
}

const TABLE = {
  schema: {
    type: 'string',
    description:
      'The table’s schema (PostgreSQL only). Leave it out when only one schema has a table of that name.'
  },
  name: { type: 'string', description: 'The table’s or view’s name.' }
}

// The kinds of object list_objects gives (src/shared/objects.ts), for read_object's argument.
const OBJECT_KIND = {
  type: 'string',
  enum: ['view', 'materialized view', 'function', 'procedure', 'trigger', 'event'],
  description: 'Its kind, as list_objects gives it.'
}

export const AGENT_TOOLS: AgentTool[] = [
  {
    name: 'get_state',
    description:
      'What Susun’s front window is connected to (the connection’s name, the database type and the account) and the tabs open in it. Call this first. If no database is connected, ask the user to connect in Susun. Each tab has a number: they count through the panes in reading order (left to right, top to bottom) and along each pane’s tab bar, so they are the order the user sees. “inFront” marks the tab the user is on, and “showing” the tab showing in each pane. The numbers change as tabs open, close and move, so call this again before using one.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'read_tab',
    description:
      'Reads a tab: a query tab’s SQL, the text selected in its editor, and how its last run went (each statement’s error or row count). Use it when the user speaks of “this query”, “my tab” or an error they got. It never returns the rows of the user’s own run: to see data, run a query yourself with run_query. For a table tab it says which table, view, page, order and filter.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: {
          type: 'integer',
          description: 'The tab’s number from get_state. Leave it out for the tab the user is on.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'show_tab',
    description: 'Brings an open tab to the front for the user, by its number from get_state.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: { type: 'integer', description: 'The tab’s number from get_state.' }
      },
      required: ['tab'],
      additionalProperties: false
    }
  },
  {
    name: 'list_tables',
    description:
      'Lists the tables and views of the connected database. rowSecurity marks a table with row-level security on: a query may return only some of its rows, with nothing to say so. On SQL Server the mark is missing when your account may not see the policy, so there no mark doesn’t mean that you get every row.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'describe_table',
    description:
      'A table’s columns (name, type, nullable, default, primary key) and the foreign keys from it and to it. The database numbers a column with autoIncrement itself: leave it out of an INSERT rather than choose a number.',
    inputSchema: {
      type: 'object',
      properties: TABLE,
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'run_query',
    description:
      'Runs SQL that reads (SELECT, WITH, VALUES, TABLE, SHOW, EXPLAIN, DESCRIBE) and returns the rows. It runs in a read-only session, so a statement that changes anything is refused: use run_change or open_query for those. The user sees the SQL and its results in a tab named “AI query”. At most 200 rows come back, so aggregate or add a LIMIT. Several statements separated by semicolons run one after another.',
    inputSchema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'The SQL to run, in the connected database’s dialect.' }
      },
      required: ['sql'],
      additionalProperties: false
    }
  },
  {
    name: 'run_change',
    description:
      'Asks the user to let you run one statement that changes data or tables, views and routines (INSERT, UPDATE, DELETE, MERGE, TRUNCATE, CREATE, ALTER, DROP). Only where get_state says mayAskForChanges; elsewhere it is refused, so use open_query. Susun shows the user the statement whole in a window of its own, and it runs only if they press Run there: tell them it is waiting for them, and that you wait up to 5 minutes. It runs as the same account as your queries, on a connection of its own, and is kept as soon as it runs: there is no undo. One statement a call (one batch on SQL Server), without BEGIN or COMMIT; for changes that must all be kept or none, put the script in a tab with open_query. Read what it would touch with run_query first, and ask only for what the user wants done. It returns the number of rows changed, or the rows of a RETURNING or OUTPUT clause. If the user says no, don’t ask for the same change again.',
    inputSchema: {
      type: 'object',
      properties: {
        sql: {
          type: 'string',
          description: 'The one statement to run, in the connected database’s dialect.'
        }
      },
      required: ['sql'],
      additionalProperties: false
    }
  },
  {
    name: 'open_table',
    description:
      'Opens a table in a tab for the user to look at: its rows, or its structure. It returns nothing about the table; use describe_table or run_query to read it yourself.',
    inputSchema: {
      type: 'object',
      properties: {
        ...TABLE,
        view: {
          type: 'string',
          enum: ['data', 'structure'],
          description: 'What the tab shows. Rows by default.'
        }
      },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'open_diagram',
    description:
      'Opens an ER diagram for the user: the table and the tables its foreign keys link it to.',
    inputSchema: {
      type: 'object',
      properties: TABLE,
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'open_query',
    description:
      'Puts SQL in a new query tab without running it, for the user to read and run themselves. Use it for anything that changes data or the schema (INSERT, UPDATE, DELETE, CREATE, ALTER, DROP) that run_change doesn’t take or isn’t allowed for, and tell the user it is waiting for them.',
    inputSchema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'The SQL to put in the tab.' }
      },
      required: ['sql'],
      additionalProperties: false
    }
  },
  {
    name: 'list_objects',
    description:
      'Lists the database’s views, materialized views, functions, procedures, triggers and events (whichever it has), with each routine’s argument types and each trigger’s table.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'read_object',
    description:
      'The SQL that makes a view, materialized view, function, procedure, trigger or event, as Susun would open it for the user to edit: a script that replaces it. Name it as list_objects gives it.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: OBJECT_KIND,
        name: { type: 'string', description: 'Its name.' },
        schema: {
          type: 'string',
          description:
            'Its schema (PostgreSQL only). Leave it out when only one schema has one of that name.'
        },
        args: {
          type: 'string',
          description:
            'A PostgreSQL function’s or procedure’s argument types, as list_objects gives them, when more than one has that name.'
        }
      },
      required: ['kind', 'name'],
      additionalProperties: false
    }
  },
  {
    name: 'list_saved_queries',
    description:
      'Lists the .sql files the user has saved or opened while connected to this database, newest first, by name and number. Read one with read_saved_query.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'read_saved_query',
    description: 'Reads a saved query’s SQL, by its number from list_saved_queries.',
    inputSchema: {
      type: 'object',
      properties: {
        number: { type: 'integer', description: 'The query’s number from list_saved_queries.' }
      },
      required: ['number'],
      additionalProperties: false
    }
  },
  {
    name: 'list_history',
    description:
      'The queries the user ran on this database (not yours), newest first: each one’s SQL, when it ran, how long it took, and how it ended (a row count or the error). It never returns their rows.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          description: 'How many, newest first. 20 by default, at most 100.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'preview_script',
    description:
      'Shows the user what a script that changes the schema (CREATE, ALTER, DROP) would do to the tables, as a diagram in a tab, and returns the same: each table, column, index and foreign key added, removed or changed. Only when AI access uses the account the user is connected as: with an account of its own it is refused, so put the script in a tab with open_query and tell the user they can press Preview there. A script that reaches outside the database (another connection, a file, a program, a linked server) is refused. Susun asks the user first, every time: if they agree, it runs the script as their own account in a transaction and rolls all of it back, so nothing is kept. Use it to show a migration you suggest before the user runs it; the script also goes in a query tab for them. Not on MySQL, whose changes to tables can’t be rolled back.',
    inputSchema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'The script, in the connected database’s dialect.' }
      },
      required: ['sql'],
      additionalProperties: false
    }
  }
]

// A tool call on its way to a window's page, and the page's answer.
export interface AgentCall {
  id: string
  tool: string
  args: Record<string, unknown>
}

export type AgentResult = { ok: true; value: unknown } | { ok: false; error: string }

// Where the MCP server is (src/main/agent), for the Settings window.
export interface AgentStatus {
  // The setting is on.
  enabled: boolean
  // It is accepting connections at `url`.
  listening: boolean
  url: string
  // What a client sends as `Authorization: Bearer …`. Null until the setting is first turned on.
  token: string | null
  // Why it isn't listening although enabled (the port is taken, say).
  error: string | null
}
