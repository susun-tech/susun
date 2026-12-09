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

export const AGENT_TOOLS: AgentTool[] = [
  {
    name: 'get_state',
    description:
      'What Susun’s front window is connected to (the connection’s name, the database type and the account) and the tabs open in it. Call this first. If no database is connected, ask the user to connect in Susun.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'list_tables',
    description: 'Lists the tables and views of the connected database.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'describe_table',
    description:
      'A table’s columns (name, type, nullable, default, primary key) and the foreign keys from it and to it.',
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
      'Runs SQL that reads (SELECT, WITH, VALUES, TABLE, SHOW, EXPLAIN, DESCRIBE) and returns the rows. It runs in a read-only session, so a statement that changes anything is refused: use open_query for those. The user sees the SQL and its results in a tab named “AI query”. At most 200 rows come back, so aggregate or add a LIMIT. Several statements separated by semicolons run one after another.',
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
      'Puts SQL in a new query tab without running it, for the user to read and run themselves. Use it for anything that changes data or the schema (INSERT, UPDATE, DELETE, CREATE, ALTER, DROP), and tell the user it is waiting for them.',
    inputSchema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'The SQL to put in the tab.' }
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
