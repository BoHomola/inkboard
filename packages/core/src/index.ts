export * from './types.js';
export * from './style.js';
export { measureText, layoutText, type TextLayout } from './text.js';
export * from './geometry.js';
export { applyOps, diffDocs, moveOps, normalizeShape, defaultNextId, isValidId, deepEqual, InkboardError, SHAPE_PROPS, type ApplyOptions, type ApplyResult } from './ops.js';
export { renderSvg, shapeSvg, strokePath, inkPath, inkWidth, esc, type RenderOptions, type RenderResult, type ShapeRenderContext } from './render.js';
export { describeDoc, summarizeOps, formatDiff, formatHistory, groupRevisions, relativeTime, shapeName, type DescribeOptions, type RevisionGroup } from './describe.js';
export { BoardStore, randomId, type LocalCommit, type StoreStatus } from './store.js';
export { connectBoard, type BoardConnection, type ConnectOptions, type UploadedAsset } from './remote.js';
