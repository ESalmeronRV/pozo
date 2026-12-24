import { createDaily, createGame, RANKED_MAX_FRAMES, stepRanked } from '../src/game.js';

export const SAVE_VERSION = 1;
export const MAX_REPLAY_FRAMES = RANKED_MAX_FRAMES;

export function isUtcDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export const utcDay = (date = new Date()) => date.toISOString().slice(0, 10);

// Origins are compared byte-for-byte; wildcards, paths and non-origin URLs never match.
export function allowedOrigin(origin, configured = '') {
  if (typeof origin !== 'string' || origin === 'null') return null;
  let parsed;
  try { parsed = new URL(origin); } catch { return null; }
  if (parsed.origin !== origin || !['http:', 'https:'].includes(parsed.protocol)) return null;
  const entries = Array.isArray(configured) ? configured : String(configured).split(',');
  return entries.map(value => value.trim()).includes(origin) ? origin : null;
}

export function parseReplay(replay) {
  if (typeof replay !== 'string' || replay.length < 1 || replay.length > MAX_REPLAY_FRAMES || /[^0-7]/.test(replay)) {
    throw new Error('invalid_replay');
  }
  return replay;
}

// Reconstructs the game from server-minted parameters, never from a client save or claimed score.
export function simulateReplay(mode, config, replay) {
  parseReplay(replay);
  if (!config || !Number.isSafeInteger(config.seed)) throw new Error('invalid_run');
  let game;
  if (mode === 'daily') {
    game = createDaily(config.seed);
  } else if (mode === 'campaign' && config.levels && Number.isSafeInteger(config.round)) {
    game = createGame(config.seed, config.levels, config.relics, {
      round: config.round,
      seal: config.seal,
      open: config.open,
      gifts: config.gifts,
      lift: config.lift,
    });
  } else {
    throw new Error('invalid_run');
  }

  for (let frame = 0; frame < replay.length; frame++) {
    const mask = Number(replay[frame]);
    stepRanked(game, { left: Boolean(mask & 1), right: Boolean(mask & 2), jet: Boolean(mask & 4) });
    if (game.over && frame !== replay.length - 1) throw new Error('replay_after_game_over');
  }
  if (!game.over) throw new Error('replay_incomplete');
  return {
    depth: game.depth,
    won: game.won,
    minerals: [...game.minerals],
    relics: [...game.relics],
    bossSlain: Boolean(game.bossDown),
    frames: replay.length,
  };
}
