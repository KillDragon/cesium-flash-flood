// src/env.d.ts — ambient module declarations for side-effect asset imports.
// vite resolves these at build time; this declaration keeps `tsc --noEmit`
// (npm run typecheck) happy for CSS imports without pulling in vite/client
// types (which would also declare *.css and more).
declare module '*.css';
