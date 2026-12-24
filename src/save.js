import { UPGRADES, GIFTS, STOCK, WILD, cost } from './game.js';
import { RELICS } from './lore.js';

const KEY = 'pozo';
const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
export const utcDayKey = (date = new Date()) => date.toISOString().slice(0, 10);
export const campaignRunUsed = (status, today = utcDayKey()) =>
  status?.mode === 'campaign' && status.day === today && status.used === true;
// Un intento confirmado no puede deshacerse por una consulta anterior del mismo día.
export const mergeCampaignRunStatus = (previous, next) =>
  next?.mode === 'campaign' && campaignRunUsed(previous, next.day) ? previous : next;
const stock = list => STOCK.map((_, i) => count(list?.[i]));
const validDay = v => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return '';
  const date = new Date(`${v}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === v ? v : '';
};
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
    // Reto diario: el último día empezado, la marca de ese día y la mejor de siempre.
    daily: { day: validDay(data.daily?.day), today: count(data.daily?.today), best: count(data.daily?.best) },
    last: { depth: count(data.last?.depth), minerals: stock(data.last?.minerals), relics: relicList(data.last?.relics) },
    // Por encima del tope se conserva; por debajo del inicial de su vuelta, sube hasta él.
    levels: Object.fromEntries(Object.keys(UPGRADES).map(id => [id, Math.max(count(data.levels?.[id]), startLevel(count(data.round)))])),
  };
}

export function dayKey(date) {
  return date.toISOString().slice(0, 10);
}

export const seedFor = day => Number(day.replaceAll('-', ''));

export const canPlay = (save, day) => validDay(day) === day && day > save.lastDay;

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
  save.lastDay = day;
  save.runs++;
  save.last = { depth: 0, minerals: stock(), relics: [] };
  return true;
}

// El reto diario va aparte: su intento y sus marcas no tocan nada más de la partida.
export const dailySeed = day => seedFor(day) ^ 0x40000000; // nunca coincide con la de un descenso normal

export const canPlayDaily = (save, day) => validDay(day) === day && day > save.daily.day;

export const rankedReplayPending = run => Boolean(run && (run.awaitingCredential || run.submitted));

export const canStartDaily = (save, day, { limited = true, gameActive = false, onlineStartPending = false, rankedRun = false, rankedRunPending = false } = {}) =>
  !gameActive && !onlineStartPending && (!rankedRun || rankedRunPending) && (!limited || canPlayDaily(save, day));

export function startDaily(save, day, limited = true) {
  if (validDay(day) !== day) return false;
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
export function update(change) {
  const save = load();
  const result = change(save);
  memory = JSON.stringify(save);
  try { localStorage.setItem(KEY, memory); seen = memory; storageOk = true; } catch { storageOk = false; }
  return result;
}
