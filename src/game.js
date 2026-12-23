import { RELICS } from './lore.js';

export const TILE = 40;
export const COLS = 9;
export const WIDTH = TILE * COLS;
export const STEP = 1 / 60;
export const HALF_W = 10;
export const HALF_H = 14;
export const ENEMY_R = 12;

const GRAVITY = 700;
const MAX_FALL = 320;
const WALK = 130;
const JET_ACCEL = 1500;
const MAX_RISE = 170;
const BOUNCE = 240;
const INVULNERABLE = 1.2;
const METERS_PER_TILE = 2;

// Dónde empieza cada zona, en metros. El dibujo (src/art.js) usa estos mismos límites.
export const ZONES = [0, 80, 200, 350, 500];
const HELL_SPAN = 100; // tramo del Infierno donde puede estar su reliquia

export const DOOR = 700; // metros; la puerta solo existe si se lleva el sello
const DOOR_ROW = DOOR / METERS_PER_TILE;
const RICHES = 0.25; // por vuelta: más mineral

// Ventaja de cada zona al completar sus tres reliquias, en el orden de ZONES.
export const PERKS = [
  '+5 s de aire',
  'El primer golpe de cada descenso no quita aire',
  'Vencer a un enemigo da el doble de aire',
  'Las vetas brillan un poco fuera del haz',
  'El traje aguanta 60 m más',
];
export const activePerks = found => ZONES.map((_, zone) => RELICS.every((r, i) => r.zone !== zone || found.includes(i)));
export const statBonus = found => {
  const perks = activePerks(found);
  return { tank: perks[0] ? 5 : 0, suit: perks[4] ? 60 : 0 };
};

export const UPGRADES = {
  pick: { name: 'Pico', weight: 1, value: l => 1.5 ** l, label: v => `Potencia ${v.toFixed(1)}` },
  jet: { name: 'Jetpack', weight: 1.2, value: l => 3 * 0.88 ** l, label: v => `Gasta ${v.toFixed(2)} de aire/s` },
  lamp: { name: 'Linterna', weight: 0.8, value: l => 80 + 30 * l, label: v => `Alcance ${(v / TILE * METERS_PER_TILE).toFixed(1)} m` },
  suit: { name: 'Traje', weight: 1.2, value: l => 80 + 60 * l, label: v => `Aguanta ${v} m` },
  tank: { name: 'Oxígeno', weight: 1, value: l => 40 + 10 * l, label: v => `${v} s de aire` },
  boots: { name: 'Botas', weight: 0.6, value: l => WALK + 90 * l / (l + 5), label: v => `Andas a ${(v / TILE * METERS_PER_TILE).toFixed(2)} m/s` },
  helmet: { name: 'Casco', weight: 0.6, value: l => 0.75 * l / (l + 4), label: v => `Golpes −${(100 * v).toFixed(0)} %` },
  basket: { name: 'Cesta', weight: 1, value: l => 0.8 * l / (l + 6), label: v => `${(100 * v).toFixed(0)} % de veta doble` },
};

// De peor a mejor: el orden es el de los tiers, los guardados y los iconos.
export const MINERALS = [
  { name: 'Cobre', from: 0 },
  { name: 'Hierro', from: 40 },
  { name: 'Plata', from: 100 },
  { name: 'Oro', from: 180 },
  { name: 'Amatista', from: 270 },
  { name: 'Obsidiana', from: 370 },
  { name: 'Rubí infernal', from: 500 },
];

const LEVELS_PER_TIER = 2;
const RARITY = 1.6; // cuánto más sale cada mineral que el anterior, donde ya aparecen ambos

// Precio como pares [mineral, cantidad]. El último tier no se acaba: solo crecen sus cantidades.
export function cost(id, level) {
  const tier = Math.min(MINERALS.length - 1, Math.floor(level / LEVELS_PER_TIER));
  const amount = units => Math.max(1, Math.round(UPGRADES[id].weight * units));
  return tier ? [[tier, amount(1.5 * level - 1)], [tier - 1, amount(2 * level - 1)]] : [[0, amount(2 + 2 * level)]];
}

const newestAt = depth => MINERALS.findLastIndex(m => depth >= m.from);

function pickMineral(depth, chance) {
  const newest = newestAt(depth);
  let left = chance * (RARITY ** (newest + 1) - 1) / (RARITY - 1);
  let i = 0;
  while (i < newest && (left -= RARITY ** i) >= 0) i++;
  return i;
}

// Por debajo del infierno hay cada vez más vetas, sin llegar nunca al 50 %.
const oreChance = depth => {
  const below = Math.max(0, depth - MINERALS.at(-1).from);
  return 0.2 + 0.3 * below / (below + 500);
};

function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// En cada zona, la siguiente reliquia sin encontrar: a qué profundidad y en qué hueco del suelo.
function hideRelics(seed, found) {
  const rng = mulberry32(seed ^ 0x5eed);
  return ZONES.flatMap((from, zone) => {
    // Se sortea siempre, para que lo encontrado en una zona no mueva las demás.
    const to = ZONES[zone + 1] ?? from + HELL_SPAN;
    const depth = Math.max(from, 10) + rng() * (to - 10 - Math.max(from, 10)); // margen: hay un piso cada 10 m o menos
    const spot = rng();
    const id = RELICS.findIndex((r, i) => r.zone === zone && !found.includes(i));
    return id < 0 ? [] : [{ id, depth, spot }];
  });
}

// `relics` son las reliquias (índices de RELICS) que ya se habían encontrado.
// `round` es la vuelta (0 la primera) y `seal`, si se lleva el sello.
export function createGame(seed, levels, relics = [], { round = 0, seal = false } = {}) {
  const bonus = statBonus(relics);
  const stats = Object.fromEntries(Object.keys(UPGRADES).map(id => [id, UPGRADES[id].value(levels[id]) + (bonus[id] ?? 0)]));
  const perks = activePerks(relics);
  return {
    stats,
    round, seal, won: false,
    // Multiplicadores de la vuelta. La dureza sube cada vez menos (nunca llega al doble) y el mineral no frena:
    // así las vueltas altas no se alargan.
    hard: 1 + round / (round + 3), yield: 1 + RICHES * round, carry: 0,
    veins: 0, doubles: 0, stomps: 0, // cuentas del descenso, para el sonido
    shield: perks[1], stompAir: perks[2] ? 4 : 2, glint: perks[3], // `glint` solo lo usa el dibujo
    rng: mulberry32(seed),
    luck: mulberry32(seed ^ 0xca57a), // aparte: la cesta no cambia cómo es el pozo
    x: WIDTH / 2, y: 0, vx: 0, vy: 0,
    grounded: false, jetting: false, mining: null, invulnerable: 0,
    oxygen: stats.tank,
    minerals: MINERALS.map(() => 0), depth: 0, over: false,
    hidden: hideRelics(seed, relics), relics: [], // por colocar y recogidas en este descenso
    rows: new Map(), enemies: [], nextRow: 5,
  };
}

export const depthAt = y => Math.max(0, Math.floor(y / TILE * METERS_PER_TILE));

// Cuánto se nota ya la puerta: de 0 (a 80 m o más, o sin sello) a 1 (al llegar). Lo usan la luz y el sonido.
export const doorNear = g => (g.seal ? Math.max(0, Math.min(1, (depthAt(g.y) - DOOR + 80) / 80)) : 0);

export const oxygenDrain = (depth, suit) => 1 + Math.max(0, depth - suit) / 50;

const tileAt = (g, x, y) => g.rows.get(Math.floor(y / TILE))?.[Math.floor(x / TILE)];

function generateFloor(g) {
  const { rng } = g;
  const row = g.nextRow;
  const depth = row * METERS_PER_TILE;
  if (g.seal && row === DOOR_ROW) {
    g.rows.set(row, Array.from({ length: COLS }, () => ({ ore: false, door: true })));
    g.nextRow = Infinity;
    return;
  }
  const gapSize = rng() < 0.5 ? 1 : 2;
  const gap = Math.floor(rng() * (COLS - gapSize + 1));
  const tiles = Array.from({ length: COLS }, (_, col) => {
    if (col >= gap && col < gap + gapSize) return null;
    if (rng() >= oreChance(depth)) return { ore: false };
    const mineral = pickMineral(depth, rng());
    return { ore: true, mineral, hp: 0.7 * 1.2 ** mineral * 1.005 ** depth * g.hard };
  });
  if (g.hidden.length && depth >= g.hidden[0].depth) {
    const { id, spot } = g.hidden.shift();
    const solid = tiles.flatMap((t, col) => (t ? [col] : []));
    tiles[solid[Math.floor(spot * solid.length)]] = { ore: false, relic: id, hp: 0.7 * 1.005 ** depth };
  }
  g.rows.set(row, tiles);

  const speed = Math.min(110, 30 + depth * 0.15);
  const dir = () => (rng() < 0.5 ? -1 : 1);
  if (depth > 10 && rng() < Math.min(0.9, 0.3 + depth / 400)) {
    const solid = tiles.flatMap((t, col) => (t ? [col] : []));
    const col = solid[Math.floor(rng() * solid.length)];
    g.enemies.push({ flies: false, x: (col + 0.5) * TILE, y: row * TILE - ENEMY_R, speed, dir: dir() });
  }
  if (depth > 40 && rng() < Math.min(0.7, depth / 500)) {
    g.enemies.push({ flies: true, x: TILE + rng() * (WIDTH - 2 * TILE), y: (row - 1.6) * TILE, speed: speed * 1.2, dir: dir() });
  }
  g.nextRow += 4 + Math.floor(rng() * 2);
  // El último piso antes de la puerta deja sitio para pasar.
  if (g.seal && row < DOOR_ROW && g.nextRow > DOOR_ROW - 3) g.nextRow = DOOR_ROW;
}

const collides = g =>
  [-HALF_W, HALF_W].some(dx => [-HALF_H, HALF_H].some(dy => tileAt(g, g.x + dx, g.y + dy)));

function movePlayer(g, dt) {
  const gap = 0.01;
  g.x = Math.min(WIDTH - HALF_W - gap, Math.max(HALF_W, g.x + g.vx * dt));
  if (collides(g)) {
    g.x = g.vx > 0
      ? Math.floor((g.x + HALF_W) / TILE) * TILE - HALF_W - gap
      : Math.ceil((g.x - HALF_W) / TILE) * TILE + HALF_W + gap;
  }
  g.y = Math.max(0, g.y + g.vy * dt);
  g.grounded = false;
  if (collides(g)) {
    g.grounded = g.vy > 0;
    g.y = g.vy > 0
      ? Math.floor((g.y + HALF_H) / TILE) * TILE - HALF_H - gap
      : Math.ceil((g.y - HALF_H) / TILE) * TILE + HALF_H + gap;
    g.vy = 0;
  }
}

// Suma `n` multiplicado por la vuelta; la fracción queda para la siguiente recogida.
function collect(g, mineral, n) {
  const total = n * g.yield + g.carry;
  g.minerals[mineral] += Math.floor(total);
  g.carry = total % 1;
}

function mine(g, dt) {
  const below = g.y + HALF_H + 1;
  const tile = g.grounded ? tileAt(g, g.x, below) : null;
  g.mining = tile?.ore || tile?.relic !== undefined ? tile : null;
  if (!g.mining) return;
  tile.hp -= g.stats.pick * dt;
  if (tile.hp <= 0) {
    if (tile.ore) {
      const double = g.luck() < g.stats.basket;
      collect(g, tile.mineral, double ? 2 : 1);
      g.veins++;
      if (double) g.doubles++;
    } else g.relics.push(tile.relic);
    g.rows.get(Math.floor(below / TILE))[Math.floor(g.x / TILE)] = null;
    g.mining = null;
  }
}

function moveEnemy(g, e, dt) {
  if (!e.flies && !tileAt(g, e.x, e.y + ENEMY_R + 1)) {
    e.y += MAX_FALL * dt;
    const below = e.y + ENEMY_R + 1;
    if (tileAt(g, e.x, below)) e.y = Math.floor(below / TILE) * TILE - ENEMY_R;
    return;
  }
  const ahead = e.x + e.dir * (ENEMY_R + e.speed * dt);
  const blocked = ahead < 0 || ahead >= WIDTH || (!e.flies && !tileAt(g, ahead, e.y + ENEMY_R + 1));
  if (blocked) e.dir = -e.dir;
  else e.x += e.dir * e.speed * dt;
}

function touchEnemies(g, feetBefore, falling) {
  g.enemies = g.enemies.filter(e => {
    if (Math.abs(e.x - g.x) > ENEMY_R + HALF_W || Math.abs(e.y - g.y) > ENEMY_R + HALF_H) return true;
    if (falling && feetBefore <= e.y) {
      g.vy = -BOUNCE;
      collect(g, newestAt(depthAt(e.y)), 1);
      g.stomps++;
      g.oxygen = Math.min(g.stats.tank, g.oxygen + g.stompAir);
      return false;
    }
    if (g.invulnerable <= 0) {
      if (g.shield) g.shield = false;
      else g.oxygen -= (5 + g.depth / 50) * (1 - g.stats.helmet) * g.hard;
      g.invulnerable = INVULNERABLE;
      g.vy = -BOUNCE / 2;
    }
    return true;
  });
}

export function step(g, input, viewHeight = 800) {
  if (g.over) return;
  const dt = STEP;
  while (g.nextRow * TILE < g.y + viewHeight + 6 * TILE) generateFloor(g);

  g.vx = g.stats.boots * ((input.right ? 1 : 0) - (input.left ? 1 : 0));
  g.vy = Math.min(MAX_FALL, g.vy + GRAVITY * dt);
  g.jetting = Boolean(input.jet);
  if (g.jetting && g.vy > -MAX_RISE) g.vy = Math.max(-MAX_RISE, g.vy - JET_ACCEL * dt);

  const feetBefore = g.y + HALF_H;
  const falling = g.vy > 0 && !g.grounded;
  movePlayer(g, dt);

  mine(g, dt);
  for (const e of g.enemies) moveEnemy(g, e, dt);
  g.invulnerable -= dt;
  touchEnemies(g, feetBefore, falling);

  g.depth = Math.max(g.depth, depthAt(g.y));
  // Antes que el aire: en el mismo paso, llegar a la puerta gana a quedarse sin él.
  if (g.grounded && tileAt(g, g.x, g.y + HALF_H + 1)?.door) {
    g.won = g.over = true;
    g.depth = DOOR;
    g.oxygen = Math.max(0, g.oxygen);
    return;
  }
  g.oxygen -= (oxygenDrain(depthAt(g.y), g.stats.suit) * g.hard + (g.jetting ? g.stats.jet : 0)) * dt;
  if (g.oxygen <= 0) {
    g.oxygen = 0;
    g.over = true;
  }

  const top = g.y - viewHeight;
  g.enemies = g.enemies.filter(e => e.y > top);
  for (const row of g.rows.keys()) if (row * TILE < top) g.rows.delete(row);
}
