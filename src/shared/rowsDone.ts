import { firstWords } from './previewScript'
import type { DbType, QueryResult } from './types'

// What a statement did to the rows it is about. 'changed' is for one that may have done any of it.
export type RowsDone = 'added' | 'updated' | 'deleted' | 'changed'

const DONE: Partial<Record<string, RowsDone>> = {
  INSERT: 'added',
  UPDATE: 'updated',
  DELETE: 'deleted',
  REPLACE: 'changed',
  MERGE: 'changed'
}

// An INSERT that updates or replaces the rows already there.
const UPSERT = /\bon\s+conflict\b[\s\S]*\bdo\s+update\b|\bon\s+duplicate\s+key\b/i

// Strings, quoted names and comments, in which a word or a bracket means nothing.
const QUOTED =
  /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\$(\w*)\$[\s\S]*?\$\1\$|--[^\n]*|\/\*[\s\S]*?\*\//g
const BRACKETED = /\[(?:[^\]]|\]\])*\]/g

// The word that says what a WITH statement does, after its subqueries (`delete as (...)` names one).
function afterWith(sql: string): string | undefined {
  // A backslash may or may not escape a quote, by the database and its settings.
  if (sql.includes('\\')) return undefined
  let text = sql.replace(QUOTED, ' x ')
  for (let before = ''; before !== text;) {
    before = text
    text = text.replace(/\([^()]*\)/g, ' ')
  }
  const main = /\b(select|values|table|insert|update|delete|replace|merge)\b(?!\s+as\b)/i
  return main.exec(text)?.[1].toUpperCase()
}

// A SQL Server batch may hold several statements with nothing between them, and its count takes in
// what triggers changed. Only the rows a lone INSERT, UPDATE or DELETE gives back (OUTPUT) are sure
// to be the ones it is about.
const TSQL_ROWS =
  /\b(?:select|insert|update|delete|merge|exec|execute|fetch|dbcc|readtext|receive|restore|backup)\b/gi

function loneTsql(sql: string): boolean {
  const text = sql.replace(QUOTED, ' ').replace(BRACKETED, ' ')
  return /\boutput\b/i.test(text) && text.match(TSQL_ROWS)?.length === 1
}

// What the statement did to the rows in its result, or undefined when that isn't known or it did
// nothing to them (a query). It reads text, and only words a line about the result: a statement it
// isn't sure of must come out undefined or 'changed'.
export function rowsDone(
  sql: string,
  type: DbType,
  { columns }: Pick<QueryResult, 'columns'>
): RowsDone | undefined {
  const words = firstWords(sql, 3, type)
  if (type === 'mssql') {
    return columns.length > 0 && DONE[words[0]] && loneTsql(sql) ? DONE[words[0]] : undefined
  }
  const word = words[0] === 'WITH' ? afterWith(sql) : words[0]
  if (word === 'INSERT' && (words[2] === 'REPLACE' || UPSERT.test(sql))) return 'changed'
  return word ? DONE[word] : undefined
}

function count(n: number): string {
  return `${n.toLocaleString()} row${n === 1 ? '' : 's'}`
}

// A statement's outcome in a few words: "500 rows", "1 row deleted", "3 rows changed", "Stopped
// after 10,000 rows", "First 10,000 of 52,300 rows".
export function outcome(result: QueryResult, done?: RowsDone): string {
  if (result.columns.length === 0) return `${count(result.rowCount ?? 0)} ${done ?? 'changed'}`
  const suffix = done ? ` ${done}` : ''
  if (!result.truncated) return count(result.rows.length) + suffix
  const kept = result.rows.length.toLocaleString()
  if (result.stopped) return `Stopped after ${kept} rows`
  if (result.rowCount !== null) return `First ${kept} of ${count(result.rowCount)}${suffix}`
  // Not "First 10,000 rows deleted", as if the rest weren't.
  return done ? `First ${kept} of the rows ${done}` : `First ${kept} rows`
}
