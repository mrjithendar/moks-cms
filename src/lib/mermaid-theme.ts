/**
 * Mermaid diagrams in the site's own colours and type, instead of the library's default lavender boxes and Trebuchet
 * MS. Mermaid's colour maths only reads hex (not the oklch tokens in app/theme-tokens.css), so these are the tokens
 * converted to sRGB hex: brand-50/100/600/700/800/900 and the neutral slate scale. Change them together with the
 * tokens.
 */
export const MERMAID_PALETTE = {
  light: {
    background: "#f9fafb", // slate-50: the code block's own background
    node: "#eff6ff", // brand-50
    nodeBorder: "#2164c8", // brand-600
    text: "#13161b", // ink
    line: "#6d737a", // slate-500
    cluster: "#f2f4f6", // slate-100
    clusterBorder: "#d1d4d8", // slate-300
    note: "#ddebfe", // brand-100
    noteBorder: "#1b54aa", // brand-700
    edgeLabel: "#f9fafb",
  },
  dark: {
    background: "#15171b", // surface-dark-raised
    node: "#112f5d", // brand-900
    nodeBorder: "#639ff4", // brand-400
    text: "#f2f4f6", // slate-100
    line: "#d1d4d8", // slate-300
    cluster: "#25292f", // slate-800
    clusterBorder: "#3c4148", // slate-700
    note: "#174284", // brand-800
    noteBorder: "#8fbefa", // brand-300
    edgeLabel: "#15171b",
  },
} as const;

/** The site font as the page resolved it (next/font gives Inter a generated family name), with safe fallbacks. */
export const FALLBACK_FONT = 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

export function mermaidConfig(dark: boolean, fontFamily: string = FALLBACK_FONT) {
  const p = dark ? MERMAID_PALETTE.dark : MERMAID_PALETTE.light;
  return {
    startOnLoad: false,
    securityLevel: "strict" as const,
    // "base" is the only Mermaid theme whose colours can be fully overridden with themeVariables.
    theme: "base" as const,
    fontFamily,
    themeVariables: {
      darkMode: dark,
      fontFamily,
      fontSize: "14px",
      background: p.background,
      primaryColor: p.node,
      primaryBorderColor: p.nodeBorder,
      primaryTextColor: p.text,
      secondaryColor: p.cluster,
      secondaryBorderColor: p.clusterBorder,
      secondaryTextColor: p.text,
      tertiaryColor: p.cluster,
      tertiaryBorderColor: p.clusterBorder,
      tertiaryTextColor: p.text,
      lineColor: p.line,
      textColor: p.text,
      mainBkg: p.node,
      nodeBorder: p.nodeBorder,
      clusterBkg: p.cluster,
      clusterBorder: p.clusterBorder,
      titleColor: p.text,
      edgeLabelBackground: p.edgeLabel,
      noteBkgColor: p.note,
      noteBorderColor: p.noteBorder,
      noteTextColor: p.text,
      actorBkg: p.node,
      actorBorder: p.nodeBorder,
      actorTextColor: p.text,
      signalColor: p.line,
      signalTextColor: p.text,
    },
  };
}
