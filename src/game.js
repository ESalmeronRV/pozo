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
export const ZONES = [0, 80, 200, 350, 500, 700, 1000];
export const RELICS_END = 600; // la del Infierno está antes; en The Void no hay

// The Void: vetas dobles, enemigos con coraza y un pozo sin paredes.
export const VOID = ZONES[5];
export const inVoid = depth => depth >= VOID;
const VOID_ORE = 0.2; // probabilidad de veta que se suma
const STUN = 1; // segundos sin moverse ni herir tras perder la coraza: da para rebotar y volver a caerle encima

// El Horizonte: detrás del Devorador, sin fondo. Cada vez más de todo, comodines y agujeros negros.
export const HORIZON = ZONES[6];
const BOSS_ROW = HORIZON / METERS_PER_TILE; // el piso que guarda
const RICHER_EVERY = 250; // metros por cada unidad más en cada veta
const WILD_CHANCE = 0.15; // vetas que son de materia oscura
const HOLE_CHANCE = 0.35; // por piso
export const HOLE_REACH = 100;
const HOLE_CORE = 18;
const HOLE_PULL = 130;
const HOLE_JUMP = 15; // casillas que se bajan de golpe

// El Devorador: se le vence cayendo encima, una vez por anillo.
export const BOSS_R = 36;
export const BOSS_HITS = 5;
const HOVER = 170; // a qué altura flota
const BOUNTY = 10; // de cada mineral, al vencerlo
// Cuánto dura cada estado y cuál le sigue. Lanzarse y subir acaban al llegar.
const BOSS_TURNS = {
  wake: [1.2, 'drift'], drift: [2.6, 'pull'], pull: [1.7, 'aim'], aim: [0.8, 'slam'], rest: [1.6, 'rise'], hurt: [1.1, 'rise'],
};

// La puerta está en la sala del Devorador y solo existe si se lleva el sello.
export const DOOR = HORIZON;
// Quieto este tiempo encima: quien cae en ella o la cruza andando no entra sin querer.
export const DOOR_HOLD = 1;
const RICHES = 0.25; // por vuelta: más mineral
export const roundYield = round => 1 + RICHES * round;

// Con el sello y sin jefe, el piso de su sala: abierto por el lado de `x` y con la puerta en el otro.
const lairFloor = x => Array.from({ length: COLS }, (_, col) =>
  ((x < WIDTH / 2 ? col <= COLS >> 1 : col >= COLS >> 1) ? null : { ore: false, door: true }));

// Ventaja de cada zona al completar sus tres reliquias, en el orden de ZONES.
export const PERKS = [
  '+5 s de aire',
  'El primer golpe de cada descenso no quita aire',
  'Vencer a un enemigo da el doble de aire',
  'Las vetas brillan un poco fuera del haz',
  'El traje aguanta 60 m más',
];
export const activePerks = found => PERKS.map((_, zone) => RELICS.every((r, i) => r.zone !== zone || found.includes(i)));
export const statBonus = found => {
  const perks = activePerks(found);
  return { tank: perks[0] ? 5 : 0, suit: perks[4] ? 60 : 0 };
};

// Dones: uno permanente al empezar cada vuelta. La partida guarda sus claves.
export const GIFTS = {
  breath: { name: 'Segundo aliento', text: 'Una vez por descenso, al quedarte sin aire recuperas un 20 % del depósito.' },
  breaker: { name: 'Rompecorazas', text: 'Los enemigos con coraza caen a la primera. El Devorador no cambia.' },
  anchor: { name: 'Ancla', text: 'Los agujeros negros no te arrastran y, si caes en uno, bajas 60 m en vez de 30. El Devorador sí atrae.' },
  lift: { name: 'Montacargas', text: 'Puedes empezar el descenso a 200 m, con el aire lleno.' },
  heir: { name: 'Herencia', text: 'Al empezar otra vuelta, una pieza del equipo que elijas conserva su nivel.' },
};
const BREATH = 0.2; // del depósito
export const LIFT_DEPTH = ZONES[2];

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

// La materia oscura no tiene tier: suple a cualquier mineral que falte. Va la última en todas las cuentas.
export const WILD = MINERALS.length;
export const STOCK = [...MINERALS, { name: 'Materia oscura' }];

// Índices de los siete minerales, con la materia oscura por separado.
export function normalizeDiscoveries(history, stock) {
  const found = Array.isArray(history?.minerals) ? history.minerals : [];
  const counts = Array.isArray(stock) ? stock : [];
  const positive = i => Number.isSafeInteger(counts[i]) && counts[i] > 0;
  return {
    minerals: MINERALS.flatMap((_, i) => found.includes(i) || positive(i) ? [i] : []),
    wild: history?.wild === true || positive(WILD),
  };
}

export function mergeDiscoveries(...histories) {
  const normalized = histories.map(history => normalizeDiscoveries(history));
  return {
    minerals: MINERALS.flatMap((_, i) => normalized.some(history => history.minerals.includes(i)) ? [i] : []),
    wild: normalized.some(history => history.wild),
  };
}

export const dailyUnlocked = save =>
  save?.sealed === true || (Number.isSafeInteger(save?.round) && save.round > 0);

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

// Desde el Infierno hay cada vez más vetas, sin llegar nunca al 50 % (70 % en The Void).
const oreChance = depth => {
  const below = Math.max(0, depth - MINERALS.at(-1).from);
  return 0.2 + 0.3 * below / (below + 500) + (inVoid(depth) ? VOID_ORE : 0);
};

function mulberry32(seed) {
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  random.state = () => seed;
  return random;
}

// En cada zona, la siguiente reliquia sin encontrar: a qué profundidad y en qué hueco del suelo.
function hideRelics(seed, found) {
  const rng = mulberry32(seed ^ 0x5eed);
  return PERKS.flatMap((_, zone) => {
    const from = ZONES[zone];
    // Se sortea siempre, para que lo encontrado en una zona no mueva las demás.
    const to = Math.min(ZONES[zone + 1], RELICS_END);
    const depth = Math.max(from, 10) + rng() * (to - 10 - Math.max(from, 10)); // margen: hay un piso cada 10 m o menos
    const spot = rng();
    const id = RELICS.findIndex((r, i) => r.zone === zone && !found.includes(i));
    return id < 0 ? [] : [{ id, depth, spot }];
  });
}

// `relics` son las reliquias (índices de RELICS) que ya se habían encontrado.
// `round` es la vuelta (0 la primera); `seal`, si se lleva el sello; `open`, si el Devorador ya cayó en esta vuelta.
// `gifts` son los dones que se tienen; `lift`, si en este descenso se usa el montacargas.
export function createGame(seed, levels, relics = [], { round = 0, seal = false, open = false, gifts = [], lift = false } = {}) {
  const bonus = statBonus(relics);
  const stats = Object.fromEntries(Object.keys(UPGRADES).map(id => [id, UPGRADES[id].value(levels[id]) + (bonus[id] ?? 0)]));
  const perks = activePerks(relics);
  const from = lift && gifts.includes('lift') ? LIFT_DEPTH : 0;
  const top = from / METERS_PER_TILE; // piso desde el que se cae
  return {
    stats,
    round, seal, open, won: false,
    boss: null, bossDown: null, // el Devorador, y dónde cayó si ha sido en este descenso
    holes: [], jumps: 0, drag: 0, // agujeros negros, saltos dados y cuánto arrastran de lado
    // Multiplicadores de la vuelta. La dureza sube cada vez menos (nunca llega al doble) y el mineral no frena:
    // así las vueltas altas no se alargan.
    hard: 1 + round / (round + 3), yield: roundYield(round), carry: 0,
    doorHold: 0, gapX: 0, // cuánto lleva quieto en la puerta y por dónde se pasa el último piso
    veins: 0, doubles: 0, stomps: 0, cracks: 0, warps: 0, // cuentas del descenso, para el sonido y el dibujo
    shield: perks[1], stompAir: perks[2] ? 4 : 2, glint: perks[3], // `glint` solo lo usa el dibujo
    rng: mulberry32(seed),
    luck: mulberry32(seed ^ 0xca57a), // aparte: la cesta no cambia cómo es el pozo
    x: WIDTH / 2, y: top * TILE, vx: 0, vy: 0,
    grounded: false, jetting: false, mining: null, invulnerable: 0,
    oxygen: stats.tank,
    breath: gifts.includes('breath'), // queda por gastar en este descenso
    breaker: gifts.includes('breaker'), anchor: gifts.includes('anchor'),
    minerals: STOCK.map(() => 0), depth: from, over: false,
    hidden: hideRelics(seed, relics), relics: [], // por colocar y recogidas en este descenso
    rows: new Map(), enemies: [], nextRow: top + 5,
  };
}

// Reto diario: mismo equipo para todos, sin nada de la partida del jugador y con el paso de HORIZON abierto.
export const DAILY_LEVEL = 10;
// Los enemigos se mueven desde que se genera su piso: en el reto se genera con la misma antelación
// en todas las pantallas, o cada una tendría un pozo distinto. Cubre pantallas muy altas.
const DAILY_VIEW = 2000;
// La simulación clasificada no depende de la altura visible de cada cliente.
export const RANKED_VIEW = DAILY_VIEW;
export function createDaily(seed) {
  const levels = Object.fromEntries(Object.keys(UPGRADES).map(id => [id, DAILY_LEVEL]));
  const g = createGame(seed, levels, [], { open: true });
  g.hidden = []; // sin reliquias
  g.daily = true;
  return g;
}

export const depthAt = y => Math.max(0, Math.floor(y / TILE * METERS_PER_TILE));

// Cuánto se nota la puerta: de 0 (a 80 m o más) a 1 (a su altura). Lo usan la luz y el sonido.
// Sin sello no hay, y mientras viva el Devorador todavía no ha aparecido.
export const doorNear = g => (g.seal && (g.open || g.bossDown) ? Math.max(0, 1 - Math.abs(depthAt(g.y) - DOOR) / 80) : 0);

export const oxygenDrain = (depth, suit) => 1 + Math.max(0, depth - suit) / 50;

const tileAt = (g, x, y) => g.rows.get(Math.floor(y / TILE))?.[Math.floor(x / TILE)];

function generateFloor(g) {
  const { rng } = g;
  const row = g.nextRow;
  const depth = row * METERS_PER_TILE;
  if (row === BOSS_ROW && (g.seal || !g.open)) {
    if (g.open) g.rows.set(row, lairFloor(g.gapX)); // cayendo recto desde el último piso no se toca la puerta
    else {
      g.rows.set(row, Array.from({ length: COLS }, () => ({ ore: false, gate: true })));
      g.boss = { x: WIDTH / 2, y: row * TILE - HOVER, hits: BOSS_HITS, state: 'sleep', t: 0, dir: 1 };
    }
    g.nextRow += 5;
    return;
  }
  const beyond = depth - HORIZON;
  const gapSize = rng() < 0.5 ? 1 : 2;
  const gap = Math.floor(rng() * (COLS - gapSize + 1));
  const tiles = Array.from({ length: COLS }, (_, col) => {
    if (col >= gap && col < gap + gapSize) return null;
    if (rng() >= oreChance(depth)) return { ore: false };
    const mineral = beyond >= 0 && rng() < WILD_CHANCE ? WILD : pickMineral(depth, rng());
    return { ore: true, mineral, hp: 0.7 * 1.2 ** mineral * 1.005 ** depth * g.hard };
  });
  if (g.hidden.length && depth >= g.hidden[0].depth) {
    const { id, spot } = g.hidden.shift();
    const solid = tiles.flatMap((t, col) => (t ? [col] : []));
    tiles[solid[Math.floor(spot * solid.length)]] = { ore: false, relic: id, hp: 0.7 * 1.005 ** depth };
  }
  g.rows.set(row, tiles);
  g.gapX = (gap + gapSize / 2) * TILE;

  const armor = inVoid(depth);
  const speed = armor ? 150 + 80 * Math.max(0, beyond) / (Math.max(0, beyond) + 500) : Math.min(110, 30 + depth * 0.15);
  const dir = () => (rng() < 0.5 ? -1 : 1);
  if (depth > 10 && rng() < Math.min(0.9, 0.3 + depth / 400)) {
    const solid = tiles.flatMap((t, col) => (t ? [col] : []));
    const col = solid[Math.floor(rng() * solid.length)];
    g.enemies.push({ flies: false, x: (col + 0.5) * TILE, y: row * TILE - ENEMY_R, speed, dir: dir(), armor });
  }
  for (let i = armor ? 2 : 1; i; i--) {
    if (depth > 40 && rng() < Math.min(0.7, depth / 500)) {
      g.enemies.push({ flies: true, x: TILE + rng() * (WIDTH - 2 * TILE), y: (row - 0.6 - i) * TILE, speed: speed * 1.2, dir: dir(), armor });
    }
  }
  if (beyond > 16 && rng() < HOLE_CHANCE) g.holes.push({ x: TILE + rng() * (WIDTH - 2 * TILE), y: (row - 2) * TILE });
  g.nextRow += 4 + Math.floor(rng() * 2);
  // El Devorador necesita sitio; la puerta sola, solo para pasar.
  const room = !g.open ? 9 : g.seal ? 3 : 0;
  if (room && row < BOSS_ROW && g.nextRow > BOSS_ROW - room) g.nextRow = BOSS_ROW;
}

function collides(g) {
  const left = Math.floor((g.x - HALF_W) / TILE), right = Math.floor((g.x + HALF_W) / TILE);
  const top = g.rows.get(Math.floor((g.y - HALF_H) / TILE));
  const bottom = g.rows.get(Math.floor((g.y + HALF_H) / TILE));
  return Boolean(top?.[left] || bottom?.[left] || top?.[right] || bottom?.[right]);
}

function movePlayer(g, dt) {
  const gap = 0.01;
  const left = HALF_W, right = WIDTH - HALF_W - gap;
  const vx = g.vx + g.drag;
  const from = g.x, to = g.x + vx * dt;
  g.x = Math.min(right, Math.max(left, to));
  if (g.x !== to && inVoid(depthAt(g.y))) { // sin paredes: se sale por el otro lado, si cabe
    g.x = to < left ? right : left;
    if (collides(g)) g.x = from;
    else g.warps++;
  }
  if (collides(g)) {
    g.x = vx > 0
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

const richness = depth => (depth >= HORIZON ? 3 + Math.floor((depth - HORIZON) / RICHER_EVERY) : inVoid(depth) ? 2 : 1);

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
      collect(g, tile.mineral, (double ? 2 : 1) * richness(below / TILE * METERS_PER_TILE));
      g.veins++;
      if (double) g.doubles++;
    } else g.relics.push(tile.relic);
    g.rows.get(Math.floor(below / TILE))[Math.floor(g.x / TILE)] = null;
    g.mining = null;
  }
}

function moveEnemy(g, e, dt) {
  if (e.stun > 0) {
    e.stun -= dt;
    return;
  }
  // El suelo no cambia entre comprobar los pies y el borde hacia el que anda.
  const ground = e.flies ? null : g.rows.get(Math.floor((e.y + ENEMY_R + 1) / TILE));
  if (!e.flies && !ground?.[Math.floor(e.x / TILE)]) {
    e.y += MAX_FALL * dt;
    const below = e.y + ENEMY_R + 1;
    if (tileAt(g, e.x, below)) e.y = Math.floor(below / TILE) * TILE - ENEMY_R;
    return;
  }
  const ahead = e.x + e.dir * (ENEMY_R + e.speed * dt);
  const blocked = ahead < 0 || ahead >= WIDTH || (!e.flies && !ground?.[Math.floor(ahead / TILE)]);
  if (blocked) e.dir = -e.dir;
  else e.x += e.dir * e.speed * dt;
}

// Un golpe recibido a la altura `y`.
function hurt(g, y) {
  if (g.invulnerable > 0) return;
  if (g.shield) g.shield = false;
  else g.oxygen -= (5 + g.depth / 50) * (inVoid(depthAt(y)) ? 2 : 1) * (1 - g.stats.helmet) * g.hard;
  g.invulnerable = INVULNERABLE;
  g.vy = -BOUNCE / 2;
}

const breathe = (g, air) => { g.oxygen = Math.min(g.stats.tank, g.oxygen + air); };

function touchEnemies(g, feetBefore, falling) {
  const survivors = [];
  for (const e of g.enemies) {
    if (Math.abs(e.x - g.x) > ENEMY_R + HALF_W || Math.abs(e.y - g.y) > ENEMY_R + HALF_H) {
      survivors.push(e);
      continue;
    }
    if (falling && feetBefore <= e.y) {
      g.vy = -BOUNCE;
      if (e.armor && !g.breaker) {
        e.armor = false;
        e.stun = STUN;
        g.cracks++;
        survivors.push(e);
        continue;
      }
      collect(g, newestAt(depthAt(e.y)), richness(depthAt(e.y)));
      g.stomps++;
      breathe(g, g.stompAir);
      continue;
    }
    if (!(e.stun > 0)) hurt(g, e.y);
    survivors.push(e);
  }
  g.enemies = survivors;
}

// Tira del minero hacia un punto, más cuanto más cerca. Nunca puede con la gravedad.
function pull(g, { x, y }, reach, force, dt) {
  const dx = x - g.x, dy = y - g.y, d = Math.max(1, Math.hypot(dx, dy));
  if (d >= reach) return;
  const f = force * (1 - d / reach) / d;
  g.drag += dx * f;
  g.vy += dy * f * 3 * dt;
}

const approach = (from, to, most) => from + Math.max(-most, Math.min(most, to - from));

function moveBoss(g, dt) {
  const b = g.boss;
  if (!b) return;
  const floor = BOSS_ROW * TILE, high = floor - HOVER;
  const pace = 1 + 0.12 * (BOSS_HITS - b.hits); // cada anillo roto lo enfurece
  const turn = state => { b.state = state; b.t = 0; };
  b.t += dt * pace;
  if (b.state === 'sleep') {
    if (g.y > floor - 8 * TILE) turn('wake');
  } else if (b.state === 'drift') {
    b.x += b.dir * 110 * pace * dt;
    if (b.x < BOSS_R || b.x > WIDTH - BOSS_R) {
      b.x = Math.max(BOSS_R, Math.min(WIDTH - BOSS_R, b.x));
      b.dir = -b.dir;
    }
    b.y = high + 24 * Math.sin(b.t * 4);
  } else if (b.state === 'aim') {
    // Deja de seguir antes de lanzarse: da tiempo a apartarse.
    if (b.t < 0.5) b.x = approach(b.x, Math.max(BOSS_R, Math.min(WIDTH - BOSS_R, g.x)), 260 * dt);
    b.y = approach(b.y, high - 20, 80 * dt);
  } else if (b.state === 'slam') {
    b.y = approach(b.y, floor - BOSS_R, 560 * dt);
    if (b.y === floor - BOSS_R) turn('rest');
  } else if (b.state === 'rise') {
    b.y = approach(b.y, high, 200 * dt);
    if (b.y === high) {
      b.dir = g.x < b.x ? -1 : 1;
      turn('drift');
    }
  }
  const [time, next] = BOSS_TURNS[b.state] ?? [Infinity];
  if (b.t >= time) turn(next);
}

export const bossAwake = g => Boolean(g.boss) && g.boss.state !== 'sleep';

function touchBoss(g, feetBefore, falling) {
  const b = g.boss;
  if (!b || ['sleep', 'wake', 'hurt'].includes(b.state)) return;
  if (Math.abs(b.x - g.x) > BOSS_R + HALF_W - 6 || Math.abs(b.y - g.y) > BOSS_R + HALF_H - 4) return;
  if (!falling || feetBefore > b.y - BOSS_R / 2) return hurt(g, b.y);
  g.vy = -BOUNCE * 1.25;
  b.hits--;
  if (!b.hits) return defeatBoss(g);
  breathe(g, g.stats.tank * 0.12); // aguantar el combate depende de acertar, no solo del depósito
  b.state = 'hurt';
  b.t = 0;
  // Dos veces pide ayuda: es peligro, pero también aire.
  if (b.hits % 2) g.enemies.push({ flies: true, x: (g.x + WIDTH / 2) % WIDTH, y: (BOSS_ROW - 3) * TILE, speed: 130, dir: 1, armor: false });
}

function defeatBoss(g) {
  g.bossDown = { x: g.boss.x, y: g.boss.y };
  g.boss = null;
  g.rows.set(BOSS_ROW, g.seal ? lairFloor(g.x) : Array(COLS).fill(null));
  STOCK.forEach((_, mineral) => collect(g, mineral, BOUNTY));
  g.oxygen = g.stats.tank;
}

// Caer en un agujero negro: se sale más abajo, en el primer hueco libre y sin enemigos encima.
function fallThrough(g, viewHeight) {
  const hole = g.holes.find(h => Math.hypot(h.x - g.x, h.y - g.y) < HOLE_CORE);
  if (!hole) return;
  g.y += HOLE_JUMP * TILE * (g.anchor ? 2 : 1);
  digAhead(g, viewHeight);
  while (collides(g)) g.y -= TILE;
  g.enemies = g.enemies.filter(e => Math.hypot(e.x - g.x, e.y - g.y) > 2 * TILE);
  g.holes = g.holes.filter(h => h !== hole && Math.hypot(h.x - g.x, h.y - g.y) > HOLE_REACH);
  g.jumps++;
}

function digAhead(g, viewHeight) {
  while (g.nextRow * TILE < g.y + viewHeight + 6 * TILE) generateFloor(g);
}

export function step(g, input, viewHeight = 800) {
  if (g.over) return;
  const dt = STEP;
  if (g.daily) viewHeight = DAILY_VIEW;
  digAhead(g, viewHeight);

  g.drag = 0;
  if (!g.anchor) for (const hole of g.holes) pull(g, hole, HOLE_REACH, HOLE_PULL, dt);
  if (g.boss?.state === 'pull') pull(g, g.boss, 500, 110, dt);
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
  moveBoss(g, dt);
  touchBoss(g, feetBefore, falling);
  fallThrough(g, viewHeight);

  g.depth = Math.max(g.depth, depthAt(g.y));
  // Antes que el aire: en el mismo paso, llegar a la puerta gana a quedarse sin él.
  const onDoor = g.grounded && [-HALF_W, HALF_W].some(dx => tileAt(g, g.x + dx, g.y + HALF_H + 1)?.door); // basta un pie
  g.doorHold = onDoor && !input.left && !input.right && !input.jet ? g.doorHold + dt : 0;
  const drain = (oxygenDrain(depthAt(g.y), g.stats.suit) * g.hard + (g.jetting ? g.stats.jet : 0)) * dt;
  if (onDoor && (g.doorHold >= DOOR_HOLD || g.oxygen <= drain)) {
    g.won = g.over = true;
    g.depth = Math.max(g.depth, DOOR);
    g.oxygen = Math.max(0, g.oxygen);
    return;
  }
  g.oxygen -= drain;
  if (g.oxygen <= 0 && g.breath) {
    g.breath = false;
    g.oxygen = BREATH * g.stats.tank;
  } else if (g.oxygen <= 0) {
    g.oxygen = 0;
    g.over = true;
  }

  const top = g.y - viewHeight;
  g.enemies = g.enemies.filter(e => e.y > top);
  g.holes = g.holes.filter(h => h.y > top);
  for (const row of g.rows.keys()) if (row * TILE < top) g.rows.delete(row);
}

// La simulación clasificada usa siempre el mismo horizonte, sin depender del viewport del cliente.
export function stepRanked(g, input) {
  return step(g, input, RANKED_VIEW);
}

// Solo para puntos de control autoritativos del servidor; nunca confiar en uno del cliente.
export function rankedCheckpoint(g) {
  let miningAt = null;
  for (const [row, tiles] of g.rows) {
    const col = tiles.indexOf(g.mining);
    if (g.mining && col !== -1) { miningAt = [row, col]; break; }
  }
  return JSON.stringify({
    version: RANKED_REPLAY_VERSION,
    game: { ...g, rng: undefined, luck: undefined, rows: [...g.rows] },
    rng: g.rng.state(),
    luck: g.luck.state(),
    miningAt,
  }, (_, value) => typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))
    ? { $pozoNumber: Object.is(value, -0) ? '-0' : String(value) } : value);
}

export function restoreRankedCheckpoint(checkpoint) {
  const reviveNumber = (_, value) => {
    if (value && typeof value === 'object' && Object.keys(value).length === 1 && '$pozoNumber' in value) {
      return value.$pozoNumber === '-0' ? -0 : Number(value.$pozoNumber);
    }
    return value;
  };
  // El formato habitual no contiene números especiales: evita visitar cada
  // propiedad. También se usa el reviver si el nombre llegó escapado en JSON.
  const needsReviver = typeof checkpoint !== 'string'
    || checkpoint.includes('$pozoNumber') || checkpoint.includes('\\u');
  const saved = needsReviver ? JSON.parse(checkpoint, reviveNumber) : JSON.parse(checkpoint);
  if (saved.version !== RANKED_REPLAY_VERSION) throw new Error('invalid_checkpoint');
  const g = saved.game;
  g.rows = new Map(g.rows);
  g.rng = mulberry32(saved.rng);
  g.luck = mulberry32(saved.luck);
  if (saved.miningAt) g.mining = g.rows.get(saved.miningAt[0])[saved.miningAt[1]];
  return g;
}

// El límite es por petición, no por partida. Solo el servidor suministra checkpoint.
export const RANKED_BLOCK_FRAMES = 125;
export const RANKED_MAX_FRAMES = 18_000;
// Incrementar ante cualquier cambio de reglas que altere la simulación clasificada.
export const RANKED_REPLAY_VERSION = 1;

function rankedGame(mode, config) {
  if (config && Number.isSafeInteger(config.seed) && mode === 'daily') return createDaily(config.seed);
  if (config && Number.isSafeInteger(config.seed) && mode === 'campaign'
    && config.levels && Number.isSafeInteger(config.round)) {
    return createGame(config.seed, config.levels, config.relics, config);
  }
  throw new Error('invalid_run');
}

// Los segmentos nuevos completos amortizan el coste de cada escritura en D1.
export function validRankedSegmentLength(inputs, final) {
  return typeof inputs === 'string' && typeof final === 'boolean'
    && inputs.length >= 1 && inputs.length <= RANKED_BLOCK_FRAMES
    && (final || inputs.length === RANKED_BLOCK_FRAMES);
}

// El checkpoint procede exclusivamente del servidor; el cliente solo aporta entradas.
export function replayRankedSegment(mode, config, inputs, checkpoint = null, final = false) {
  if (!validRankedSegmentLength(inputs, final) || /[^0-7]/.test(inputs)) throw new Error('invalid_replay');
  const game = checkpoint === null ? rankedGame(mode, config) : restoreRankedCheckpoint(checkpoint);
  for (const digit of inputs) {
    if (game.over) throw new Error('replay_after_game_over');
    const mask = Number(digit);
    stepRanked(game, { left: Boolean(mask & 1), right: Boolean(mask & 2), jet: Boolean(mask & 4) });
  }
  if (final && !game.over) throw new Error('replay_incomplete');
  if (!final && game.over) throw new Error('replay_requires_final');
  if (!game.over) return { checkpoint: rankedCheckpoint(game) };
  return { outcome: {
    depth: game.depth, won: game.won, minerals: [...game.minerals], relics: [...game.relics],
    bossSlain: Boolean(game.bossDown),
  } };
}

// Para recuperar la interfaz local: el Worker siempre reconstruye por su cuenta.
export function restoreRankedGame(mode, config, replay) {
  if (typeof replay !== 'string' || replay.length > RANKED_MAX_FRAMES || /[^0-7]/.test(replay)) {
    throw new Error('invalid_replay');
  }
  const game = rankedGame(mode, config);
  for (const digit of replay) {
    if (game.over) throw new Error('replay_after_game_over');
    const mask = Number(digit);
    stepRanked(game, { left: Boolean(mask & 1), right: Boolean(mask & 2), jet: Boolean(mask & 4) });
  }
  return game;
}

// La copia local sirve solo para continuar la interfaz; el resultado sigue siendo del servidor.
export function restoreSegmentedRankedGame(mode, config, checkpoint, inputs) {
  if (typeof inputs !== 'string' || /[^0-7]/.test(inputs)) throw new Error('invalid_replay');
  const game = checkpoint === null ? rankedGame(mode, config) : restoreRankedCheckpoint(checkpoint);
  for (const digit of inputs) {
    if (game.over) throw new Error('replay_after_game_over');
    const mask = Number(digit);
    stepRanked(game, { left: Boolean(mask & 1), right: Boolean(mask & 2), jet: Boolean(mask & 4) });
  }
  return game;
}

export function replayRankedBlock(mode, config, replay, offset = 0, checkpoint = null) {
  if (typeof replay !== 'string' || replay.length < 1 || replay.length > RANKED_MAX_FRAMES || /[^0-7]/.test(replay)) {
    throw new Error('invalid_replay');
  }
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= replay.length || (offset === 0) !== (checkpoint === null)) {
    throw new Error('invalid_checkpoint');
  }
  let g;
  if (checkpoint !== null) {
    g = restoreRankedCheckpoint(checkpoint);
  } else {
    g = rankedGame(mode, config);
  }
  const end = Math.min(offset + RANKED_BLOCK_FRAMES, replay.length);
  for (let frame = offset; frame < end; frame++) {
    if (g.over) throw new Error('replay_after_game_over');
    const mask = Number(replay[frame]);
    stepRanked(g, { left: Boolean(mask & 1), right: Boolean(mask & 2), jet: Boolean(mask & 4) });
  }
  if (g.over && end !== replay.length) throw new Error('replay_after_game_over');
  if (end === replay.length && !g.over) throw new Error('replay_incomplete');
  return g.over
    ? { frames: end, outcome: {
      depth: g.depth, won: g.won, minerals: [...g.minerals], relics: [...g.relics],
      bossSlain: Boolean(g.bossDown), frames: end,
    } }
    : { frames: end, checkpoint: rankedCheckpoint(g) };
}
