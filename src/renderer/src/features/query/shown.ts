import type { QueryResult } from '@shared/types'
import type { QueryRun, StatementRun } from '@renderer/store/tabs'

// Which of a run's results the results pane shows.

export type View = NonNullable<QueryRun['view']>

function returnsRows(s: StatementRun): boolean {
  return 'result' in s && s.result.columns.length > 0
}

export function statementsWithRows(run: QueryRun): number[] {
  return run.statements.flatMap((s, i) => (returnsRows(s) ? [i] : []))
}

// What a script's results show. Until one is chosen: the last statement's rows once the script
// has finished (a script often ends with the query it was written for), or else the list.
export function currentView(run: QueryRun): View {
  if (run.view !== undefined) return run.view
  const withRows = statementsWithRows(run)
  return run.state === 'done' && withRows.length > 0 ? withRows[withRows.length - 1] : 'statements'
}

// The rows the results pane is showing, if it is showing any: what Export writes.
export function shownResult(run?: QueryRun): QueryResult | undefined {
  if (!run || run.connectError) return undefined
  const view = run.total === 1 ? 0 : currentView(run)
  const shown = typeof view === 'number' ? run.statements[view] : undefined
  return shown && 'result' in shown && shown.result.columns.length > 0 ? shown.result : undefined
}
