/**
 * Older Android WebViews (before Chrome 108) do not know svh / dvh / lvh, so a height like 100svh was dropped and the
 * app shell collapsed. Before every such declaration this adds the same one in plain vh, which old browsers use and
 * new ones override.
 */
const UNIT = /(\d)(svh|dvh|lvh)\b/g;
export default function viewportFallback() {
  return {
    postcssPlugin: 'viewport-fallback',
    Declaration(decl) {
      if (!/\d(svh|dvh|lvh)\b/.test(decl.value)) return;
      const value = decl.value.replace(UNIT, '$1vh');
      const prev = decl.prev();
      if (prev && prev.type === 'decl' && prev.prop === decl.prop && prev.value === value) return;
      decl.cloneBefore({ value });
    },
  };
}
viewportFallback.postcss = true;
