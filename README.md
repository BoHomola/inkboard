# inkslate

An embeddable whiteboard that people **and agents** share: freehand drawing, text, boxes, sticky
notes, images and arrows, with a full revision history per board.

- **For people**: a React component (`@inkslate/react`) with pen, shapes, arrows that stick to
  shapes, images, multi-select, undo/redo, pan/zoom, PNG/SVG export and a history panel.
- **For agents**: one CLI (`inkslate`), an HTTP API and an MCP server. An agent can read the board
  as text, render it to a PNG to *look* at its work, change anything a person can, and walk the
  history.
- **History built in**: every board is one SQLite file holding the document, every revision
  (who, when, why, what) and its images. List, diff, view, render or restore any revision.
- **Live**: edits made in the browser and edits made by commands show up for each other at once.

```
packages/core     @inkslate/core    document model, ops, SVG renderer, text descriptions, sync client. No DOM, no deps.
packages/react    @inkslate/react   the whiteboard UI component
packages/server   inkslate          board files (SQLite), HTTP + live sync server, CLI, MCP server, PNG rendering
apps/web                            the standalone web app that `inkslate serve` serves
```

## Quick start

Needs Node ≥ 22.13 (uses the built-in `node:sqlite`).

```sh
npm install
npm run build
node packages/server/dist/cli.js serve        # web UI + API on http://127.0.0.1:4517
```

`npm link -w inkslate` puts the `inkslate` command on your PATH.

## For agents: the CLI

```sh
inkslate new plan
inkslate add rect "Collect ideas" --color blue --fill tint
inkslate add rect "Build" --right-of rect1 --gap 80
inkslate add arrow --from rect1 --to rect2 "then"
inkslate ls                    # the board as text
inkslate shot --ids            # → ./plan.png, every shape labelled with its id: open it and check
inkslate log                   # history, newest first
inkslate diff 1                # what changed since revision 1
inkslate restore 2             # bring revision 2 back (as a new revision)
```

`inkslate ls` prints what is on the board:

```
Board "plan" · rev 3 · 3 shapes · content spans x 0…400, y 0…80
ID      TYPE   AT (x,y)       SIZE    STYLE      TEXT / DETAILS
rect1   rect   0,0            160×80  blue tint  "Collect ideas"
rect2   rect   240,0          160×80  black      "Build"
arrow1  arrow  rect1 → rect2          black      "then"
```

and `inkslate log` what happened to it:

```
rev 7    human Bo      2026-11-26 21:40Z (2m ago)   moved rect2; edited text of rect1
rev 4-6  agent claude  2026-11-26 21:31Z (11m ago)  "first draft" — added rect "Collect ideas" (rect1), …
```

Every command is one revision. Bursts of edits by the same author are folded into one history
entry (`--all` shows each). `-m "why"` adds a message; `--author` (or `INKSLATE_AUTHOR`) says who.
Boards live in `~/.inkslate/boards` (`--dir` or `INKSLATE_DIR` to change); the CLI works on the
files directly, so it needs no running server, and a running server picks its changes up live.

`inkslate help` lists everything; `inkslate help ops` documents the JSON form of changes
(`inkslate batch` applies many in one revision); `inkslate help http` the HTTP API.

### MCP

`inkslate mcp` serves the same abilities as MCP tools on stdio: `board_list`, `board_create`,
`board_view` (text + PNG image), `board_edit`, `board_add_image`, `board_history`, `board_diff`,
`board_restore`, `board_undo`.

```json
{ "mcpServers": { "inkslate": { "command": "inkslate", "args": ["mcp"] } } }
```

### HTTP

`inkslate serve` exposes everything under `/api` (see `inkslate help http`), e.g.

```sh
curl -X POST localhost:4517/api/boards/plan/commit \
  -d '{"ops":[{"op":"create","shape":{"type":"note","text":"hi"}}],"author":"me","message":"say hi"}'
curl localhost:4517/api/boards/plan/describe
curl -o plan.png 'localhost:4517/api/boards/plan/render.png?ids=1'
```

The server has no authentication and listens on 127.0.0.1 by default: put it behind your app.

## For apps: embedding

```tsx
import { Inkslate } from '@inkslate/react';
import '@inkslate/react/style.css';

// A live board on an inkslate server (the component fills its container):
<div style={{ height: 600 }}>
  <Inkslate url="/inkslate" board="plan" author="Bo" />
</div>

// Or a local, in-memory board:
import { BoardStore } from '@inkslate/core';
const store = new BoardStore();
<Inkslate store={store} />
```

The server side is `inkslate serve` (proxy `/api` to it), or in a Node host:

```ts
import { createServer, BoardDir, renderPng } from 'inkslate';
const { handler } = createServer({ dir: './boards' });   // mount `handler` on your HTTP server
```

Everything else is in `@inkslate/core`, usable anywhere JavaScript runs:

```ts
import { applyOps, emptyDoc, renderSvg, describeDoc } from '@inkslate/core';
const { doc } = applyOps(emptyDoc(), [{ op: 'create', shape: { type: 'rect', text: 'Hi' } }]);
renderSvg(doc).svg;      // the same markup the browser and the PNG renderer draw
describeDoc(doc);        // the text an agent reads
```

## How it works

- **Document**: a flat map of shapes (`rect`, `ellipse`, `diamond`, `note`, `text`, `arrow`, `draw`,
  `image`), plain JSON. **Ops**: `create`, `update`, `delete`. `applyOps` validates, fills defaults,
  and returns the new document plus the inverse ops.
- **One renderer**: `shapeSvg` in core produces the SVG for a shape. The browser canvas, SVG/PNG
  export and the server's headless PNG (resvg, bundled Shantell Sans font) all use it, and text is measured
  from the font's own metrics, so an agent's screenshot shows what a person sees.
- **Board file** (`<name>.inkslate`, SQLite): `head` (current document), `revisions` (author, kind
  human/agent, time, message, generated summary, ops, inverse ops), `snapshots` (every 25
  revisions, to rebuild any revision quickly), `assets` (images). Restore, undo and redo append
  revisions; history is never rewritten.
- **Sync**: clients apply changes optimistically, post them to the server, and receive every
  revision over server-sent events; the store rebases unconfirmed local changes on the server's
  order, so everyone converges. The server also watches the file, so changes made by the CLI in
  another process stream out the same way.

## Development

```sh
npm test             # unit + server tests (vitest)
npm run typecheck
npm run fonts        # regenerate font metrics/assets from @fontsource/inter
```

## Limits (for now)

No rotation, no grouping/frames, straight or single-bend arrows only, no live cursors, no
authentication in the server. Emoji and WebP images render in the browser but not in server-side
PNGs (images show a labelled placeholder there). Changes made while offline are kept only until the
page is reloaded.

MIT. The bundled Shantell Sans font is under the SIL Open Font License.
