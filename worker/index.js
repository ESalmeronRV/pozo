import { dailySeed } from '../src/save.js';
import { buy, forgeSeal, newRound, recordRun, parseSave } from '../src/save.js';
import {
  allowedOrigin, isUtcDay, MAX_REPLAY_FRAMES, SAVE_VERSION, simulateReplay, utcDay,
} from './core.js';

const MAX_BODY_BYTES = 256 * 1024;
const ALIAS = /^[\p{L}\p{N}_-]{2,24}$/u;
const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const DEFAULT_ACCOUNT_CREATE_DAILY_LIMIT = 5;

class HttpError extends Error {
  constructor(status, code, details) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = allowedOrigin(origin, env.ALLOWED_ORIGINS ?? '');
  if (!allowed) return null;
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function withCors(response, headers) {
  if (!headers) return response;
  const copy = new Headers(response.headers);
  for (const [name, value] of Object.entries(headers)) copy.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: copy });
}

async function readJson(request) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, 'body_too_large');
  const reader = request.body?.getReader();
  let text = '';
  let size = 0;
  const decoder = new TextDecoder();
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY_BYTES) {
          try { await reader.cancel(); } catch {}
          throw new HttpError(413, 'body_too_large');
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      reader.releaseLock();
    }
  }
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not_object');
    return value;
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
}

function dbFrom(env) {
  if (!env.DB) throw new HttpError(503, 'database_unavailable');
  return env.DB;
}

async function digest(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function canonicalClientIp(value) {
  const ip = value?.trim();
  if (!ip || ip.includes(',')) return null;
  if (ip.includes(':')) {
    if (!/^[\da-f:.]+$/i.test(ip)) return null;
    try {
      return new URL(`http://[${ip}]/`).hostname.slice(1, -1).toLowerCase();
    } catch {
      return null;
    }
  }
  const octets = ip.split('.');
  if (octets.length !== 4 || octets.some(octet => !/^\d{1,3}$/.test(octet) || Number(octet) > 255)) return null;
  return octets.map(Number).join('.');
}

async function ipPseudonym(secret, day, ip) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`account-create:${day}:${ip}`),
  );
  return [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function uuid() {
  return crypto.randomUUID();
}

async function authenticatedAccount(request, env) {
  const authorization = request.headers.get('Authorization') || '';
  const match = /^Bearer ([^\s]+)$/i.exec(authorization);
  if (!match) throw new HttpError(401, 'unauthorized');
  const tokenHash = await digest(match[1]);
  const account = await dbFrom(env).prepare(
    'SELECT id, public_id, alias, revision, save_version, legacy_save_json, server_state_json, state_revision, token_hash FROM accounts WHERE token_hash = ?',
  ).bind(tokenHash).first();
  if (!account) throw new HttpError(401, 'unauthorized');
  return account;
}

async function consumeAccountCreation(request, env) {
  const cloudflareIp = request.headers.get('CF-Connecting-IP');
  const clientIp = canonicalClientIp(
    cloudflareIp === null && env.LOCAL_DEV === 'true' ? '127.0.0.1' : cloudflareIp,
  );
  if (!clientIp) throw new HttpError(400, 'client_ip_unavailable');

  const limit = Number(env.ACCOUNT_CREATE_DAILY_LIMIT ?? DEFAULT_ACCOUNT_CREATE_DAILY_LIMIT);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new HttpError(503, 'rate_limit_unavailable');
  const secret = env.IP_HASH_SECRET;
  if (typeof secret !== 'string' || new TextEncoder().encode(secret).byteLength < 32) {
    throw new HttpError(503, 'ip_hash_secret_unavailable');
  }
  const database = dbFrom(env);
  const day = utcDay();
  // Scope the keyed pseudonym to this UTC day; never store the source IP in D1.
  const ipHash = await ipPseudonym(secret, day, clientIp);
  let result;
  try {
    result = await database.prepare(
      'INSERT INTO account_creation_limits (day_utc, ip_hash, attempts, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT (day_utc, ip_hash) DO UPDATE SET attempts = attempts + 1, updated_at = excluded.updated_at WHERE account_creation_limits.attempts < ? RETURNING attempts',
    ).bind(day, ipHash, new Date().toISOString(), limit).first();
  } catch {
    throw new HttpError(503, 'rate_limit_unavailable');
  }
  if (!result) throw new HttpError(429, 'account_creation_rate_limited', { limit, day });
  return database;
}

async function createAccount(request, env) {
  const body = await readJson(request);
  const alias = body.alias === undefined ? null : String(body.alias).trim();
  if (alias !== null && !ALIAS.test(alias)) throw new HttpError(400, 'invalid_alias');
  const database = await consumeAccountCreation(request, env);
  const key = uuid();
  const id = uuid();
  const publicId = uuid();
  const accountAlias = alias === null ? `Minero-${publicId.slice(0, 8)}` : alias;
  try {
    await database.prepare(
      'INSERT INTO accounts (id, public_id, alias, token_hash, save_version, server_state_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, publicId, accountAlias, await digest(key), SAVE_VERSION, JSON.stringify(parseSave(null)), new Date().toISOString()).run();
  } catch {
    throw new HttpError(409, 'account_conflict');
  }
  // The bearer key is intentionally returned only here; the database receives only its digest.
  return json({ account: { id: publicId, alias: accountAlias, revision: 0 }, apiKey: key }, 201);
}

async function updateAlias(request, env, account) {
  const body = await readJson(request);
  const alias = typeof body.alias === 'string' ? body.alias.trim() : '';
  if (!ALIAS.test(alias)) throw new HttpError(400, 'invalid_alias');
  try {
    await dbFrom(env).prepare('UPDATE accounts SET alias = ? WHERE id = ?').bind(alias, account.id).run();
  } catch {
    throw new HttpError(409, 'alias_taken');
  }
  return json({ account: { id: account.public_id, alias, revision: account.revision } });
}

async function rotateKey(env, account) {
  const key = uuid();
  const result = await dbFrom(env).prepare(
    'UPDATE accounts SET token_hash = ? WHERE id = ? AND token_hash = ?',
  ).bind(await digest(key), account.id, account.token_hash).run();
  if (!result.meta?.changes) throw new HttpError(409, 'credential_rotated');
  return json({ apiKey: key });
}

async function rotateRecoverable(request, env, account) {
  const { apiKey } = await readJson(request);
  if (typeof apiKey !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(apiKey)) {
    throw new HttpError(400, 'invalid_api_key');
  }
  const nextHash = await digest(apiKey);
  if (nextHash === account.token_hash) return json({ apiKey });
  const result = await dbFrom(env).prepare(
    'UPDATE accounts SET token_hash = ? WHERE id = ? AND token_hash = ?',
  ).bind(nextHash, account.id, account.token_hash).run();
  if (!result.meta?.changes) throw new HttpError(409, 'credential_rotated');
  return json({ apiKey });
}

async function readOrWriteSave(request, env, account, method) {
  if (method === 'GET') {
    return json({
      version: account.save_version,
      revision: account.revision,
      value: account.legacy_save_json === null ? null : JSON.parse(account.legacy_save_json),
      classification: 'legacy-unclassified',
    });
  }
  const body = await readJson(request);
  if (body.version !== SAVE_VERSION) throw new HttpError(400, 'unsupported_save_version', { supported: SAVE_VERSION });
  if (!Number.isSafeInteger(body.revision) || body.revision < 0) throw new HttpError(400, 'invalid_revision');
  if (!Object.hasOwn(body, 'value')) throw new HttpError(400, 'missing_save_value');
  if (body.revision !== account.revision) {
    throw new HttpError(409, 'revision_conflict', { revision: account.revision });
  }
  const serialized = body.value === null ? null : JSON.stringify(body.value);
  if (serialized && new TextEncoder().encode(serialized).byteLength > 32_000) throw new HttpError(413, 'save_too_large');
  const result = await dbFrom(env).prepare(
    'UPDATE accounts SET legacy_save_json = ?, save_version = ?, revision = revision + 1 WHERE id = ? AND revision = ?',
  ).bind(serialized, SAVE_VERSION, account.id, account.revision).run();
  if (!result.meta?.changes) {
    const latest = await dbFrom(env).prepare('SELECT revision FROM accounts WHERE id = ?').bind(account.id).first();
    throw new HttpError(409, 'revision_conflict', { revision: latest?.revision ?? account.revision });
  }
  return json({
    version: SAVE_VERSION,
    revision: account.revision + 1,
    value: body.value,
    classification: 'legacy-unclassified',
  });
}

function currentCampaignState(account) {
  return parseSave(account.server_state_json);
}

async function getCampaignState(account) {
  return json({
    revision: Number(account.state_revision) || 0,
    state: currentCampaignState(account),
    classification: 'server-authoritative',
  });
}

async function mutateCampaignState(request, env, account) {
  const body = await readJson(request);
  if (!Number.isSafeInteger(body.revision) || body.revision < 0) throw new HttpError(400, 'invalid_state_revision');
  const currentRevision = Number(account.state_revision) || 0;
  if (body.revision !== currentRevision) {
    throw new HttpError(409, 'state_revision_conflict', { revision: currentRevision });
  }

  const state = currentCampaignState(account);
  let accepted = false;
  switch (body.action) {
    case 'buy':
      if (typeof body.id !== 'string' || !Object.hasOwn(state.levels, body.id)) {
        throw new HttpError(400, 'invalid_action');
      }
      accepted = buy(state, body.id);
      break;
    case 'forge':
      accepted = forgeSeal(state);
      break;
    case 'newRound':
      accepted = Number.isSafeInteger(body.round)
        && newRound(state, body.round, body.gift, body.heir);
      break;
    case 'lift':
      if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'invalid_action');
      accepted = state.gifts.includes('lift');
      if (accepted) state.lift = body.enabled;
      break;
    default:
      throw new HttpError(400, 'invalid_action');
  }
  if (!accepted) throw new HttpError(409, 'action_rejected');

  const result = await dbFrom(env).prepare(
    'UPDATE accounts SET server_state_json = ?, state_revision = state_revision + 1 WHERE id = ? AND state_revision = ?',
  ).bind(JSON.stringify(state), account.id, currentRevision).run();
  if (!result.meta?.changes) {
    const latest = await dbFrom(env).prepare('SELECT state_revision FROM accounts WHERE id = ?').bind(account.id).first();
    throw new HttpError(409, 'state_revision_conflict', { revision: Number(latest?.state_revision) || currentRevision });
  }
  return json({
    revision: currentRevision + 1,
    state,
    classification: 'server-authoritative',
  });
}

function campaignConfig(seed, state) {
  return {
    seed,
    levels: state.levels,
    relics: state.relics,
    round: state.round,
    seal: state.seal,
    open: state.open,
    gifts: state.gifts,
    lift: state.lift,
  };
}

async function startRun(request, env, account) {
  requireRankedEnabled(env);
  const body = await readJson(request);
  const mode = body.mode;
  if (!['daily', 'campaign'].includes(mode)) throw new HttpError(400, 'invalid_mode');
  const day = utcDay();
  const state = parseSave(account.server_state_json);
  const seed = mode === 'daily' ? dailySeed(day) : crypto.getRandomValues(new Uint32Array(1))[0];
  const config = mode === 'daily' ? { seed } : campaignConfig(seed, state);
  const id = uuid();
  let inserted;
  try {
    inserted = await dbFrom(env).prepare(
      'INSERT INTO runs (id, user_id, mode, day_utc, seed, config_json, state_revision, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, day_utc, mode) DO NOTHING RETURNING id',
    ).bind(id, account.id, mode, day, seed, JSON.stringify(config), account.state_revision, new Date().toISOString()).first();
  } catch {
    throw new HttpError(503, 'storage_unavailable');
  }
  if (!inserted) throw new HttpError(409, 'daily_attempt_used', { mode, day });
  return json({
    runId: id,
    mode,
    day,
    config,
    replay: { encoding: 'one digit per frame: left=1, right=2, jet=4', maxFrames: MAX_REPLAY_FRAMES },
  }, 201);
}

async function getRunStatus(url, env, account) {
  const mode = url.searchParams.get('mode');
  if (!['daily', 'campaign'].includes(mode)) throw new HttpError(400, 'invalid_mode');
  const day = utcDay();
  const run = await dbFrom(env).prepare(
    'SELECT id FROM runs WHERE user_id = ? AND mode = ? AND day_utc = ? LIMIT 1',
  ).bind(account.id, mode, day).first();
  return json({ mode, day, used: Boolean(run) });
}

async function submitReplay(request, env, account, runId) {
  requireRankedEnabled(env);
  const body = await readJson(request);
  if (typeof body.replay !== 'string') throw new HttpError(400, 'invalid_replay');
  const database = dbFrom(env);
  const run = await database.prepare(
    'SELECT id, mode, day_utc, config_json, state_revision, completed_at FROM runs WHERE id = ? AND user_id = ?',
  ).bind(runId, account.id).first();
  if (!run) throw new HttpError(404, 'run_not_found');
  if (run.completed_at) throw new HttpError(409, 'run_already_submitted');
  const config = JSON.parse(run.config_json);
  let outcome;
  try {
    outcome = simulateReplay(run.mode, config, body.replay);
  } catch (error) {
    const code = ['invalid_replay', 'replay_after_game_over', 'replay_incomplete', 'invalid_run'].includes(error.message)
      ? error.message : 'replay_rejected';
    throw new HttpError(422, code);
  }

  const completedAt = new Date().toISOString();
  const replayHash = await digest(body.replay);
  const outcomeJson = JSON.stringify(outcome);
  let statements;
  if (run.mode === 'campaign') {
    if (Number(run.state_revision) !== Number(account.state_revision)) {
      throw new HttpError(409, 'stale_campaign_state');
    }
    const state = parseSave(account.server_state_json);
    state.runs++;
    state.lastDay = run.day_utc;
    recordRun(state, outcome.minerals, outcome.minerals, outcome.depth, outcome.relics, {
      round: config.round,
      won: outcome.won,
      slain: outcome.bossSlain,
    });
    statements = [
      database.prepare('UPDATE accounts SET server_state_json = ?, state_revision = state_revision + 1, campaign_state_run_id = ? WHERE id = ? AND state_revision = ?')
        .bind(JSON.stringify(state), run.id, account.id, account.state_revision),
      database.prepare('UPDATE runs SET replay = ?, outcome_json = ?, replay_hash = ?, completed_at = ? WHERE id = ? AND completed_at IS NULL AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND state_revision = ? AND campaign_state_run_id = ?)'),
        // The run must match the specific operation that won the account-state CAS.
    ];
    statements[1] = statements[1].bind(
      body.replay, outcomeJson, replayHash, completedAt, run.id,
      account.id, Number(account.state_revision) + 1, run.id,
    );
    statements.push(database.prepare(
      'INSERT INTO leaderboard (user_id, mode, day_utc, depth, updated_at) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM runs WHERE id = ? AND completed_at = ? AND replay_hash = ?) ON CONFLICT (user_id, mode, day_utc) DO UPDATE SET depth = MAX(depth, excluded.depth), updated_at = CASE WHEN excluded.depth > depth THEN excluded.updated_at ELSE updated_at END',
    ).bind(account.id, run.mode, run.day_utc, outcome.depth, completedAt, run.id, completedAt, replayHash));
  } else {
    statements = [
      database.prepare('UPDATE runs SET replay = ?, outcome_json = ?, replay_hash = ?, completed_at = ? WHERE id = ? AND completed_at IS NULL')
        .bind(body.replay, outcomeJson, replayHash, completedAt, run.id),
      database.prepare(
        'INSERT INTO leaderboard (user_id, mode, day_utc, depth, updated_at) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM runs WHERE id = ? AND completed_at = ? AND replay_hash = ?) ON CONFLICT (user_id, mode, day_utc) DO UPDATE SET depth = MAX(depth, excluded.depth), updated_at = CASE WHEN excluded.depth > depth THEN excluded.updated_at ELSE updated_at END',
      ).bind(account.id, run.mode, run.day_utc, outcome.depth, completedAt, run.id, completedAt, replayHash),
    ];
  }
  const results = await database.batch(statements);
  const runWrite = results[run.mode === 'campaign' ? 1 : 0];
  if (!runWrite.meta?.changes) throw new HttpError(409, 'run_already_submitted');
  return json({ mode: run.mode, day: run.day_utc, outcome, classification: 'server-replayed' });
}

async function leaderboard(url, env) {
  requireRankedEnabled(env);
  const mode = url.searchParams.get('mode') || 'daily';
  const day = url.searchParams.get('day') || utcDay();
  if (!['daily', 'campaign'].includes(mode)) throw new HttpError(400, 'invalid_mode');
  if (!isUtcDay(day)) throw new HttpError(400, 'invalid_day');
  const result = await dbFrom(env).prepare(
    'SELECT accounts.public_id AS id, accounts.alias, leaderboard.depth, leaderboard.updated_at AS updatedAt FROM leaderboard JOIN accounts ON accounts.id = leaderboard.user_id WHERE leaderboard.mode = ? AND leaderboard.day_utc = ? ORDER BY leaderboard.depth DESC, leaderboard.updated_at ASC, accounts.public_id ASC LIMIT 100',
  ).bind(mode, day).all();
  return json({ mode, day, entries: result.results || [] });
}

function requireRankedEnabled(env) {
  if (env.RANKED_ENABLED !== 'true') throw new HttpError(503, 'ranked_disabled');
}

async function route(request, env) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const replayRoute = /^\/api\/runs\/([0-9a-f-]+)\/replay$/i.exec(url.pathname);
  if (url.pathname === '/api/leaderboard' && method === 'GET') {
    requireRankedEnabled(env);
  }
  if (method === 'POST' && url.pathname === '/api/accounts') return createAccount(request, env);
  if (method === 'GET' && url.pathname === '/api/leaderboard') return leaderboard(url, env);
  if (url.pathname === '/api/account' || url.pathname === '/api/save'
    || url.pathname === '/api/account/rotate-key' || url.pathname === '/api/account/rotate-key-recoverable'
    || url.pathname === '/api/campaign/state' || url.pathname === '/api/campaign/actions'
    || url.pathname === '/api/runs' || url.pathname.startsWith('/api/runs/')) {
    const account = await authenticatedAccount(request, env);
    if (url.pathname === '/api/account' && method === 'GET') {
      return json({ account: { id: account.public_id, alias: account.alias, revision: account.revision, saveVersion: account.save_version } });
    }
    if (url.pathname === '/api/account' && method === 'PATCH') return updateAlias(request, env, account);
    if (url.pathname === '/api/account/rotate-key' && method === 'POST') return rotateKey(env, account);
    if (url.pathname === '/api/account/rotate-key-recoverable' && method === 'POST') return rotateRecoverable(request, env, account);
    if (url.pathname === '/api/save' && ['GET', 'PUT'].includes(method)) return readOrWriteSave(request, env, account, method);
    if (url.pathname === '/api/campaign/state' && method === 'GET') return getCampaignState(account);
    if (url.pathname === '/api/campaign/actions' && method === 'POST') return mutateCampaignState(request, env, account);
    if (url.pathname === '/api/runs/status' && method === 'GET') return getRunStatus(url, env, account);
    if (url.pathname === '/api/runs' && method === 'POST') return startRun(request, env, account);
    if (replayRoute && method === 'POST') return submitReplay(request, env, account, replayRoute[1]);
  }
  throw new HttpError(404, 'not_found');
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const cors = corsHeaders(request, env);
    if (origin && !cors) return json({ error: 'origin_not_allowed' }, 403);
    if (request.method === 'OPTIONS') {
      if (origin && !cors) return json({ error: 'origin_not_allowed' }, 403);
      return new Response(null, { status: 204, headers: cors || {} });
    }
    try {
      return withCors(await route(request, env), cors);
    } catch (error) {
      const response = error instanceof HttpError
        ? json({ error: error.code, ...(error.details ? { details: error.details } : {}) }, error.status)
        : json({ error: 'internal_error' }, 500);
      return withCors(response, cors);
    }
  },
};
