import { dailySeed } from '../src/save.js';
import { buy, forgeSeal, newRound, recordRankedRun, parseSave } from '../src/save.js';
import { dailyUnlocked, replayRankedSegment, validRankedSegmentLength, RANKED_BLOCK_FRAMES, RANKED_REPLAY_VERSION } from '../src/game.js';
import {
  allowedOrigin, isUtcDay, SAVE_VERSION, utcDay,
} from './core.js';

const MAX_BODY_BYTES = 256 * 1024;
const ALIAS = /^[\p{L}\p{N}_-]{2,24}$/u;
const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const DEFAULT_ACCOUNT_CREATE_DAILY_LIMIT = 5;
const COUNTRY_CODES = new Set(`AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW`.split(' '));

function countryCode(value) {
  if (typeof value !== 'string' || !/^[a-z]{2}$/i.test(value)) return null;
  const code = value.toUpperCase();
  return COUNTRY_CODES.has(code) ? code : null;
}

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
    'SELECT * FROM accounts WHERE token_hash = ?',
  ).bind(tokenHash).first();
  if (!account) throw new HttpError(401, 'unauthorized');
  return account;
}

async function requireCurrentCredential(env, account) {
  const current = await dbFrom(env).prepare(
    'SELECT token_hash, credential_generation FROM accounts WHERE id = ?',
  ).bind(account.id).first();
  if (!current || current.token_hash !== account.token_hash
    || Number(current.credential_generation) !== Number(account.credential_generation)) {
    throw new HttpError(401, 'unauthorized');
  }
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
  const country = countryCode(request.cf?.country);
  try {
    await database.prepare(
      'INSERT INTO accounts (id, public_id, alias, token_hash, save_version, server_state_json, created_at, country) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, publicId, accountAlias, await digest(key), SAVE_VERSION, JSON.stringify(parseSave(null)), new Date().toISOString(), country).run();
  } catch {
    throw new HttpError(409, 'account_conflict');
  }
  // The bearer key is intentionally returned only here; the database receives only its digest.
  return json({ account: { id: publicId, alias: accountAlias, revision: 0, country, showCountry: true }, apiKey: key }, 201);
}

function countrySettings(account) {
  return { country: countryCode(account.country), showCountry: account.show_country === undefined || account.show_country === 1 };
}

async function readAccount(request, env, account) {
  const country = countryCode(request.cf?.country);
  if (country) {
    const result = await dbFrom(env).prepare(
      'UPDATE accounts SET country = ? WHERE id = ? AND token_hash = ? AND credential_generation = ? RETURNING public_id, alias, revision, save_version, country, show_country',
    ).bind(country, account.id, account.token_hash, account.credential_generation).first();
    if (!result) {
      await requireCurrentCredential(env, account);
      throw new HttpError(503, 'storage_unavailable');
    }
    account = result;
  }
  const settings = countrySettings(account);
  return json({ account: { id: account.public_id, alias: account.alias, revision: account.revision, saveVersion: account.save_version, ...settings } });
}

async function updateAccount(request, env, account) {
  const body = await readJson(request);
  const hasAlias = Object.hasOwn(body, 'alias');
  const hasShowCountry = Object.hasOwn(body, 'showCountry');
  const alias = hasAlias && typeof body.alias === 'string' ? body.alias.trim() : '';
  if ((hasAlias && !ALIAS.test(alias)) || (!hasAlias && !hasShowCountry)) throw new HttpError(400, 'invalid_alias');
  if (hasShowCountry && typeof body.showCountry !== 'boolean') throw new HttpError(400, 'invalid_show_country');
  const country = countryCode(request.cf?.country);
  const fields = [];
  const values = [];
  if (hasAlias) { fields.push('alias = ?'); values.push(alias); }
  if (hasShowCountry) { fields.push('show_country = ?'); values.push(body.showCountry ? 1 : 0); }
  if (country) { fields.push('country = ?'); values.push(country); }
  let result;
  try {
    result = await dbFrom(env).prepare(
      `UPDATE accounts SET ${fields.join(', ')} WHERE id = ? AND token_hash = ? AND credential_generation = ? RETURNING public_id, alias, revision, country, show_country`,
    ).bind(...values, account.id, account.token_hash, account.credential_generation).first();
  } catch {
    throw hasAlias ? new HttpError(409, 'alias_taken') : new HttpError(503, 'storage_unavailable');
  }
  if (!result) {
    await requireCurrentCredential(env, account);
    throw new HttpError(503, 'storage_unavailable');
  }
  const settings = countrySettings(result);
  return json({ account: { id: result.public_id, alias: result.alias, revision: result.revision, ...settings } });
}

async function rotateKey(env, account) {
  const key = uuid();
  const result = await dbFrom(env).prepare(
    'UPDATE accounts SET token_hash = ?, credential_generation = credential_generation + 1 WHERE id = ? AND token_hash = ? AND credential_generation = ?',
  ).bind(await digest(key), account.id, account.token_hash, account.credential_generation).run();
  if (!result.meta?.changes) {
    await requireCurrentCredential(env, account);
    throw new HttpError(409, 'credential_rotated');
  }
  return json({ apiKey: key });
}

async function rotateRecoverable(request, env, account) {
  const { apiKey } = await readJson(request);
  if (typeof apiKey !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(apiKey)) {
    throw new HttpError(400, 'invalid_api_key');
  }
  const nextHash = await digest(apiKey);
  if (nextHash === account.token_hash) {
    await requireCurrentCredential(env, account);
    return json({ apiKey });
  }
  const result = await dbFrom(env).prepare(
    'UPDATE accounts SET token_hash = ?, credential_generation = credential_generation + 1 WHERE id = ? AND token_hash = ? AND credential_generation = ?',
  ).bind(nextHash, account.id, account.token_hash, account.credential_generation).run();
  if (!result.meta?.changes) {
    await requireCurrentCredential(env, account);
    throw new HttpError(409, 'credential_rotated');
  }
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
    'UPDATE accounts SET legacy_save_json = ?, save_version = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND token_hash = ? AND credential_generation = ?',
  ).bind(serialized, SAVE_VERSION, account.id, account.revision, account.token_hash, account.credential_generation).run();
  if (!result.meta?.changes) {
    await requireCurrentCredential(env, account);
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
    generation: Number(account.progress_generation) || 0,
    state: currentCampaignState(account),
    classification: 'server-authoritative',
  });
}

async function resetProgress(request, env, account) {
  const body = await readJson(request);
  if (typeof body.requestId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId)) {
    throw new HttpError(400, 'invalid_request_id');
  }
  if (!Number.isSafeInteger(body.revision) || body.revision < 0
    || !Number.isSafeInteger(body.generation) || body.generation < 0) {
    throw new HttpError(400, 'invalid_reset_state');
  }
  const database = dbFrom(env);
  const receipt = () => database.prepare(
    'SELECT generation FROM progress_reset_receipts WHERE user_id = ? AND request_id = ? AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND token_hash = ? AND credential_generation = ?)',
  ).bind(account.id, body.requestId, account.id, account.token_hash, account.credential_generation).first();
  const previous = await receipt();
  if (previous) return json({ generation: Number(previous.generation) });
  const next = body.generation + 1;
  if (!Number.isSafeInteger(next)) throw new HttpError(400, 'invalid_reset_state');
  const statements = [
    database.prepare(
      'INSERT INTO progress_reset_receipts (user_id, request_id, generation) SELECT id, ?, progress_generation + 1 FROM accounts WHERE id = ? AND state_revision = ? AND progress_generation = ? AND token_hash = ? AND credential_generation = ? ON CONFLICT DO NOTHING',
    ).bind(body.requestId, account.id, body.revision, body.generation, account.token_hash, account.credential_generation),
    database.prepare(
      'UPDATE accounts SET server_state_json = ?, state_revision = state_revision + 1, legacy_save_json = NULL, revision = revision + 1, campaign_state_run_id = NULL, progress_generation = progress_generation + 1 WHERE id = ? AND state_revision = ? AND progress_generation = ? AND token_hash = ? AND credential_generation = ? AND EXISTS (SELECT 1 FROM progress_reset_receipts WHERE user_id = ? AND request_id = ? AND generation = ?)',
    ).bind(JSON.stringify(parseSave(null)), account.id, body.revision, body.generation, account.token_hash,
      account.credential_generation, account.id, body.requestId, next),
  ];
  const results = await database.batch(statements);
  if (results[0].meta?.changes && results[1].meta?.changes) return json({ generation: next });
  await requireCurrentCredential(env, account);
  const saved = await receipt();
  if (saved) return json({ generation: Number(saved.generation) });
  throw new HttpError(409, 'state_revision_conflict');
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
    'UPDATE accounts SET server_state_json = ?, state_revision = state_revision + 1 WHERE id = ? AND state_revision = ? AND token_hash = ? AND credential_generation = ?',
  ).bind(JSON.stringify(state), account.id, currentRevision, account.token_hash, account.credential_generation).run();
  if (!result.meta?.changes) {
    await requireCurrentCredential(env, account);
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
  if (typeof body.requestId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId)) {
    throw new HttpError(400, 'invalid_request_id');
  }
  if (body.protocol !== 2) throw new HttpError(409, 'replay_protocol_unavailable');
  if (body.resume !== undefined && typeof body.resume !== 'boolean') throw new HttpError(400, 'invalid_resume');
  const invalidated = await dbFrom(env).prepare(
    'SELECT id FROM runs WHERE id = ? AND user_id = ? AND progress_generation <> ? AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND token_hash = ? AND credential_generation = ? AND progress_generation = ?)',
  ).bind(body.requestId, account.id, account.progress_generation, account.id, account.token_hash,
    account.credential_generation, account.progress_generation).first();
  if (invalidated) throw new HttpError(409, 'run_invalidated');
  const day = utcDay();
  const state = parseSave(account.server_state_json);
  if (mode === 'daily' && !dailyUnlocked(state)) throw new HttpError(409, 'daily_locked');
  const seed = mode === 'daily' ? dailySeed(day) : crypto.getRandomValues(new Uint32Array(1))[0];
  const config = mode === 'daily' ? { seed } : campaignConfig(seed, state);
  const id = body.requestId;
  let inserted;
  try {
    inserted = await dbFrom(env).prepare(
      'INSERT INTO runs (id, user_id, mode, day_utc, seed, config_json, state_revision, created_at, replay_version, protocol_version, progress_generation) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 2, progress_generation FROM accounts WHERE id = ? AND state_revision = ? AND progress_generation = ? AND token_hash = ? AND credential_generation = ? ON CONFLICT DO NOTHING RETURNING id',
    ).bind(id, account.id, mode, day, seed, JSON.stringify(config), account.state_revision, new Date().toISOString(), RANKED_REPLAY_VERSION, account.id, account.state_revision, account.progress_generation, account.token_hash, account.credential_generation).first();
  } catch {
    throw new HttpError(503, 'storage_unavailable');
  }
  if (!inserted) {
    await requireCurrentCredential(env, account);
    const existing = await dbFrom(env).prepare(
      'SELECT id, mode, day_utc, config_json, protocol_version, replay_version, progress_generation FROM runs WHERE id = ? AND user_id = ? AND progress_generation = ? AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND token_hash = ? AND credential_generation = ? AND progress_generation = ?)',
    ).bind(id, account.id, account.progress_generation, account.id, account.token_hash, account.credential_generation, account.progress_generation).first();
    if (existing && existing.mode === mode) {
      if (Number(existing.protocol_version) !== 2) throw new HttpError(409, 'replay_protocol_unavailable');
      if (Number(existing.replay_version) !== RANKED_REPLAY_VERSION) throw new HttpError(409, 'replay_version_unavailable');
      if (existing.day_utc !== day && body.resume !== true) {
        throw new HttpError(409, 'run_day_mismatch', { day: existing.day_utc, currentDay: day });
      }
      return json({
        runId: existing.id, mode, day: existing.day_utc, config: JSON.parse(existing.config_json),
        generation: Number(existing.progress_generation),
        replay: { protocol: 2, encoding: 'one digit per frame: left=1, right=2, jet=4', maxSegmentFrames: RANKED_BLOCK_FRAMES },
      }, 201);
    }
    await requireCurrentCredential(env, account);
    const current = await dbFrom(env).prepare('SELECT state_revision FROM accounts WHERE id = ?').bind(account.id).first();
    if (!current) throw new HttpError(503, 'storage_unavailable');
    if (Number(current.state_revision) !== Number(account.state_revision)) {
      throw new HttpError(409, 'state_revision_conflict', { revision: Number(current.state_revision) });
    }
  }
  if (!inserted) throw new HttpError(409, 'daily_attempt_used', { mode, day, generation: Number(account.progress_generation) });
  return json({
    runId: id,
    mode,
    day,
    config,
    generation: Number(account.progress_generation),
    replay: { protocol: 2, encoding: 'one digit per frame: left=1, right=2, jet=4', maxSegmentFrames: RANKED_BLOCK_FRAMES },
  }, 201);
}

async function getRunStatus(url, env, account) {
  const mode = url.searchParams.get('mode');
  if (!['daily', 'campaign'].includes(mode)) throw new HttpError(400, 'invalid_mode');
  const day = utcDay();
  const run = await dbFrom(env).prepare(
    'SELECT COUNT(*) AS count FROM runs WHERE user_id = ? AND mode = ? AND day_utc = ? AND progress_generation = ?',
  ).bind(account.id, mode, day, account.progress_generation).first();
  const limit = mode === 'campaign' ? 3 : 1;
  const attempts = Number(run?.count) || 0;
  return json({ mode, day, used: attempts >= limit, attempts, limit, generation: Number(account.progress_generation) });
}

async function submitReplay(request, env, account, runId) {
  requireRankedEnabled(env);
  throw new HttpError(409, 'replay_protocol_unavailable');
}

async function segmentedReplay(request, env, account, runId) {
  requireRankedEnabled(env);
  const database = dbFrom(env);
  const readRun = () => database.prepare(
    'SELECT id, mode, day_utc, config_json, state_revision, completed_at, outcome_json, verified_frames, checkpoint_json, replay_version, protocol_version FROM runs WHERE id = ? AND user_id = ? AND progress_generation = ? AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND token_hash = ? AND credential_generation = ? AND progress_generation = ?)',
  ).bind(runId, account.id, account.progress_generation, account.id, account.token_hash, account.credential_generation, account.progress_generation).first();
  const run = await readRun();
  if (!run) throw new HttpError(404, 'run_not_found');
  if (Number(run.protocol_version) !== 2) throw new HttpError(409, 'replay_protocol_unavailable');
  if (Number(run.replay_version) !== RANKED_REPLAY_VERSION) throw new HttpError(409, 'replay_version_unavailable');
  if (request.method === 'GET') return json({
    mode: run.mode, day: run.day_utc, offset: Number(run.verified_frames),
    checkpoint: run.checkpoint_json, outcome: run.outcome_json ? JSON.parse(run.outcome_json) : null,
  });
  const body = await readJson(request);
  if (Object.keys(body).some(key => !['offset', 'inputs', 'final'].includes(key))
    || !Number.isSafeInteger(body.offset) || body.offset < 0
    || !validRankedSegmentLength(body.inputs, body.final) || /[^0-7]/.test(body.inputs)
    || !Number.isSafeInteger(body.offset + body.inputs.length)) throw new HttpError(422, 'invalid_segment');
  const receipt = () => database.prepare(
    'SELECT inputs, is_final, response_json FROM replay_segment_receipts WHERE run_id = ? AND frame_offset = ? AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND token_hash = ? AND credential_generation = ? AND progress_generation = ?)',
  ).bind(run.id, body.offset, account.id, account.token_hash, account.credential_generation, account.progress_generation).first();
  const stored = await receipt();
  const reply = row => {
    if (row.inputs !== body.inputs || Boolean(row.is_final) !== body.final) throw new HttpError(409, 'segment_conflict');
    return json(JSON.parse(row.response_json));
  };
  if (stored) return reply(stored);
  if (run.completed_at || Number(run.verified_frames) !== body.offset) throw new HttpError(409, 'segment_offset_conflict');
  let segment;
  const config = JSON.parse(run.config_json);
  try {
    segment = replayRankedSegment(run.mode, config, body.inputs, run.checkpoint_json, body.final);
  } catch (error) {
    const code = ['invalid_replay', 'replay_after_game_over', 'replay_incomplete', 'replay_requires_final', 'invalid_run'].includes(error.message)
      ? error.message : 'replay_rejected';
    throw new HttpError(422, code);
  }
  const end = body.offset + body.inputs.length;
  const completionId = uuid();
  const completedAt = new Date().toISOString();
  const outcome = segment.outcome ? { ...segment.outcome, frames: end } : null;
  const response = {
    mode: run.mode, day: run.day_utc, offset: body.offset, nextOffset: end,
    classification: outcome ? 'server-replayed' : 'segment-verified',
    ...(outcome ? { outcome } : {}),
  };
  const responseJson = JSON.stringify(response);
  if (outcome && run.mode === 'campaign' && Number(run.state_revision) > Number(account.state_revision)) {
    throw new HttpError(409, 'stale_campaign_state');
  }
  const campaignGuard = outcome && run.mode === 'campaign' ? ' AND state_revision = ?' : '';
  const update = database.prepare(
    `UPDATE runs SET verified_frames = ?, checkpoint_json = ?, completion_id = ?, completed_at = ?, outcome_json = ?
     WHERE id = ? AND user_id = ? AND protocol_version = 2 AND replay_version = ? AND completed_at IS NULL AND verified_frames = ? AND progress_generation = ?
     AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND token_hash = ? AND credential_generation = ? AND progress_generation = ?${campaignGuard})`,
  ).bind(end, segment.checkpoint ?? null, completionId, outcome ? completedAt : null,
    outcome ? JSON.stringify(outcome) : null, run.id, account.id, RANKED_REPLAY_VERSION, body.offset,
    account.progress_generation, account.id, account.token_hash, account.credential_generation, account.progress_generation, ...(campaignGuard ? [account.state_revision] : []));
  // The remaining writes depend on this batch's unique update marker. D1 runs
  // the batch atomically, so a failed credential guard cannot produce a receipt
  // or apply a campaign/leaderboard result.
  const writeReceipt = database.prepare(
    'INSERT INTO replay_segment_receipts (run_id, frame_offset, inputs, is_final, response_json) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM runs WHERE id = ? AND completion_id = ?)',
  ).bind(run.id, body.offset, body.inputs, Number(body.final), responseJson, run.id, completionId);
  const statements = [update, writeReceipt];
  if (outcome && run.mode === 'campaign') {
    const state = parseSave(account.server_state_json);
    recordRankedRun(state, run.day_utc, outcome, config.round);
    statements.push(database.prepare(
      'UPDATE accounts SET server_state_json = ?, state_revision = state_revision + 1, campaign_state_run_id = ? WHERE id = ? AND state_revision = ? AND EXISTS (SELECT 1 FROM runs WHERE id = ? AND completion_id = ?)',
    ).bind(JSON.stringify(state), run.id, account.id, account.state_revision, run.id, completionId));
  }
  if (outcome) statements.push(database.prepare(
    'INSERT INTO leaderboard (user_id, mode, day_utc, depth, updated_at) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM runs WHERE id = ? AND completion_id = ?) ON CONFLICT (user_id, mode, day_utc) DO UPDATE SET depth = MAX(depth, excluded.depth), updated_at = CASE WHEN excluded.depth > depth THEN excluded.updated_at ELSE updated_at END',
  ).bind(account.id, run.mode, run.day_utc, outcome.depth, completedAt, run.id, completionId));
  const results = await database.batch(statements);
  if (!results[0].meta?.changes) {
    await requireCurrentCredential(env, account);
    const winner = await receipt();
    if (winner) return reply(winner);
    if (outcome && run.mode === 'campaign') {
      const current = await database.prepare('SELECT state_revision FROM accounts WHERE id = ?').bind(account.id).first();
      if (Number(current?.state_revision) !== Number(account.state_revision)) throw new HttpError(409, 'state_revision_conflict');
    }
    throw new HttpError(409, 'segment_offset_conflict');
  }
  return json(response);
}

async function leaderboard(url, env) {
  requireRankedEnabled(env);
  const mode = url.searchParams.get('mode') || 'daily';
  const day = url.searchParams.get('day') || utcDay();
  if (!['daily', 'campaign'].includes(mode)) throw new HttpError(400, 'invalid_mode');
  if (!isUtcDay(day)) throw new HttpError(400, 'invalid_day');
  const result = await dbFrom(env).prepare(
    'SELECT accounts.public_id AS id, accounts.alias, leaderboard.depth, leaderboard.updated_at AS updatedAt, CASE WHEN accounts.show_country = 1 THEN accounts.country ELSE NULL END AS country FROM leaderboard JOIN accounts ON accounts.id = leaderboard.user_id WHERE leaderboard.mode = ? AND leaderboard.day_utc = ? ORDER BY leaderboard.depth DESC, leaderboard.updated_at ASC, accounts.public_id ASC LIMIT 100',
  ).bind(mode, day).all();
  return json({ mode, day, entries: (result.results || []).map(entry => ({ ...entry, country: countryCode(entry.country) })) });
}

function requireRankedEnabled(env) {
  if (env.RANKED_ENABLED !== 'true') throw new HttpError(503, 'ranked_disabled');
}

async function route(request, env) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const replayRoute = /^\/api\/runs\/([0-9a-f-]+)\/replay$/i.exec(url.pathname);
  const segmentRoute = /^\/api\/runs\/([0-9a-f-]+)\/segments$/i.exec(url.pathname);
  if (url.pathname === '/api/leaderboard' && method === 'GET') {
    requireRankedEnabled(env);
  }
  if (method === 'POST' && url.pathname === '/api/accounts') return createAccount(request, env);
  if (method === 'GET' && url.pathname === '/api/leaderboard') return leaderboard(url, env);
  if (url.pathname === '/api/account' || url.pathname === '/api/save'
    || url.pathname === '/api/account/rotate-key' || url.pathname === '/api/account/rotate-key-recoverable'
    || url.pathname === '/api/campaign/state' || url.pathname === '/api/campaign/actions' || url.pathname === '/api/campaign/reset'
    || url.pathname === '/api/runs' || url.pathname.startsWith('/api/runs/')) {
    const account = await authenticatedAccount(request, env);
    try {
      if (url.pathname === '/api/account' && method === 'GET') {
        return await readAccount(request, env, account);
      }
      if (url.pathname === '/api/account' && method === 'PATCH') return await updateAccount(request, env, account);
      if (url.pathname === '/api/account/rotate-key' && method === 'POST') return await rotateKey(env, account);
      if (url.pathname === '/api/account/rotate-key-recoverable' && method === 'POST') return await rotateRecoverable(request, env, account);
      if (url.pathname === '/api/save' && ['GET', 'PUT'].includes(method)) return await readOrWriteSave(request, env, account, method);
      if (url.pathname === '/api/campaign/state' && method === 'GET') return await getCampaignState(account);
      if (url.pathname === '/api/campaign/actions' && method === 'POST') return await mutateCampaignState(request, env, account);
      if (url.pathname === '/api/campaign/reset' && method === 'POST') return await resetProgress(request, env, account);
      if (url.pathname === '/api/runs/status' && method === 'GET') return await getRunStatus(url, env, account);
      if (url.pathname === '/api/runs' && method === 'POST') return await startRun(request, env, account);
      if (replayRoute && method === 'POST') return await submitReplay(request, env, account, replayRoute[1]);
      if (segmentRoute && ['GET', 'POST'].includes(method)) return await segmentedReplay(request, env, account, segmentRoute[1]);
    } catch (error) {
      if (error instanceof HttpError && error.status !== 401) await requireCurrentCredential(env, account);
      throw error;
    }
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
