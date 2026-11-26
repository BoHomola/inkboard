#!/usr/bin/env node
// node:sqlite still prints an ExperimentalWarning on load; keep the CLI's output clean for agents.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const text = typeof warning === 'string' ? warning : warning.message;
  if (text.includes('SQLite is an experimental feature')) return;
  (emit as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

const { main } = await import('./cli-main.js');
await main(process.argv.slice(2));
export {};
