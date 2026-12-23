import { UPGRADES, STOCK, WILD, cost } from './game.js';
import { RELICS } from './lore.js';

const KEY = 'pozo';
const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const stock = list => STOCK.map((_, i) => count(list?.[i]));
// Índices de RELICS, sin repetidos ni basura.
const relicList = list => RELICS.flatMap((_, i) => (Array.isArray(list) && list.includes(i) ? [i] : []));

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
    open: data.open === true, // el Devorador ya cayó en esta vuelta
    slain: count(data.slain), // cuántas veces, contando todas las vueltas
    lastDay: typeof data.lastDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.lastDay) ? data.lastDay : '',
    last: { depth: count(data.last?.depth), minerals: stock(data.last?.minerals), relics: relicList(data.last?.relics) },
    levels: Object.fromEntries(Object.keys(UPGRADES).map(id => [id, count(data.levels?.[id])])),
  };
}

export function dayKey(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const seedFor = day => Number(day.replaceAll('-', ''));

export const canPlay = (save, day) => day > save.lastDay;

export function nextRunAt(save) {
  const [year, month, day] = save.lastDay.split('-').map(Number);
  return new Date(year, month - 1, day + 1);
}

export function startRun(save, day, limited = true) {
  if (limited && !canPlay(save, day)) return false;
  save.lastDay = day;
  save.runs++;
  save.last = { depth: 0, minerals: stock(), relics: [] };
  return true;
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
export function newRound(save, round) {
  if (!save.sealed || save.round !== round) return false;
  save.round++;
  save.sealed = save.open = false;
  save.minerals = stock();
  save.levels = parseSave(null).levels;
  return true;
}

export function buy(save, id) {
  const price = cost(id, save.levels[id]);
  if (!affordable(save, price)) return false;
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

// Relee antes de cambiar para no pisar lo guardado desde otra pestaña.
export function update(change) {
  const save = load();
  const result = change(save);
  memory = JSON.stringify(save);
  try { localStorage.setItem(KEY, memory); seen = memory; storageOk = true; } catch { storageOk = false; }
  return result;
}
