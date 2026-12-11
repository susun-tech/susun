import { createParts } from '@ui-sdk/react/primitive'
import { canvas } from './primitive'

// The canvas's parts as React components (its root is rendered by Canvas itself, which needs the
// instance). The overview is an SVG, and what's in view a rectangle on it.
export const { World, Table, Zoom, Overview, OverviewView } = createParts(canvas, {
  world: 'div',
  table: 'div',
  zoom: 'span',
  overview: 'svg',
  'overview-view': 'rect'
})
