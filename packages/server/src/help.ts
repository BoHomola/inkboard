export const HELP = `inkboard — a whiteboard you (an agent or a person) can draw on, look at and rewind.

A board is one file with its full history. People edit it in the browser (inkboard serve),
agents with these commands; both see each other's changes live.

USAGE  inkboard [-b <board>] <command> [args] [--flags]

  -b, --board <name|file>   board to use (or env INKBOARD_BOARD; optional when only one exists)
  -m, --message <text>      say why: shown in the history
      --author <name>       who you are in the history (or env INKBOARD_AUTHOR; default "agent")
      --json                machine-readable output
      --dir <path>          where boards live (or env INKBOARD_DIR; default ~/.inkboard/boards)

BOARDS
  boards                    list boards
  new <name> [--title T]    create a board
  rm-board <name> --yes     delete a board and its history

LOOK
  ls                        the board as text: every shape with id, position, size, style, text
  get <id>                  one shape as JSON
  shot [file.png]           render the board to a PNG you can look at (default ./<board>.png)
      --ids                 label each shape with its id      --grid   draw a coordinate grid
      --rev N               render an old revision            --scale 2, --dark, --only id,id
  export <file>             .png, .svg or .json (the raw document)

DRAW  (every command is one revision; ids are printed so you can refer to them)
  add rect|ellipse|diamond [text]  --x --y --w --h --color --fill --size --dash --font --align
  add note [text]                  --x --y --w --color            a sticky note
  add text <text>                  --x --y --font --color --wrap <width>
  add arrow --from <id|x,y> --to <id|x,y> [text]  --bend N --start-head --end-head --dash
  add line  --from <x,y> --to <x,y>               an arrow without heads
  add draw  --points "x,y x,y x,y …"              a freehand stroke
  add image <file|url>             --x --y --w --alt "what it shows"
      placement: omit --x/--y to get a free spot, or use
      --right-of <id> | --left-of <id> | --below <id> | --above <id>  [--gap 40]
      --id <name> to choose the id yourself
  set <id…> --prop value …         change properties (same flags as add; --type to switch box kind)
  move <id…> --dx N --dy N         move by a distance   (or --x N --y N: move to a position)
  front <id…> | back <id…>         stacking order
  rm <id…>                         delete shapes        clear: delete everything
  batch [file.json|-]              apply a JSON list of ops in one revision (see: inkboard help ops)

HISTORY  (nothing is ever lost; restore and undo add new revisions)
  log [--limit N] [--all]   history, newest first; bursts of edits by one author are grouped
  show <rev>                what one revision changed
  diff <revA> [revB]        what changed between two revisions (revB defaults to now)
  restore <rev>             bring the board back to how it was at <rev>
  undo | redo               step back / forward one change

SERVE
  serve [--port 4517] [--host 127.0.0.1]   web UI + HTTP API + live sync for these boards
  mcp                                      MCP server on stdio (tools: board_view, board_edit, …)

VALUES
  color  black gray red orange yellow green teal blue violet pink, or #rrggbb
  fill   none tint solid        size  s m l xl (line width)      font  s m l xl
  dash   solid dashed dotted    align left center right          heads none arrow dot
  Coordinates: x grows right, y grows down; --x/--y are a shape's top-left corner. Text: "\\n" starts a new line.

TYPICAL LOOP
  inkboard new plan
  inkboard add rect "Collect ideas" --color blue --fill tint
  inkboard add rect "Build" --right-of rect1 --gap 80
  inkboard add arrow --from rect1 --to rect2 "then"
  inkboard shot --ids          # then open the PNG and check your work
  inkboard log

More: inkboard help ops | inkboard help http
`;

export const HELP_OPS = `OPS — the JSON form of every change (for "inkboard batch", the HTTP API and MCP board_edit)

  {"op": "create", "shape": {"type": "rect", "x": 0, "y": 0, "text": "Hi", "color": "blue"}}
  {"op": "update", "id": "rect1", "props": {"x": 200, "fill": "tint"}}
  {"op": "delete", "id": "rect1"}

A batch is a JSON list of ops (or {"ops": [...], "message": "why"}); it becomes one revision and
applies entirely or not at all. Give shapes your own "id" to refer to them later in the same batch:

  [{"op":"create","shape":{"type":"rect","id":"a","x":0,"y":0,"text":"A"}},
   {"op":"create","shape":{"type":"rect","id":"b","x":300,"y":0,"text":"B"}},
   {"op":"create","shape":{"type":"arrow","from":"a","to":"b","text":"calls"}}]

SHAPES AND THEIR PROPERTIES
  rect, ellipse, diamond   x y w h color fill size dash text fontSize align
  note                     x y w h color text fontSize align        (grows to fit its text)
  text                     x y text color fontSize align wrap       (w/h follow the text)
  arrow                    from to bend color size dash startHead endHead text fontSize
                           from/to: "shapeId" (stays attached) or {"x":..,"y":..}
  draw                     x y points color size                    points: [x0,y0,x1,y1,…] relative to x,y
  image                    x y w h src alt                          src: "asset:<id>" (from add image), data: or http(s) URL
  every shape: id, z (stacking order)
`;

export const HELP_HTTP = `HTTP API (inkboard serve) — JSON unless noted; :b is the board name

  GET    /api/boards                         list            POST /api/boards {id?, title?}   create
  GET    /api/boards/:b                      {id, title, rev, doc}       DELETE /api/boards/:b
  GET    /api/boards/:b/describe[?rev=N]     the board as text (text/plain)
  GET    /api/boards/:b/render.png           PNG; query: rev, ids, grid, scale, dark, only=a,b, x,y,w,h
  GET    /api/boards/:b/render.svg           SVG, same query
  POST   /api/boards/:b/commit               {ops, message?, author?, kind?: "agent"|"human"} → {rev, applied, summary}
  GET    /api/boards/:b/history[?limit&all&format=text]
  GET    /api/boards/:b/revisions/:rev       one revision with its ops
  GET    /api/boards/:b/doc?rev=N            the document at a revision
  GET    /api/boards/:b/diff?from=A&to=B     {summary, text, ops}
  POST   /api/boards/:b/restore {rev}        POST …/undo        POST …/redo
  POST   /api/boards/:b/assets               body = image bytes → {src, w, h}     GET …/assets/:id
  GET    /api/boards/:b/events               server-sent events: "hello" {rev, doc}, then "commit" {rev, ops, author, …}
`;
