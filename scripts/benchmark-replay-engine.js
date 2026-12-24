// Carga una variante solo en memoria: nunca cambia src/game.js ni el Worker.
import { readFile } from 'node:fs/promises';
import { RANKED_BLOCK_FRAMES } from '../src/game.js';

export async function loadBenchmarkEngine(frames) {
  if (![100, 125, 150, 200].includes(frames)) throw new Error('invalid_benchmark_block_size');
  const gameUrl = new URL('../src/game.js', import.meta.url);
  const loreUrl = new URL('../src/lore.js', import.meta.url);
  const source = await readFile(gameUrl, 'utf8');
  const originalImport = "import { RELICS } from './lore.js';";
  const originalLimit = `export const RANKED_BLOCK_FRAMES = ${RANKED_BLOCK_FRAMES};`;
  if (source.split(originalImport).length !== 2 || source.split(originalLimit).length !== 2) {
    throw new Error('benchmark_source_changed');
  }
  const candidate = source
    .replace(originalImport, `import { RELICS } from ${JSON.stringify(loreUrl.href)};`)
    .replace(originalLimit, `export const RANKED_BLOCK_FRAMES = ${frames};`);
  return import(`data:text/javascript;base64,${Buffer.from(candidate).toString('base64')}`);
}
