# @inkslate/react

The Inkslate whiteboard as a React component (React 18 or 19). It draws shapes with the same
renderer the server uses for agent screenshots, so what a person sees is what an agent sees.

```tsx
import { Inkslate } from '@inkslate/react';
import '@inkslate/react/style.css';

// Live board on an inkslate server (people and agents edit together, with history):
<div style={{ height: 600 }}>
  <Inkslate url="https://boards.example.com" board="roadmap" author="Bo" theme="light" />
</div>
```

The component fills its container: give the container a size.

| Prop | |
|---|---|
| `url`, `board`, `author` | connect to a server; the component opens and closes the connection |
| `connection` | a `BoardConnection` you made with `connectBoard()` (you own it) |
| `store` | a local, in-memory `BoardStore` (no server) |
| `theme` | `'light'` (default) or `'dark'` |
| `readOnly` | pan, zoom and export only |
| `showHistory` | history button and panel; default on when connected |
| `autoFocus` | take the keyboard on mount (full-page use) |
| `onError` | rejected changes, failed uploads |
| `className`, `style` | for the root element |

The `ref` gives `{ store, zoomToFit(), exportPng(only?), exportSvg(only?), getSelection(), setSelection(ids) }`.

Embedding notes:

- All CSS is scoped under `.ikb-root`; restyle with the `--ikb-*` variables (`--ikb-panel`, `--ikb-accent`, `--ikb-text`, …).
- Keyboard shortcuts only act while focus is inside the board. It takes focus on click, or on pointer
  entry when nothing else on the page has focus.
- Below 640px of container width the tools move to a bottom bar and panels become sheets.
- Shortcuts: V select, H pan, P pen, E eraser, R/O/D boxes, A arrow, L line, T text, N note, I image,
  Enter or double-click edits text, Ctrl+Z/Shift+Z, Ctrl+C/X/V/D/A, arrows nudge, `[` `]` order,
  Ctrl+wheel or pinch zooms, space+drag pans, Ctrl+0 fits.

Tests: `node apps/web/e2e/smoke.mjs` (local board) and `node apps/web/e2e/connected.mjs` (needs a server),
both against the web app (`npm run dev -w @inkslate/web`).
