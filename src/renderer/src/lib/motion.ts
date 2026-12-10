// The app's few animations, as class names. Motion is rare here on purpose (see CLAUDE.md): these
// are for things that appear now and then with nothing to lead up to them. All use `ease-out`
// (main.css) for 160 ms, on opacity and scale only.

// Something that arrives on its own (a pill, a card): it fades in, growing slightly. With reduced
// motion it only fades.
export const APPEAR =
  'transition-[opacity,scale] duration-[160ms] ease-out starting:scale-[0.97] starting:opacity-0 motion-reduce:starting:scale-100'

// Something that arrives among things being read: it fades in where it is, moving nothing.
export const FADE_IN = 'transition-opacity duration-[160ms] ease-out starting:opacity-0'
