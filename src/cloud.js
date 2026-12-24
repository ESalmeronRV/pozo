import { API_URL } from './cloud-config.js';
import { RANKED_MAX_FRAMES, RANKED_BLOCK_FRAMES, validRankedSegmentLength } from './game.js';
import { validRankedLoot } from './save.js';

export const CREDENTIAL_KEY = 'pozo.cloud.credential';
const CREDENTIAL_LOCK = 'pozo.cloud.credential.write';
const SAVE_VERSION = 1;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_REPLAY_FRAMES = RANKED_MAX_FRAMES;

function validDay(value) {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export class CloudError extends Error {
  constructor(code, { status = 0, details = null, cause = null } = {}) {
    super(code, cause ? { cause } : undefined);
    this.name = 'CloudError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function revision(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function account(value, { saveVersion = false } = {}) {
  if (!object(value) || typeof value.id !== 'string' || typeof value.alias !== 'string' || !revision(value.revision)
    || (value.country !== undefined && value.country !== null && !/^[A-Z]{2}$/.test(value.country))
    || (value.showCountry !== undefined && typeof value.showCountry !== 'boolean')
    || (saveVersion && value.saveVersion !== SAVE_VERSION)) {
    throw new CloudError('invalid_response');
  }
  return value;
}

function parseSaveResponse(data) {
  if (!object(data) || data.version !== SAVE_VERSION || !revision(data.revision)
    || data.classification !== 'legacy-unclassified'
    || !(data.value === null || object(data.value))) {
    throw new CloudError('invalid_response');
  }
  if (data.value !== null && JSON.stringify(data.value).length > 32_000) throw new CloudError('invalid_response');
  return data;
}

function parseRunResponse(data, mode, protocol = 1) {
  if (!object(data) || typeof data.runId !== 'string' || !/^[\da-f-]+$/i.test(data.runId)
    || data.mode !== mode || !validDay(data.day)
    || !object(data.config) || !Number.isSafeInteger(data.config.seed)
    || (protocol === 2 && !revision(data.generation))
    || !object(data.replay) || (protocol === 2
      ? data.replay.protocol !== 2 || data.replay.maxSegmentFrames !== RANKED_BLOCK_FRAMES
      : !Number.isSafeInteger(data.replay.maxFrames) || data.replay.maxFrames < 1)) {
    throw new CloudError('invalid_response');
  }
  if (mode === 'campaign'
    && (!object(data.config.levels) || !Array.isArray(data.config.relics)
      || !Number.isSafeInteger(data.config.round) || typeof data.config.seal !== 'boolean'
      || typeof data.config.open !== 'boolean' || !Array.isArray(data.config.gifts)
      || typeof data.config.lift !== 'boolean')) {
    throw new CloudError('invalid_response');
  }
  return data;
}

function validOutcome(value, frames) {
  return object(value) && Number.isSafeInteger(value.depth) && value.depth >= 0
    && typeof value.won === 'boolean' && validRankedLoot(value)
    && typeof value.bossSlain === 'boolean' && value.frames === frames;
}

function parseRunStatus(data, mode) {
  const limit = mode === 'campaign' ? 3 : 1;
  const hasCounts = data?.attempts !== undefined || data?.limit !== undefined;
  if (!object(data) || data.mode !== mode || !validDay(data.day) || typeof data.used !== 'boolean'
    || (data.generation !== undefined && !revision(data.generation))
    || (hasCounts && (!revision(data.attempts) || data.limit !== limit || data.used !== (data.attempts >= limit)))) {
    throw new CloudError('invalid_response');
  }
  return data;
}

export class CredentialStore {
  constructor(storage, locks = globalThis.navigator?.locks) {
    this.storage = storage;
    this.locks = locks;
  }

  get() {
    try {
      if (!this.storage) throw new Error('storage_unavailable');
      return this.storage.getItem(CREDENTIAL_KEY) || null;
    } catch (cause) {
      throw new CloudError('credential_storage_unavailable', { cause });
    }
  }

  requireLock() {
    if (typeof this.locks?.request !== 'function') throw new CloudError('credential_lock_unavailable');
  }

  async withLock(action, { ifAvailable = false } = {}) {
    this.requireLock();
    const run = () => action({
      set: key => this.#set(key),
      clear: () => this.#clear(),
    });
    if (!ifAvailable) return this.locks.request(CREDENTIAL_LOCK, run);
    return this.locks.request(CREDENTIAL_LOCK, { ifAvailable: true }, lock => {
      if (!lock) throw new CloudError('credential_lock_busy');
      return run();
    });
  }

  #set(key) {
    if (typeof key !== 'string' || !key.trim()) throw new CloudError('invalid_api_key');
    try {
      if (!this.storage) throw new Error('storage_unavailable');
      this.storage.setItem(CREDENTIAL_KEY, key);
    } catch (cause) {
      throw new CloudError('credential_storage_unavailable', { cause });
    }
  }

  #clear() {
    try {
      if (!this.storage) throw new Error('storage_unavailable');
      this.storage.removeItem(CREDENTIAL_KEY);
    } catch (cause) {
      throw new CloudError('credential_storage_unavailable', { cause });
    }
  }

  async set(key, { expectedCredential = this.get(), isCurrent = () => true, ifAvailable = false } = {}) {
    return this.withLock(store => {
      if (!isCurrent() || this.get() !== expectedCredential) throw new CloudError('session_changed');
      store.set(key);
    }, { ifAvailable });
  }

  async clear({ expectedCredential = this.get(), isCurrent = () => true } = {}) {
    return this.withLock(store => {
      if (!isCurrent() || this.get() !== expectedCredential) throw new CloudError('session_changed');
      store.clear();
    });
  }
}

export class CloudClient {
  constructor({ baseUrl = API_URL, fetchImpl = globalThis.fetch, storage, locks, rotationTimeoutMs = 15_000, segmentTimeoutMs = 15_000, statusTimeoutMs = 15_000 } = {}) {
    this.baseUrl = baseUrl;
    this.fetchImpl = fetchImpl;
    this.rotationTimeoutMs = rotationTimeoutMs;
    this.segmentTimeoutMs = segmentTimeoutMs;
    this.statusTimeoutMs = statusTimeoutMs;
    this.credentials = new CredentialStore(storage, locks);
  }

  async request(path, { method = 'GET', body, token, auth = true, timeoutMs = 0 } = {}) {
    const base = typeof this.baseUrl === 'string' ? this.baseUrl.trim().replace(/\/+$/, '') : '';
    if (!base) throw new CloudError('url_not_configured');
    let parsed;
    try {
      parsed = new URL(base);
    } catch (cause) {
      throw new CloudError('invalid_api_url', { cause });
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
      || parsed.search || parsed.hash) {
      throw new CloudError('invalid_api_url');
    }
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(hostname)) {
      throw new CloudError('insecure_api_url');
    }
    if (typeof this.fetchImpl !== 'function') throw new CloudError('fetch_unavailable');

    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) {
      const apiKey = token ?? this.credentials.get();
      if (!apiKey) throw new CloudError('credential_missing');
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const controller = timeoutMs > 0 ? new AbortController() : null;
    let timer;
    const timeout = controller ? new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new CloudError('network_error'));
      }, timeoutMs);
    }) : null;
    const timed = promise => timeout ? Promise.race([promise, timeout]) : promise;
    let response;
    try {
      response = await timed(Reflect.apply(this.fetchImpl, globalThis, [`${base}${path}`, {
        method,
        headers,
        ...(controller ? { signal: controller.signal } : {}),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }]));
    } catch (cause) {
      clearTimeout(timer);
      throw new CloudError('network_error', { cause });
    }

    let data;
    try {
      const text = await timed(response.text());
      data = JSON.parse(text);
      if (!object(data)) throw new Error('not_an_object');
    } catch (cause) {
      if (cause instanceof CloudError && cause.code === 'network_error') throw cause;
      if (controller?.signal.aborted) throw new CloudError('network_error', { cause });
      throw new CloudError('invalid_response', { status: response.status, cause });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      const code = typeof data.error === 'string' ? data.error : 'http_error';
      throw new CloudError(code, { status: response.status, details: data.details ?? null });
    }
    return data;
  }

  async createAccount(alias, { isCurrent = () => true } = {}) {
    this.credentials.requireLock();
    let expectedCredential, credentialReadError;
    try { expectedCredential = this.credentials.get(); } catch (error) { credentialReadError = error; }
    const body = typeof alias === 'string' && alias.trim() ? { alias: alias.trim() } : {};
    const data = await this.request('/api/accounts', { method: 'POST', body, auth: false });
    if (!object(data) || !account(data.account) || typeof data.apiKey !== 'string' || !data.apiKey
      || data.account.revision !== 0) {
      throw new CloudError('invalid_response');
    }
    if (!isCurrent()) {
      return { ...data, credentialStored: false, credentialError: new CloudError('session_changed'), recoveryRequired: true };
    }
    if (credentialReadError) {
      return { ...data, credentialStored: false, credentialError: credentialReadError, recoveryRequired: true };
    }
    try {
      await this.credentials.set(data.apiKey, { expectedCredential, isCurrent, ifAvailable: true });
      return { ...data, credentialStored: true, credentialError: null };
    } catch (credentialError) {
      return { ...data, credentialStored: false, credentialError, recoveryRequired: true };
    }
  }

  async linkAccount(apiKey, { isCurrent = () => true, expectedCredential } = {}) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) throw new CloudError('invalid_api_key');
    this.credentials.requireLock();
    if (expectedCredential === undefined) expectedCredential = this.credentials.get();
    const data = await this.request('/api/account', { token: apiKey.trim() });
    const result = account(data.account, { saveVersion: true });
    await this.credentials.set(apiKey.trim(), { expectedCredential, isCurrent });
    return result;
  }

  async getAccount(token) {
    const data = await this.request('/api/account', { token });
    return account(data.account, { saveVersion: true });
  }

  async rotateKey({ isCurrent = () => true, token, confirmCandidate } = {}) {
    this.credentials.requireLock();
    const expectedCredential = this.credentials.get();
    const previous = token ?? expectedCredential;
    if (!previous) throw new CloudError('credential_missing');
    if (typeof globalThis.crypto?.randomUUID !== 'function') throw new CloudError('random_unavailable');
    if (typeof confirmCandidate !== 'function') throw new CloudError('rotation_confirmation_required');
    const apiKey = globalThis.crypto.randomUUID();
    if (!await confirmCandidate(apiKey, previous)) throw new CloudError('rotation_cancelled');
    return this.credentials.withLock(async store => {
      if (!isCurrent() || (expectedCredential !== undefined && this.credentials.get() !== expectedCredential)) {
        throw new CloudError('session_changed');
      }
      const requestRotation = async bearer => {
        let timer;
        try {
          return await Promise.race([
            this.request('/api/account/rotate-key-recoverable', { method: 'POST', body: { apiKey }, token: bearer }),
            new Promise((resolve, reject) => {
              timer = setTimeout(() => reject(new CloudError('rotation_timeout')), this.rotationTimeoutMs);
            }),
          ]);
        } finally { clearTimeout(timer); }
      };
      const uncertain = credentialError => ({
        apiKey, credentialStored: false, credentialError, recoveryRequired: true, outcomeUnknown: true,
      });
      const valid = data => object(data) && data.apiKey === apiKey;
      let data;
      try {
        data = await requestRotation(previous);
      } catch (error) {
        if (error.code === 'rotation_timeout') return uncertain(error);
        if (error.code !== 'network_error' && error.code !== 'invalid_response' && error.status < 500) throw error;
        if (!isCurrent()) return uncertain(error);
        try {
          data = await requestRotation(apiKey);
        } catch (checkError) {
          if (checkError.status !== 401 || !isCurrent()) return uncertain(checkError);
          try {
            data = await requestRotation(previous);
          } catch (retryError) {
            if (![401, 409].includes(retryError.status) || !isCurrent()) return uncertain(retryError);
            try { data = await requestRotation(apiKey); } catch (finalError) { return uncertain(finalError); }
          }
        }
      }
      if (!valid(data)) return uncertain(new CloudError('invalid_response'));
      try {
        if (!isCurrent() || (expectedCredential !== undefined && this.credentials.get() !== expectedCredential)) {
          throw new CloudError('session_changed');
        }
      } catch (credentialError) {
        return { ...data, credentialStored: false, credentialError, recoveryRequired: true };
      }
      try {
        store.set(data.apiKey);
        return { ...data, credentialStored: true, credentialError: null };
      } catch (credentialError) {
        return { ...data, credentialStored: false, credentialError };
      }
    });
  }

  async updateAlias(alias, token) {
    if (typeof alias !== 'string') throw new CloudError('invalid_alias');
    const data = await this.request('/api/account', { method: 'PATCH', body: { alias }, token });
    return account(data.account);
  }

  async updateCountryVisibility(showCountry, token) {
    if (typeof showCountry !== 'boolean') throw new CloudError('invalid_show_country');
    const data = await this.request('/api/account', { method: 'PATCH', body: { showCountry }, token });
    const result = account(data.account);
    if (typeof result.showCountry !== 'boolean') throw new CloudError('invalid_response');
    return result;
  }

  async getSave(token) {
    return parseSaveResponse(await this.request('/api/save', { token }));
  }

  async putSave(value, revisionValue, token) {
    if (!revision(revisionValue) || !(value === null || object(value))) {
      throw new CloudError('invalid_save');
    }
    const data = parseSaveResponse(await this.request('/api/save', {
      method: 'PUT',
      body: { version: SAVE_VERSION, revision: revisionValue, value },
      token,
    }));
    if (data.revision !== revisionValue + 1) throw new CloudError('invalid_response');
    return data;
  }

  async getCampaignState(token) {
    const data = await this.request('/api/campaign/state', { ...(token ? { token } : {}), timeoutMs: this.statusTimeoutMs });
    if (!object(data) || !revision(data.revision) || (data.generation !== undefined && !revision(data.generation)) || !object(data.state)
      || data.classification !== 'server-authoritative') {
      throw new CloudError('invalid_response');
    }
    return data;
  }

  async resetCampaign({ requestId, revision: currentRevision, generation }, token) {
    if (typeof requestId !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
      || !revision(currentRevision) || !revision(generation)) throw new CloudError('invalid_reset');
    const data = await this.request('/api/campaign/reset', {
      method: 'POST', body: { requestId, revision: currentRevision, generation }, token,
    });
    if (!object(data) || data.generation !== generation + 1) throw new CloudError('invalid_response');
    return data;
  }

  async campaignAction(action, params = {}, token) {
    const allowed = ['buy', 'forge', 'newRound', 'lift'];
    if (!allowed.includes(action) || !object(params) || !revision(params.revision)) {
      throw new CloudError('invalid_action');
    }
    const body = { ...params, action };
    const data = await this.request('/api/campaign/actions', { method: 'POST', body, token });
    if (!object(data) || !revision(data.revision) || data.revision !== params.revision + 1
      || !object(data.state) || data.classification !== 'server-authoritative') {
      throw new CloudError('invalid_response');
    }
    return data;
  }

  async startRun(mode, token, requestId, { resume = false, protocol = 1 } = {}) {
    if (!['daily', 'campaign'].includes(mode)) throw new CloudError('invalid_mode');
    if (typeof requestId !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
      throw new CloudError('invalid_request_id');
    }
    if (typeof resume !== 'boolean') throw new CloudError('invalid_resume');
    if (![1, 2].includes(protocol)) throw new CloudError('replay_protocol_unavailable');
    return parseRunResponse(await this.request('/api/runs', {
      method: 'POST', body: { mode, requestId, ...(protocol === 2 ? { protocol } : {}), ...(resume ? { resume: true } : {}) }, token,
    }), mode, protocol);
  }

  async getRankedSegments(runId, token) {
    if (typeof runId !== 'string' || !/^[\da-f-]+$/i.test(runId)) throw new CloudError('invalid_request_id');
    const data = await this.request(`/api/runs/${runId}/segments`, { token, timeoutMs: this.segmentTimeoutMs });
    if (!object(data) || !['daily', 'campaign'].includes(data.mode) || !validDay(data.day)
      || !revision(data.offset) || !(data.checkpoint === null || typeof data.checkpoint === 'string')
      || !(data.outcome === null || validOutcome(data.outcome, data.offset))
      || (data.outcome !== null && data.checkpoint !== null)) throw new CloudError('invalid_response');
    return data;
  }

  async postRankedSegment(runId, segment, token) {
    if (typeof runId !== 'string' || !/^[\da-f-]+$/i.test(runId) || !object(segment)
      || !revision(segment.offset) || !validRankedSegmentLength(segment.inputs, segment.final)
      || /[^0-7]/.test(segment.inputs) || !Number.isSafeInteger(segment.offset + segment.inputs.length)) {
      throw new CloudError('invalid_replay');
    }
    const data = await this.request(`/api/runs/${runId}/segments`, { method: 'POST', body: segment, token, timeoutMs: this.segmentTimeoutMs });
    const end = segment.offset + segment.inputs.length;
    if (!object(data) || !['daily', 'campaign'].includes(data.mode) || !validDay(data.day)
      || data.offset !== segment.offset || data.nextOffset !== end
      || data.classification !== (segment.final ? 'server-replayed' : 'segment-verified')
      || (segment.final && !validOutcome(data.outcome, end))) throw new CloudError('invalid_response');
    return data;
  }

  async getRunStatus(mode, token) {
    if (!['daily', 'campaign'].includes(mode)) throw new CloudError('invalid_mode');
    const query = new URLSearchParams({ mode });
    const data = await this.request(`/api/runs/status?${query}`, { ...(token ? { token } : {}), timeoutMs: this.statusTimeoutMs });
    return parseRunStatus(data, mode);
  }

  async submitReplay(runId, replay, token, onProgress = () => {}) {
    if (typeof runId !== 'string' || !/^[\da-f-]+$/i.test(runId)
      || typeof replay !== 'string' || !replay.length || replay.length > MAX_REPLAY_FRAMES || /[^0-7]/.test(replay)) {
      throw new CloudError('invalid_replay');
    }
    let data, previous = 0, mode, day;
    do {
      data = await this.request(`/api/runs/${runId}/replay`, { method: 'POST', body: { replay }, token });
      if (!object(data) || !['daily', 'campaign'].includes(data.mode) || !validDay(data.day)
        || (mode !== undefined && (data.mode !== mode || data.day !== day))) throw new CloudError('invalid_response');
      mode = data.mode;
      day = data.day;
      if (data.classification === 'replay-verifying') {
        if (!Number.isSafeInteger(data.verifiedFrames) || data.verifiedFrames <= previous
          || data.verifiedFrames >= replay.length || data.totalFrames !== replay.length) {
          throw new CloudError('invalid_response');
        }
        previous = data.verifiedFrames;
        onProgress(previous);
      }
    } while (data.classification === 'replay-verifying');
    if (!object(data) || !['daily', 'campaign'].includes(data.mode) || !validDay(data.day)
      || !object(data.outcome) || !Number.isSafeInteger(data.outcome.depth) || data.outcome.depth < 0
      || typeof data.outcome.won !== 'boolean' || !validRankedLoot(data.outcome)
      || typeof data.outcome.bossSlain !== 'boolean'
      || data.outcome.frames !== replay.length
      || data.classification !== 'server-replayed') {
      throw new CloudError('invalid_response');
    }
    return data;
  }

  async getLeaderboard(mode, day) {
    if (!['daily', 'campaign'].includes(mode) || (day !== undefined && !validDay(day))) {
      throw new CloudError('invalid_leaderboard_query');
    }
    const query = new URLSearchParams({ mode, ...(day ? { day } : {}) });
    const data = await this.request(`/api/leaderboard?${query}`, { auth: false });
    if (!object(data) || data.mode !== mode || !validDay(data.day) || !Array.isArray(data.entries)
      || data.entries.some(entry => !object(entry) || typeof entry.id !== 'string'
        || typeof entry.alias !== 'string' || !Number.isSafeInteger(entry.depth) || typeof entry.updatedAt !== 'string'
        || (entry.country !== undefined && entry.country !== null && !/^[A-Z]{2}$/.test(entry.country)))) {
      throw new CloudError('invalid_response');
    }
    return data;
  }
}
