// ============================================================================
// lib/export/env.d.ts -- Vite client ambient types for the export renderer layer
//
// katex-css.ts uses `?raw` (katex.min.css) and `?inline` (woff2 font glob), and
// styles.ts uses `?raw` (export.css / syntax.css). The module declarations for
// those queries plus `import.meta.glob` live in vite/client. The project root
// tsconfig has no global "types" entry and src/types.d.ts must not be modified,
// so the reference is scoped to the export layer with this ambient file.
// Declarations only: zero runtime impact, not part of any import chain.
// ============================================================================

/// <reference types="vite/client" />
