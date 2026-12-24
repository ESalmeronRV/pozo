import { UPGRADES, GIFTS, STOCK, WILD, cost, normalizeDiscoveries, mergeDiscoveries, dailyUnlocked, RANKED_MAX_FRAMES, RANKED_BLOCK_FRAMES, replayRankedSegment } from './game.js';
import { RELICS } from './lore.js';

export const validRankedLoot = outcome => Array.isArray(outcome?.minerals)
  && outcome.minerals.length === STOCK.length
  && Array.from(outcome.minerals).every(value => Number.isSafeInteger(value) && value >= 0)
  && Array.isArray(outcome.relics)
  && Array.from(outcome.relics).every(value => Number.isInteger(value) && value >= 0 && value < RELICS.length)
  && new Set(outcome.relics).size === outcome.relics.length;

export const invalidatedByGeneration = (record, state) =>
  Number.isSafeInteger(record?.generation) && record.generation >= 0
  && Number.isSafeInteger(state?.generation) && state.generation > record.generation;

const KEY = 'pozo';
export const PROGRESS_RESET_KEY = 'pozo.progress.reset';
const RESET_LOCK = 'pozo.progress.reset.lock';
export const PROGRESS_WRITE_LOCK = 'pozo.progress.write.lock';
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// No contiene credenciales. El recibo completo también es una barrera durable
// para distinguir peticiones y descensos iniciados antes del último reinicio.
export function readProgressReset(storage) {
  const raw = storage.getItem(PROGRESS_RESET_KEY);
  if (raw === null) return null;
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error('invalid_progress_reset'); }
  if (!value || value.version !== 1 || !UUID4.test(value.requestId)
    || !['pending', 'complete'].includes(value.phase)
    || !(value.accountId === null || (typeof value.accountId === 'string' && value.accountId))
    || !(value.generation === null || (Number.isSafeInteger(value.generation) && value.generation >= 0))
    || (value.phase === 'pending' && (!(value.localBefore === null || typeof value.localBefore === 'string')
      || !(value.pendingRunId === null || (typeof value.pendingRunId === 'string' && UUID4.test(value.pendingRunId)))
      || !(value.accountId === null ? value.revision === null && value.generation === null
        : Number.isSafeInteger(value.revision) && value.revision >= 0 && value.generation !== null)))
    || (value.phase === 'complete' && value.accountId !== null && value.generation === null)) {
    throw new Error('invalid_progress_reset');
  }
  return value;
}

export function progressResetFence(storage) {
  const reset = readProgressReset(storage);
  return reset ? `${reset.requestId}:${reset.phase}` : '';
}

export function localProgressFence() {
  try { return progressResetFence(localStorage); } catch { return null; }
}

let leaseRequired = false, leaseHeld = false, releaseLease = null, leaseAttempt = null;
export const progressLeaseReady = () => !leaseRequired || leaseHeld;
// Las pestañas cooperantes mantienen un lock compartido durante sus escrituras
// síncronas. El reinicio toma el mismo lock en exclusivo antes de borrar.
export function acquireProgressLease(locks, storage) {
  if (!locks?.request || !storage) return Promise.resolve(false);
  leaseRequired = true;
  if (leaseHeld) return Promise.resolve(true);
  if (leaseAttempt) return leaseAttempt;
  leaseAttempt = new Promise((resolve, reject) => {
    Promise.resolve(locks.request(PROGRESS_WRITE_LOCK, { mode: 'shared' }, async lock => {
      if (!lock) { resolve(false); return; }
      try {
        if (readProgressReset(storage)?.phase === 'pending') { resolve(false); return; }
      } catch { resolve(false); return; }
      leaseHeld = true;
      let release;
      const held = new Promise(done => { release = done; });
      releaseLease = release;
      resolve(true);
      await held;
    })).catch(reject);
  }).catch(() => false).finally(() => { leaseAttempt = null; });
  return leaseAttempt;
}

export function suspendProgressLease() {
  leaseHeld = false;
  const release = releaseLease;
  releaseLease = null;
  release?.();
}

// Nunca sustituir una vista más reciente por una respuesta de otra generación
// o una revisión anterior, incluso después de recargar la página.
export function chooseCampaignSnapshot(current, candidate, storage, accountId) {
  if (!candidate || !Number.isSafeInteger(candidate.generation) || candidate.generation < 0
    || !Number.isSafeInteger(candidate.revision) || candidate.revision < 0) return current;
  let reset;
  try { reset = readProgressReset(storage); } catch { return current; }
  if (reset?.phase === 'pending') return current;
  if (reset?.accountId === accountId && reset.generation !== null && candidate.generation < reset.generation) return current;
  if (Number.isSafeInteger(current?.generation)
    && (candidate.generation < current.generation
      || (candidate.generation === current.generation && candidate.revision < current.revision))) return current;
  return candidate;
}

// La confirmación incierta se reenvía con el mismo UUID. El guardado local
// solo se borra si sigue siendo exactamente el confirmado por el usuario.
export async function recoverProgressReset({ storage, locks, accountId, newId, readState, reset, confirmation, preserveChangedLocal = false, beforeExclusive, current = () => true }) {
  if (!storage || !locks?.request) throw new Error('reset_lock_unavailable');
  if (!(accountId === null || (typeof accountId === 'string' && accountId))) throw new Error('reset_account_mismatch');
  return locks.request(RESET_LOCK, { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('reset_in_other_tab');
    let journal = readProgressReset(storage);
    const previous = journal?.phase === 'complete' ? journal : null;
    if (previous) journal = null;
    if (journal && journal.accountId !== accountId) throw new Error('reset_account_mismatch');
    if (!current()) throw new Error('session_changed');
    let release = null;
    try {
      if (accountId !== null) {
        release = await acquireRankedLock(locks, accountId);
        if (!release) throw new Error('ranked_in_other_tab');
      }
      if (!current()) throw new Error('session_changed');
      if (!journal) {
        const state = accountId === null ? null : await readState();
        if (!current()) throw new Error('session_changed');
        if (accountId !== null && (!state || !Number.isSafeInteger(state.revision) || state.revision < 0
          || !Number.isSafeInteger(state.generation) || state.generation < 0)) throw new Error('invalid_reset_state');
        if (previous?.accountId === accountId && previous.generation !== null && state?.generation < previous.generation) {
          throw new Error('stale_reset_state');
        }
        const localBefore = storage.getItem(KEY);
        if (confirmation && (confirmation.localBefore !== localBefore
          || (state && (confirmation.revision !== state.revision || confirmation.generation !== state.generation)))) {
          throw new Error('reset_confirmation_stale');
        }
        const requestId = newId();
        if (typeof requestId !== 'string' || !UUID4.test(requestId)) throw new Error('invalid_reset_id');
        const pending = accountId === null ? null : loadPendingRanked(storage, accountId);
        journal = { version: 1, phase: 'pending', requestId, accountId,
          revision: state?.revision ?? null, generation: state?.generation ?? null,
          localBefore, pendingRunId: pending?.runId ?? null };
        storage.setItem(PROGRESS_RESET_KEY, JSON.stringify(journal));
        // Si no se puede persistir el diario no se envía la operación destructiva.
        if (progressResetFence(storage) !== `${requestId}:pending`) throw new Error('reset_storage_unavailable');
      }
      await beforeExclusive?.();
      return await locks.request(PROGRESS_WRITE_LOCK, { mode: 'exclusive' }, async writeLock => {
      if (!writeLock) throw new Error('reset_lock_unavailable');
      if (!current()) throw new Error('session_changed');
      if (progressResetFence(storage) !== `${journal.requestId}:pending`) throw new Error('reset_changed');
      let state = null, generation = null;
      if (accountId !== null) {
        let receipt;
        try {
          receipt = await reset({ requestId: journal.requestId, revision: journal.revision, generation: journal.generation });
        } catch (error) {
          // Un conflicto definitivo se consulta con el mismo UUID: si existiera
          // un recibo, el servidor lo devolvería en vez de este conflicto.
          if (error?.code !== 'state_revision_conflict' || error.status !== 409) throw error;
          state = await readState();
          if (!current()) throw new Error('session_changed');
          if (!state || !Number.isSafeInteger(state.generation) || state.generation < journal.generation
            || !Number.isSafeInteger(state.revision) || state.revision < 0
            || progressResetFence(storage) !== `${journal.requestId}:pending`) throw new Error('invalid_reset_state');
          const cancelled = { version: 1, phase: 'complete', requestId: journal.requestId, accountId, generation: state.generation };
          storage.setItem(PROGRESS_RESET_KEY, JSON.stringify(cancelled));
          if (progressResetFence(storage) !== `${journal.requestId}:complete`) throw new Error('reset_storage_unavailable');
          return { journal: cancelled, state, cancelled: true };
        }
        if (!current()) throw new Error('session_changed');
        if (!receipt || receipt.generation !== journal.generation + 1) throw new Error('invalid_reset_receipt');
        state = await readState();
        if (!current()) throw new Error('session_changed');
        if (!state || !Number.isSafeInteger(state.generation) || state.generation < receipt.generation
          || !Number.isSafeInteger(state.revision) || state.revision < 0) throw new Error('invalid_reset_state');
        generation = state.generation;
      }
      if (progressResetFence(storage) !== `${journal.requestId}:pending`) throw new Error('reset_changed');
      const empty = JSON.stringify({ ...parseSave(null), _resetReceipt: journal.requestId });
      const local = storage.getItem(KEY);
      const changed = local !== journal.localBefore && local !== empty;
      if (changed && !preserveChangedLocal) throw new Error('reset_local_changed');
      if (!changed && local !== empty) storage.setItem(KEY, empty);
      if (!changed && storage.getItem(KEY) !== empty) throw new Error('reset_local_changed');
      if (journal.pendingRunId) clearPendingRanked(storage, accountId, journal.pendingRunId);
      if (accountId !== null) storage.removeItem(rankedDailyKey(accountId, journal.generation));
      const done = { version: 1, phase: 'complete', requestId: journal.requestId, accountId, generation };
      storage.setItem(PROGRESS_RESET_KEY, JSON.stringify(done));
      if (progressResetFence(storage) !== `${journal.requestId}:complete`) throw new Error('reset_storage_unavailable');
      return { journal: done, state };
      });
    } finally { release?.(); }
  });
}
const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
export const utcDayKey = (date = new Date()) => date.toISOString().slice(0, 10);
export const campaignRunUsed = (status, today = utcDayKey(), generation) =>
  status?.mode === 'campaign' && status.day === today && status.used === true
    && (generation === undefined || status.generation === generation);
// Un intento confirmado no puede deshacerse por una consulta anterior del mismo día.
export function mergeCampaignRunStatus(previous, next) {
  const oldGeneration = Number.isSafeInteger(previous?.generation);
  const newGeneration = Number.isSafeInteger(next?.generation);
  if (oldGeneration && newGeneration && previous.generation !== next.generation) {
    return previous.generation > next.generation ? previous : next;
  }
  if (oldGeneration !== newGeneration) return oldGeneration ? previous : next;
  return next?.mode === 'campaign' && previous?.mode === 'campaign' && previous.day === next.day
    && ((Number.isSafeInteger(previous.attempts) && Number.isSafeInteger(next.attempts) && previous.attempts > next.attempts)
      || campaignRunUsed(previous, next.day)) ? previous : next;
}
// Una consulta concurrente puede incluir ya el ticket; solo se suma a la instantánea anterior.
export function reconcileCampaignTicket(previous, latest, ticket, fresh) {
  if (Number.isSafeInteger(latest?.generation) && latest.generation > ticket.generation) return latest;
  const count = status => status?.mode === 'campaign' && status.day === ticket.day
    && status.generation === ticket.generation && Number.isSafeInteger(status.attempts) && status.attempts >= 0
    ? status.attempts : null;
  const before = count(previous);
  const attempts = Math.max(1, before === null ? 0 : before + (fresh ? 1 : 0), count(latest) ?? 0);
  return { mode: 'campaign', day: ticket.day, generation: ticket.generation, attempts, limit: 3, used: attempts >= 3 };
}
export const rankedNoticeShouldClear = (notice, current) => Boolean(notice) && notice === current;
const stock = list => STOCK.map((_, i) => count(list?.[i]));
const validDay = v => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return '';
  const date = new Date(`${v}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === v ? v : '';
};

const pendingRankedKey = accountId => `pozo.ranked.${encodeURIComponent(accountId)}`;
function pendingRanked(value, accountId) {
  if (value?.protocol === 2) {
    const flight = value.inflight;
    if (typeof accountId !== 'string' || !accountId || value.accountId !== accountId
      || typeof value.runId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.runId)
      || !['daily', 'campaign'].includes(value.mode)
      || (value.generation !== undefined && (!Number.isSafeInteger(value.generation) || value.generation < 0))
      || (value.tutorialFirst !== undefined && (value.tutorialFirst !== true || value.mode !== 'campaign'))
      || (value.tutorialShown !== undefined && (value.tutorialShown !== true || value.tutorialFirst !== true))
      || !Number.isSafeInteger(value.cursor) || value.cursor < 0
      || typeof value.inputs !== 'string' || /[^0-7]/.test(value.inputs)
      || !Number.isSafeInteger(value.cursor + value.inputs.length)
      || !(value.checkpoint === null || typeof value.checkpoint === 'string')
      || !(value.result === null || (value.result && typeof value.result === 'object' && !Array.isArray(value.result)))
      || !(flight === null || (flight && typeof flight === 'object'
        && flight.offset === value.cursor && typeof flight.inputs === 'string'
        && value.inputs.startsWith(flight.inputs) && typeof flight.final === 'boolean'
        && flight.inputs.length >= 1 && flight.inputs.length <= RANKED_BLOCK_FRAMES
        && (flight.final || flight.inputs.length === RANKED_BLOCK_FRAMES)))
      || !((value.config === null && value.day === '' && value.cursor === 0 && !value.inputs && !flight && !value.result)
        || (value.config && typeof value.config === 'object' && !Array.isArray(value.config)
          && validDay(value.day) && Number.isSafeInteger(value.config.seed)))
      || (value.cursor === 0 && value.checkpoint !== null)
      || (value.cursor > 0 && !value.result && value.checkpoint === null)
      || (value.result && (value.checkpoint !== null || value.inputs || flight))) {
      throw new Error('invalid_pending_replay');
    }
    return {
      protocol: 2, runId: value.runId, accountId, mode: value.mode, day: value.day,
      config: value.config, cursor: value.cursor, checkpoint: value.checkpoint,
      inputs: value.inputs, inflight: flight && { offset: flight.offset, inputs: flight.inputs, final: flight.final },
      result: value.result, ...(value.generation === undefined ? {} : { generation: value.generation }),
      ...(value.tutorialFirst === true ? { tutorialFirst: true } : {}),
      ...(value.tutorialShown === true ? { tutorialShown: true } : {}),
    };
  }
  if (!value || typeof accountId !== 'string' || !accountId || value.accountId !== accountId
    || typeof value.runId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.runId)
    || !['daily', 'campaign'].includes(value.mode)
    || typeof value.replay !== 'string' || value.replay.length > RANKED_MAX_FRAMES || /[^0-7]/.test(value.replay)
    || !((value.config === null && value.day === '' && value.replay === '')
      || (value.config && typeof value.config === 'object' && !Array.isArray(value.config)
        && validDay(value.day) && Number.isSafeInteger(value.config.seed)))) {
    throw new Error('invalid_pending_replay');
  }
  return {
    runId: value.runId, accountId, mode: value.mode, day: value.day,
    config: value.config, replay: value.replay,
  };
}

// El registro local solo permite recuperar entradas; nunca es autoridad para el resultado.
export function savePendingRanked(storage, value) {
  const record = pendingRanked(value, value?.accountId);
  const serialized = JSON.stringify(record);
  if (record.protocol !== 2 && serialized.length > 100_000) throw new Error('invalid_pending_replay');
  storage.setItem(pendingRankedKey(record.accountId), serialized);
}

// Cada paso clasificado (campaña y reto) reescribe síncronamente la cola
// completa antes de simular. Puede bloquear el hilo, sobre todo con una cola
// larga o en móvil; agrupar escrituras perdería pasos si se cierra la página.
// Esta garantía depende del almacenamiento del navegador, no asegura el disco.
export function appendSegmentedInput(storage, record, mask) {
  if (record.protocol !== 2 || record.result || !Number.isInteger(mask) || mask < 0 || mask > 7) throw new Error('invalid_pending_replay');
  const next = { ...record, inputs: record.inputs + mask };
  savePendingRanked(storage, next);
  return next;
}

export function stageRankedSegment(storage, record, ended) {
  if (record.protocol !== 2 || typeof ended !== 'boolean') throw new Error('invalid_pending_replay');
  if (record.inflight || record.result) return record;
  if (!record.inputs || (!ended && record.inputs.length < RANKED_BLOCK_FRAMES)) return record;
  const inputs = record.inputs.slice(0, RANKED_BLOCK_FRAMES);
  const next = { ...record, inflight: {
    offset: record.cursor, inputs, final: ended && inputs.length === record.inputs.length,
  } };
  savePendingRanked(storage, next);
  return next;
}

export function commitRankedSegment(storage, record, ack, status) {
  const flight = record.inflight;
  const end = flight && flight.offset + flight.inputs.length;
  // Un recibo idéntico acredita este bloque aunque otro dispositivo haya avanzado.
  // El checkpoint intermedio reconstruido solo recupera la interfaz local; los
  // bloques siguientes deben recibir sus propios recibos antes de descartarse.
  if (flight && !flight.final && status?.mode === record.mode && status.day === record.day
    && Number.isSafeInteger(status.offset) && status.offset > end
    && status.offset <= record.cursor + record.inputs.length
    && ((typeof status.checkpoint === 'string' && status.outcome === null)
      || (status.checkpoint === null && status.outcome && typeof status.outcome === 'object'))) {
    let checkpoint;
    try { checkpoint = replayRankedSegment(record.mode, record.config, flight.inputs, record.checkpoint, false).checkpoint; }
    catch { throw new Error('segment_conflict'); }
    status = { ...status, offset: end, checkpoint, outcome: null };
  }
  if (!flight || !ack || ack.mode !== record.mode || ack.day !== record.day
    || ack.offset !== flight.offset || ack.nextOffset !== end
    || ack.classification !== (flight.final ? 'server-replayed' : 'segment-verified')
    || !status || status.mode !== record.mode || status.day !== record.day || status.offset !== end
    || (flight.final
      ? status.checkpoint !== null || !validRankedLoot(status.outcome) || !validRankedLoot(ack.outcome)
        || JSON.stringify(status.outcome) !== JSON.stringify(ack.outcome) || record.inputs.length !== flight.inputs.length
      : typeof status.checkpoint !== 'string' || status.outcome !== null)) throw new Error('segment_conflict');
  const next = {
    ...record, cursor: end, checkpoint: status.checkpoint, inputs: record.inputs.slice(flight.inputs.length),
    inflight: null, result: flight.final ? ack : null,
  };
  savePendingRanked(storage, next);
  return next;
}

export function matchesRankedCheckpoint(record, status) {
  return Boolean(record?.protocol === 2 && !record.inflight && !record.result && status
    && status.mode === record.mode && status.day === record.day && status.offset === record.cursor
    && status.outcome === null && status.checkpoint === record.checkpoint);
}

export const rankedRecoveryReadInterrupted = error => error?.code === 'invalid_response'
  && error.status >= 500 && error.status < 600 && error.cause?.name === 'TypeError';

// Solo un reintento automático; si falla se conserva el pendiente para el usuario.
export async function readRankedRecovery(request, current) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!current()) throw new Error('session_changed');
    try { return await request(); }
    catch (error) {
      if (attempt || !rankedRecoveryReadInterrupted(error)) throw error;
    }
  }
}

// Un body interrumpido no demuestra conflicto: el servidor podría haber confirmado el bloque.
async function rankedSegmentResponse(request) {
  try { return await request(); }
  catch (error) {
    if (error?.code === 'invalid_response' && (error.cause?.name === 'TypeError'
      || (error.status >= 200 && error.status < 300 && error.cause?.name === 'SyntaxError'))) {
      throw Object.assign(new Error('network_error', { cause: error }), { status: error.status });
    }
    throw error;
  }
}

// Nunca sustituir el registro antiguo hasta que el acuse y el checkpoint estén guardados juntos.
export async function syncRankedSegment({ storage, owner, current, post, get }) {
  if (!current()) throw new Error('session_changed');
  let record;
  try { record = stageRankedSegment(storage, owner.record, owner.ended); }
  catch (cause) { throw new Error('ranked_storage_unavailable', { cause }); }
  owner.record = record;
  if (!record.inflight) return false;
  const flight = record.inflight;
  const ack = await rankedSegmentResponse(() => post(flight));
  if (!current()) throw new Error('session_changed');
  const status = await rankedSegmentResponse(get);
  if (!current()) throw new Error('session_changed');
  const latest = owner.record;
  let stored;
  try { stored = loadPendingRanked(storage, record.accountId); }
  catch (cause) { throw new Error('ranked_storage_unavailable', { cause }); }
  if (latest.runId !== record.runId || latest.accountId !== record.accountId
    || latest.cursor !== record.cursor || JSON.stringify(latest.inflight) !== JSON.stringify(flight)
    || JSON.stringify(stored) !== JSON.stringify(pendingRanked(latest, record.accountId))) {
    throw new Error('segment_conflict');
  }
  try { owner.record = commitRankedSegment(storage, latest, ack, status); }
  catch (cause) {
    if (cause.message === 'segment_conflict') throw cause;
    throw new Error('ranked_storage_unavailable', { cause });
  }
  return true;
}

export function loadPendingRanked(storage, accountId) {
  const raw = storage.getItem(pendingRankedKey(accountId));
  if (raw === null) return null;
  try { return pendingRanked(JSON.parse(raw), accountId); } catch { throw new Error('invalid_pending_replay'); }
}

export function clearPendingRanked(storage, accountId, runId) {
  const record = loadPendingRanked(storage, accountId);
  if (!record || record.runId !== runId) return false;
  storage.removeItem(pendingRankedKey(accountId));
  return true;
}

// Se confirma antes de abrir el diálogo: una recarga no vuelve a interrumpir
// el mismo descenso, y una cola antigua o ya avanzada nunca se modifica.
export function claimRankedTutorial(storage, record, fence) {
  try {
    if (!progressLeaseReady() || !storage || typeof fence !== 'string'
      || record?.protocol !== 2 || record.mode !== 'campaign' || record.tutorialFirst !== true
      || record.tutorialShown || !record.config || !Number.isSafeInteger(record.generation)
      || record.cursor !== 0 || record.inputs || record.inflight || record.result
      || progressResetFence(storage) !== fence || fence.endsWith(':pending')) return null;
    const reset = readProgressReset(storage);
    if (reset?.accountId === record.accountId && reset.generation !== null
      && reset.generation > record.generation) return null;
    if (JSON.stringify(loadPendingRanked(storage, record.accountId)) !== JSON.stringify(pendingRanked(record, record.accountId))) return null;
    const next = { ...record, tutorialShown: true };
    savePendingRanked(storage, next);
    return JSON.stringify(loadPendingRanked(storage, record.accountId)) === JSON.stringify(pendingRanked(next, record.accountId)) ? next : null;
  } catch { return null; }
}

export async function acquireRankedLock(locks, accountId) {
  if (!locks?.request) throw new Error('ranked_lock_unavailable');
  return new Promise((resolve, reject) => {
    let release;
    const held = new Promise(done => { release = done; });
    try {
      Promise.resolve(locks.request(pendingRankedKey(accountId), { ifAvailable: true }, async lock => {
        if (!lock) return resolve(null);
        resolve(release);
        await held;
      })).catch(reject);
    } catch (error) { reject(error); }
  });
}

// Se guarda el identificador antes de enviar el inicio: una respuesta perdida no consume otro intento.
export async function preparePendingRanked({ storage, locks, accountId, mode, newId, start, current, recoveryOnly = false, segmented = false, tutorialFirst = false }) {
  const release = await acquireRankedLock(locks, accountId);
  if (!release) throw new Error('ranked_in_other_tab');
  let record;
  try {
    if (!current()) throw new Error('session_changed');
    record = loadPendingRanked(storage, accountId);
    const resuming = Boolean(record);
    if (!record && recoveryOnly) { release(); return null; }
    if (!record) {
      record = segmented
        ? { protocol: 2, accountId, mode, runId: newId(), config: null, day: '', cursor: 0, checkpoint: null, inputs: '', inflight: null, result: null,
          ...(mode === 'campaign' && tutorialFirst === true ? { tutorialFirst: true } : {}) }
        : { accountId, mode, runId: newId(), config: null, day: '', replay: '' };
      savePendingRanked(storage, record);
    }
    if (record.mode !== mode) throw new Error('ranked_pending');
    if (segmented && record.protocol !== 2) throw new Error('replay_protocol_unavailable');
    if (!record.config || (record.protocol === 2 && record.generation === undefined)) {
      const ticket = await start(record.runId, { resume: resuming });
      if (!current()) throw new Error('session_changed');
      if (ticket.runId !== record.runId || ticket.mode !== mode) throw new Error('invalid_response');
      if (record.protocol === 2 && (!Number.isSafeInteger(ticket.generation) || ticket.generation < 0)) throw new Error('invalid_response');
      if (record.config && (record.day !== ticket.day || JSON.stringify(record.config) !== JSON.stringify(ticket.config))) {
        throw new Error('invalid_response');
      }
      record = { ...record, config: ticket.config, day: ticket.day,
        ...(record.protocol === 2 ? { generation: ticket.generation } : {}) };
      savePendingRanked(storage, record);
    }
    if (!current()) throw new Error('session_changed');
    return { record, release, fresh: !resuming };
  } catch (error) {
    // El servidor solo devuelve este conflicto tras comprobar que el ID no tiene ticket propio.
    if (current() && record && error?.status === 409
      && (error.code === 'run_invalidated' || (['daily_attempt_used', 'daily_locked'].includes(error.code) && !record.config))) {
      try { clearPendingRanked(storage, accountId, record.runId); } catch {}
    }
    release();
    throw error;
  }
}
// Índices de RELICS, sin repetidos ni basura.
const relicList = list => RELICS.flatMap((_, i) => (Array.isArray(list) && list.includes(i) ? [i] : []));

// Cada vuelta empieza con el equipo más alto y deja subirlo más.
export const startLevel = round => 5 * round;
export const levelCap = round => 15 + startLevel(round);
// Los niveles que se pierden al cerrar la vuelta: los de regalo con que empezó no cuentan, ni la pieza heredada.
export const lostLevels = ({ levels, round }, heir) =>
  Object.entries(levels).reduce((total, [id, level]) => total + (id === heir ? 0 : Math.max(0, level - startLevel(round))), 0);

// Los dones que se ofrecen al cerrar la vuelta. Salen solo de la vuelta y de los que ya se tienen,
// así que cancelar, recargar o seguir jugando no los cambia.
export function giftOffer({ gifts, round }) {
  const left = Object.keys(GIFTS).filter(id => !gifts.includes(id));
  return Array.from({ length: Math.min(3, left.length) }, (_, i) => left[(round + i) % left.length]);
}

export function parseSave(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { /* partida ilegible: se empieza de cero */ }
  data ??= {};
  const relics = relicList(data.relics);
  const complete = relics.length === RELICS.length;
  const sealed = complete && data.sealed === true;
  return {
    minerals: stock(data.minerals),
    discoveries: normalizeDiscoveries(data.discoveries, data.minerals),
    best: count(data.best),
    runs: count(data.runs), // descensos empezados
    relics,
    round: count(data.round), // vuelta en curso, 0 la primera
    seal: complete && !sealed && data.seal === true, // forjado y sin usar
    sealed, // puerta cerrada en esta vuelta
    gifts: complete ? Object.keys(GIFTS).filter(id => Array.isArray(data.gifts) && data.gifts.includes(id)) : [],
    lift: data.lift === true, // la última elección del montacargas
    heir: Object.hasOwn(UPGRADES, data.heir) ? data.heir : '', // la última pieza heredada
    open: data.open === true, // el Devorador ya cayó en esta vuelta
    slain: count(data.slain), // cuántas veces, contando todas las vueltas
    lastDay: validDay(data.lastDay),
    attempts: Object.hasOwn(data, 'attempts') ? Math.min(3, count(data.attempts)) : (validDay(data.lastDay) ? 1 : 0),
    // Reto diario: el último día empezado, la marca de ese día y la mejor de siempre.
    daily: { day: validDay(data.daily?.day), today: count(data.daily?.today), best: count(data.daily?.best) },
    last: { depth: count(data.last?.depth), minerals: stock(data.last?.minerals), relics: relicList(data.last?.relics) },
    // Por encima del tope se conserva; por debajo del inicial de su vuelta, sube hasta él.
    levels: Object.fromEntries(Object.keys(UPGRADES).map(id => [id, Math.max(count(data.levels?.[id]), startLevel(count(data.round)))])),
  };
}

// Solo se ofrece a una partida reconociblemente nueva, no a una antigua
// cuyo contador de descensos falte pero conserve otros indicios de progreso.
export function firstCampaignDescent(save) {
  if (!save || typeof save !== 'object' || save.runs !== 0) return false;
  try { return JSON.stringify(parseSave(JSON.stringify(save))) === JSON.stringify(parseSave(null)); }
  catch { return false; }
}

export function dayKey(date) {
  return date.toISOString().slice(0, 10);
}

export const seedFor = day => Number(day.replaceAll('-', ''));

export const canPlay = (save, day) => validDay(day) === day
  && (day > save.lastDay || (day === save.lastDay && (save.attempts ?? 1) < 3));

export function localCampaignRemaining(save, day) {
  if (validDay(day) !== day || !save || typeof save.lastDay !== 'string'
    || (save.lastDay && validDay(save.lastDay) !== save.lastDay)) return null;
  if (day > save.lastDay) return 3;
  if (day < save.lastDay) return 0;
  const attempts = save.attempts ?? 1;
  return Number.isSafeInteger(attempts) && attempts >= 0 ? Math.max(0, 3 - attempts) : null;
}

export function rankedCampaignRemaining(status, day, generation) {
  if (validDay(day) !== day || !Number.isSafeInteger(generation) || generation < 0
    || status?.mode !== 'campaign' || status.day !== day || status.generation !== generation
    || status.limit !== 3 || !Number.isSafeInteger(status.attempts) || status.attempts < 0
    || status.used !== (status.attempts >= 3)) return null;
  return Math.max(0, 3 - status.attempts);
}

export function matchesConfirmedCampaignStatus(status, current, day, generation) {
  return rankedCampaignRemaining(status, day, generation) !== null
    && current?.mode === 'campaign' && current.day === status.day && current.generation === status.generation
    && current.used === status.used
    && (current.attempts === undefined || current.attempts === status.attempts);
}

export const campaignRemainingText = (remaining, stale = false) =>
  Number.isSafeInteger(remaining) && remaining >= 0
    ? `${remaining} ${remaining === 1 ? 'descenso restante' : 'descensos restantes'}${stale ? '; dato desactualizado' : ''}` : '';

export const shouldPollCampaignCounter = ({
  apiConfigured, linkedAccount, rankedMode, campaignAvailable, foreground, menuVisible, busy, resetPending,
  counterRect, menuRect, viewport,
}) => Boolean(apiConfigured && linkedAccount && rankedMode && campaignAvailable
  && foreground && menuVisible && !busy && !resetPending && counterRect && menuRect && viewport
  && Math.min(counterRect.right, menuRect.right, viewport.width) > Math.max(counterRect.left, menuRect.left, 0)
  && Math.min(counterRect.bottom, menuRect.bottom, viewport.height) > Math.max(counterRect.top, menuRect.top, 0));

// Solo la ausencia de respuesta permite un descenso local; HTTP (aunque esté cerrado por ranked_disabled) no.
export function campaignStartPolicy({ apiConfigured, linkedAccount, error = null }) {
  if (!apiConfigured) return 'local';
  if (error?.code === 'network_error' && !error.status) return 'local';
  if (!linkedAccount) return !error || error.status > 0 ? 'require_account' : 'blocked';
  return error ? 'blocked' : 'ranked';
}

export function nextRunAt(save) {
  const [year, month, day] = save.lastDay.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1));
}

export function startRun(save, day, limited = true) {
  if (validDay(day) !== day) return false;
  if (limited && !canPlay(save, day)) return false;
  save.attempts = day === save.lastDay ? (save.attempts ?? 1) + 1 : 1;
  save.lastDay = day;
  save.runs++;
  save.last = { depth: 0, minerals: stock(), relics: [] };
  return true;
}

// El reto diario va aparte: su intento y sus marcas no tocan nada más de la partida.
export const dailySeed = day => seedFor(day) ^ 0x40000000; // nunca coincide con la de un descenso normal

export const canPlayDaily = (save, day) => validDay(day) === day && day > save.daily.day;

export const mergeDailyRunStatus = (previous, next) =>
  next?.mode === 'daily' && previous?.mode === 'daily' && previous.day === next.day && previous.used === true
    ? previous : next;
export const canStartRankedDaily = (save, status, day, busy = false) =>
  !busy && dailyUnlocked(save) && validDay(day) === day
    && status?.mode === 'daily' && status.day === day && status.used === false;

const rankedDailyKey = (accountId, generation) => `pozo.daily.${encodeURIComponent(accountId)}.${generation}`;
export function loadRankedDailyMarks(storage, accountId, generation) {
  const empty = { day: '', today: 0, best: 0 };
  if (!storage || typeof accountId !== 'string' || !accountId || !Number.isSafeInteger(generation) || generation < 0) return empty;
  try {
    const data = JSON.parse(storage.getItem(rankedDailyKey(accountId, generation)));
    if (!data || typeof data !== 'object') return empty;
    return { day: validDay(data.day), today: count(data.today), best: count(data.best) };
  } catch { return empty; }
}

// Solo se llama tras confirmar el resultado y la generación con el servidor.
export function recordRankedDailyMark(storage, { accountId, generation, day, depth, fence }) {
  if (!progressLeaseReady() || !storage || typeof accountId !== 'string' || !accountId
    || !Number.isSafeInteger(generation) || generation < 0 || validDay(day) !== day
    || !Number.isSafeInteger(depth) || depth < 0 || typeof fence !== 'string') throw new Error('invalid_daily_mark');
  const reset = readProgressReset(storage);
  if (progressResetFence(storage) !== fence || reset?.phase === 'pending'
    || (reset?.accountId === accountId && reset.generation !== null && reset.generation > generation)) {
    throw new Error('session_changed');
  }
  const daily = loadRankedDailyMarks(storage, accountId, generation);
  daily.best = Math.max(daily.best, depth);
  if (day > daily.day) { daily.day = day; daily.today = depth; }
  else if (day === daily.day) daily.today = Math.max(daily.today, depth);
  storage.setItem(rankedDailyKey(accountId, generation), JSON.stringify(daily));
  return daily;
}

export const rankedReplayPending = run => Boolean(run && (run.awaitingCredential || run.submitted || (run.protocol === 2 && run.ended)));
// No autoriza envíos: solo identifica si se puede ofrecer recuperación para esta sesión.
export const rankedSessionMatches = (run, { session, token, activeSession, activeToken, accountId }) =>
  Boolean(token && session === activeSession && token === activeToken && run.session === session && run.accountId === accountId);
export function rankedVerificationNotice(run, reason, detail = '') {
  const pending = run.persisted ? 'El descenso sigue guardado y pendiente.'
    : 'El resultado sigue pendiente solo en memoria; al recargar o cerrar la página podrías perderlo.';
  if (reason === 'campaign') return `Descenso verificado (${run.confirmedResult.outcome.depth} m), pero no se pudo actualizar la progresión: ${detail} ${pending} Pulsa «Reintentar descenso pendiente».`;
  if (reason === 'session' || reason === 'campaign-session') {
    const result = run.confirmedResult ? `Descenso verificado (${run.confirmedResult.outcome.depth} m).`
      : 'No se pudo comprobar el descenso.';
    const update = reason === 'campaign-session' ? 'No se pudo actualizar la progresión:' : '';
    return `${result} ${pending} ${update} ${detail} No se pudo confirmar la llave de esta cuenta. Comprueba la llave y el acceso al almacenamiento antes de pulsar «Reintentar descenso pendiente».`;
  }
  return reason === 'credential' || reason === 'campaign-credential'
    ? `${run.confirmedResult ? `Descenso verificado (${run.confirmedResult.outcome.depth} m). ` : ''}${reason === 'campaign-credential' ? 'No se pudo actualizar la progresión. ' : ''}${pending} ${detail} Confirma de nuevo la cuenta del descenso.${detail ? ' Pulsa «Reintentar descenso pendiente» para confirmarla.' : ''}`
    : `No se pudo verificar el descenso. ${pending} ${detail} Pulsa «Reintentar descenso pendiente».`;
}

export const canStartDaily = (save, day, { limited = true, gameActive = false, onlineStartPending = false, rankedRun = false, rankedRunPending = false } = {}) =>
  dailyUnlocked(save) && !gameActive && !onlineStartPending && (!rankedRun || rankedRunPending) && (!limited || canPlayDaily(save, day));

export function startDaily(save, day, limited = true) {
  if (!dailyUnlocked(save) || validDay(day) !== day) return false;
  if (limited && !canPlayDaily(save, day)) return false;
  if (day !== save.daily.day) Object.assign(save.daily, { day, today: 0 });
  return true;
}

// `day` es el día en que empezó: si ya hay un reto de otro día, solo puede mejorar la marca de siempre.
export function recordDaily(save, day, depth) {
  if (validDay(day) !== day) return;
  depth = count(depth);
  save.daily.best = Math.max(save.daily.best, depth);
  if (day === save.daily.day) save.daily.today = Math.max(save.daily.today, depth);
}

// La marca de la tarjeta. `late` es el día de un reto que se acaba de terminar pasada la medianoche.
// Con límite, un día guardado posterior a hoy (la fecha ha retrocedido) bloquea el botón: se enseña su marca.
export function shownMark(save, today, { limited = true, late = '' } = {}) {
  const { day, today: depth } = save.daily;
  if (day === today) return { label: 'Reto de hoy', depth };
  if (day && (day === late || (limited && day > today))) return { label: 'Último reto', depth };
  return { label: 'Reto de hoy', depth: null };
}

// `round` es la vuelta en la que empezó el descenso: si ya se ha reiniciado, sus minerales no entran.
// Devuelve si esta victoria ha sellado la puerta.
export function recordRun(save, gained, collected, depth, relics = [], { round = save.round, won = false, slain = false } = {}) {
  save.relics = relicList([...save.relics, ...relics]);
  save.best = Math.max(save.best, depth);
  if (round !== save.round) return false;
  save.discoveries = mergeDiscoveries(save.discoveries, normalizeDiscoveries(null, gained), normalizeDiscoveries(null, collected));
  gained.forEach((n, i) => { save.minerals[i] += n; });
  save.last = { depth, minerals: [...collected], relics: relicList(relics) };
  if (slain && !save.open) {
    save.open = true;
    save.slain++;
  }
  if (!won || !save.seal) return false;
  save.seal = false;
  save.sealed = true;
  return true;
}

// Un resultado tardío suma sus recompensas sin sustituir el último descenso posterior.
export function recordRankedRun(save, day, outcome, round) {
  const previousDay = save.lastDay;
  const previousLast = save.last;
  save.runs++;
  save.lastDay = previousDay > day ? previousDay : day;
  recordRun(save, outcome.minerals, outcome.minerals, outcome.depth, outcome.relics, {
    round, won: outcome.won, slain: outcome.bossSlain,
  });
  if (previousDay > day) save.last = previousLast;
}

export const completedRounds = save => save.round + (save.sealed ? 1 : 0);
// Rayas del casco: una por descenso y otra al sellar la puerta.
export const helmetMarks = save => save.runs + completedRounds(save);

// Lo que falte de cualquier mineral lo pone la materia oscura.
export function priceParts(save, price) {
  let left = save.minerals[WILD];
  return price.map(([mineral, amount]) => {
    const short = Math.max(0, amount - save.minerals[mineral]);
    const wild = Math.min(short, left);
    left -= wild;
    return { mineral, amount, wild, missing: short - wild };
  });
}
export const affordable = (save, price) => priceParts(save, price).every(part => !part.missing);
function pay(save, price) {
  for (const { mineral, amount, wild } of priceParts(save, price)) {
    save.minerals[mineral] -= amount - wild;
    save.minerals[WILD] -= wild;
  }
}

export const SEAL_PRICE = [100, 80, 70, 60, 50, 40, 30].map((amount, i) => [i, amount]);

export function forgeSeal(save) {
  if (save.relics.length < RELICS.length || save.seal || save.sealed || !affordable(save, SEAL_PRICE)) return false;
  pay(save, SEAL_PRICE);
  save.seal = true;
  return true;
}

// `round` es la vuelta que se veía al confirmar: una confirmación vieja de otra pestaña no reinicia.
// `gift` es el don elegido (obligatorio si se ofrece alguno) y `heir`, la pieza que hereda su nivel.
export function newRound(save, round, gift, heir) {
  if (!save.sealed || save.round !== round) return false;
  const offer = giftOffer(save);
  if (offer.length && !offer.includes(gift)) return false;
  const gifts = offer.length ? [...save.gifts, gift] : save.gifts;
  const inherits = gifts.includes('heir');
  if (inherits && !Object.hasOwn(UPGRADES, heir)) return false;
  const levels = parseSave(JSON.stringify({ round: round + 1 })).levels;
  if (inherits) {
    levels[heir] = Math.max(levels[heir], save.levels[heir]);
    save.heir = heir;
  }
  Object.assign(save, { gifts, levels, round: round + 1, sealed: false, open: false, minerals: stock() });
  return true;
}

export function buy(save, id) {
  const price = cost(id, save.levels[id]);
  if (save.levels[id] >= levelCap(save.round) || !affordable(save, price)) return false;
  pay(save, price);
  save.levels[id]++;
  return true;
}

let memory = null;
let seen; // lo último leído o escrito en el navegador
export let storageOk = true;

export function load() {
  let text;
  try { text = localStorage.getItem(KEY); } catch {
    storageOk = false;
    return parseSave(memory);
  }
  // Si no se pudo guardar manda la memoria, salvo que otra pestaña haya escrito después.
  if (!storageOk && memory !== null && (text === null || text === seen)) return parseSave(memory);
  seen = text;
  storageOk = true;
  return parseSave(text);
}

export function snapshot() {
  const save = load();
  let text;
  try { text = localStorage.getItem(KEY); } catch {
    return { save, exists: memory !== null, persistent: false };
  }
  if (!storageOk && memory !== null && (text === null || text === seen)) {
    return { save: parseSave(memory), exists: true, persistent: false };
  }
  seen = text;
  storageOk = true;
  return { save: parseSave(text), exists: text !== null, persistent: true };
}

// Relee antes de cambiar para no pisar lo guardado desde otra pestaña.
export function update(change, expectedFence) {
  if (leaseRequired && !leaseHeld) return false;
  try {
    if (readProgressReset(localStorage)?.phase === 'pending') return false;
    if (expectedFence !== undefined && progressResetFence(localStorage) !== expectedFence) return false;
  } catch (error) {
    if (expectedFence !== undefined || error?.message === 'invalid_progress_reset') return false;
  }
  const save = load();
  const result = change(save);
  memory = JSON.stringify(save);
  try { localStorage.setItem(KEY, memory); seen = memory; storageOk = true; } catch { storageOk = false; }
  return result;
}
