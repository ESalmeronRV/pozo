// Dibujo de la partida en un lienzo de baja resolución que se amplía sin suavizado.
import {
  COLS, TILE, WIDTH, HALF_W, HALF_H, ENEMY_R, VOID, HORIZON, BOSS_R, BOSS_HITS, HOLE_REACH, DOOR_HOLD, GIFTS, LIFT_DEPTH,
  inVoid, bossAwake, depthAt, doorNear,
} from './game.js';
import {
  PALETTE as P, ZONE_NAMES, zoneAt, pickZone, hash, makeCanvas, textSprite, TILES, EDGES, WALLS, DECOR,
  BACKGROUNDS, ORES, ORE_ICONS, ORE_SHADOWS, ORE_GLINTS, ENEMIES, ENEMY_EYES, MINER, MINER_HURT, MINER_BLOCK,
  MINER_DEAD, BUBBLES, PICK, FLAME, HEADFRAME, RELIC_ICONS, RELICS_BURIED, TWINKLE, ICON_AIR, ICON_BURN, ICON_SHIELD,
  SEAL, SEAL_RINGS, SEAL_GEMS, DOOR_ART, DOOR_HATCH, HATCH_GEMS, helmet, visibleMarks, markLine, ICON_CHALLENGE,
  GIFT_ICONS, ANCHOR_MARK,
} from './art.js';
import { RELICS } from './lore.js';

const ART = 2; // unidades del juego por píxel de arte
const CELL = TILE / ART;
const FIELD = COLS * CELL;

const buffer = makeCanvas(FIELD, 320);
const ctx = buffer.getContext('2d');
let pixel = 1;
let width = FIELD;
let height = 320;
let offset = 0;

// Ajusta el lienzo a la pantalla y devuelve el alto visible en unidades del juego.
export function resize(screenWidth, screenHeight) {
  const fit = screenWidth / FIELD;
  const whole = Math.floor(fit);
  // Ampliación entera; solo si dejaría el pozo diminuto (pantallas estrechas sin densidad) se ajusta al ancho.
  pixel = whole >= 2 || (whole === 1 && whole / fit >= 0.7) ? whole : fit;
  width = Math.max(FIELD, Math.ceil(screenWidth / pixel));
  height = Math.ceil(screenHeight / pixel);
  offset = Math.floor((width - FIELD) / 2);
  buffer.width = width;
  buffer.height = height;
  return height * ART;
}

const fill = (x, y, w, h, color) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };
const image = (source, x, y) => ctx.drawImage(source, x, y);

// Tramado ordenado: mezcla dos colores de la paleta sin degradados.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const patterns = new Map();
function dither(under, over, level) {
  if (level <= 0) return under;
  if (level >= 16) return over;
  const id = `${under}${over}${level}`;
  if (!patterns.has(id)) {
    const tile = makeCanvas(4, 4);
    const c = tile.getContext('2d');
    BAYER.forEach((threshold, i) => {
      c.fillStyle = threshold < level ? over : under;
      c.fillRect(i % 4, i >> 2, 1, 1);
    });
    patterns.set(id, ctx.createPattern(tile, 'repeat'));
  }
  return patterns.get(id);
}

// --- Fondo ---
function drawBackground(camera, time) {
  ctx.save();
  ctx.translate(0, -camera);
  for (let y = Math.floor(camera / 40) * 40; y < camera + height; y += 40) {
    const z = zoneAt((y + 20) / 10);
    const i = Math.min(BACKGROUNDS.length - 2, Math.floor(z));
    fill(0, y, width, 40, dither(BACKGROUNDS[i], BACKGROUNDS[i + 1], Math.round((z - i) * 16)));
  }
  // Claridad que se cuela desde la superficie, en tres escalones con un tramado corto entre ellos.
  fill(0, 0, width, 70, P.bgMineLit);
  fill(0, 70, width, 12, dither(P.bgMineLit, P.bgMineFar, 8));
  fill(0, 82, width, 90, P.bgMineFar);
  fill(0, 172, width, 12, dither(P.bgMineFar, P.bgMine, 8));
  ctx.restore();

  const layer = Math.round(camera / 2);
  for (let i = Math.floor(layer / 70) - 2; i <= Math.floor((layer + height) / 70); i++) {
    for (const side of [0, 1]) {
      const y = i * 70 + side * 30 + Math.floor(hash(i, side, 1) * 20);
      const meters = (y * 2 - height * 0.65) / 10;
      const list = DECOR[pickZone(meters, hash(i, side, 2))];
      const frames = list[Math.floor(hash(i, side, 3) * list.length)];
      const frame = frames[Math.floor(time * 5 + i * 1.7 + side) % frames.length] ?? frames[0];
      const x = side * 90 + Math.floor(hash(i, side, 4) * 90) - (frame.width >> 1);
      image(frame, offset + x, y - layer);
    }
  }
}

function drawSurface(camera) {
  const ground = -camera;
  if (ground <= 0) return;
  fill(0, 0, width, ground, P.sky1);
  fill(0, ground - 70, width, 20, dither(P.sky1, P.sky2, 8));
  fill(0, ground - 50, width, 26, P.sky2);
  fill(0, ground - 24, width, 24, dither(P.sky2, P.sky3, 8));
  for (let i = 0; i < 5; i++) {
    const x = Math.floor(hash(i, 11) * width), y = ground - 55 - Math.floor(hash(11, i) * 60);
    fill(x, y, 26, 4, P.sky3);
    fill(x + 5, y - 3, 13, 3, P.sky3);
  }
  for (let x = 0; x < width; x += 6) {
    const hill = 6 + Math.floor(hash(x, 5) * 3) + Math.round(Math.sin(x / 23) * 4);
    fill(x, ground - hill, 6, hill, P.leaf1);
  }
  image(HEADFRAME, offset + FIELD / 2 - 35, ground - 46);
}

// Haces de luz junto a la superficie.
const SHAFTS = makeCanvas(FIELD, 420);
{
  const c = SHAFTS.getContext('2d');
  c.fillStyle = P.sky3;
  for (const [x, w] of [[24, 16], [92, 9], [134, 20]]) {
    for (let y = 0; y < SHAFTS.height; y += 2) {
      c.globalAlpha = y < 140 ? 0.13 : y < 280 ? 0.08 : 0.035;
      c.fillRect(x + Math.floor(y / 8), y, w, 2);
    }
  }
}

function drawWalls(camera) {
  if (offset <= 0) return;
  const right = offset + FIELD;
  for (let y = Math.max(0, Math.floor(camera / 40) * 40); y < camera + height; y += 40) {
    const zone = pickZone(y / 10, hash(y, 21));
    for (let x = offset - 40; x > -40; x -= 40) image(WALLS[zone], x, y - camera);
    for (let x = right; x < width; x += 40) image(WALLS[zone], x, y - camera);
    for (const x of [offset - 2, right]) {
      fill(x, y - camera, 2, 40, P.void);
      fill(x === right ? x + 2 : x - 1, y - camera, 1, 40, EDGES[zone]);
    }
  }
  if (camera < 0) {
    for (const [x, w] of [[0, offset], [right, width - right]]) {
      fill(x, -camera, w, 3, P.leaf2);
      fill(x, -camera + 3, w, 2, P.leaf1);
    }
  }
}

// --- Suelo y vetas ---
const toughness = new WeakMap(); // vida inicial de cada veta picada, para dibujar las grietas
const CRACKS = [[9, 1], [10, 2], [10, 3], [8, 4], [9, 5], [11, 4], [12, 5], [7, 5], [7, 6], [13, 7], [9, 7], [9, 8], [6, 8], [10, 9], [14, 9], [11, 10], [5, 10], [15, 11]];

function drawCracks(tile, x, y) {
  const full = toughness.get(tile);
  if (!full) return;
  const damage = Math.round(CRACKS.length * (1 - Math.max(0, tile.hp) / full));
  for (const [dx, dy] of CRACKS.slice(0, damage)) fill(x + dx, y + dy, 1, 1, P.void);
}

// Van aparte y al final: caen sobre las casillas vecinas y no deben quedar tapadas.
function drawSparks(g, camera, time) {
  if (!g.mining) return;
  const y = Math.floor((g.y + HALF_H + 1) / TILE) * CELL - camera;
  const step = Math.floor(time * 12) % 4;
  const cx = Math.round(g.x / ART) + offset;
  for (const side of [-1, 1]) fill(cx + side * (6 + step * 2), y - 4 + step * step, 2, 2, ORE_GLINTS[g.mining.mineral] ?? P.white);
}

function drawTiles(g, camera, time) {
  for (const [row, tiles] of g.rows) {
    const y = row * CELL - camera;
    if (y > height || y < -26) continue;
    tiles.forEach((tile, col) => {
      if (!tile) return;
      if (tile.door) return; // tiene luz propia: la pinta drawDoor, por delante de la oscuridad
      const x = offset + col * CELL;
      if (tile.gate) { // el piso que guarda el Devorador: unas fauces cerradas, sin veta y con luz propia
        image(TILES[6][col % 3], x, y);
        fill(x, y, CELL, 3, P.white);
        for (let i = 0; i < 4; i++) {
          const long = (col + i) % 2 ? 3 : 0;
          fill(x + i * 5, y + 3, 5, 2, P.holeRim);
          fill(x + i * 5 + 1, y + 5, 3, 2 + long, P.bone3);
          fill(x + i * 5 + 2, y + 7 + long, 1, 2, P.bone3);
        }
        fill(x, y + CELL - 3, CELL, 1, P.holeLip);
        return;
      }
      const zone = pickZone(row * 2, hash(col, row));
      image(TILES[zone][Math.floor(hash(col, row, 1) * 3)], x, y);
      if (col > 0 && !tiles[col - 1]) fill(x, y, 1, CELL, P.void);
      if (col < COLS - 1 && !tiles[col + 1]) fill(x + CELL - 1, y, 1, CELL, P.void);
      const relic = tile.relic !== undefined;
      if (!tile.ore && !relic) return;
      image(relic ? RELICS_BURIED[tile.relic] : ORES[tile.mineral], x, y);
      if (relic) { // destello que salta por el marco: las vetas no parpadean
        const beat = Math.floor(time * 6) % 8;
        if (beat < 3) image(TWINKLE[beat === 1 ? 1 : 0], x + (beat === 1 ? 0 : 1), y + (beat === 1 ? -1 : 0));
      }
      if (g.mining === tile && !toughness.has(tile)) toughness.set(tile, tile.hp);
      drawCracks(tile, x, y);
    });
  }
}

// --- Personajes ---
const looks = new WeakMap(); // cada enemigo conserva el aspecto de la zona donde apareció
let facing = 1;

// `sheet` es ENEMIES o ENEMY_EYES: comparten forma.
function enemySprite(e, time, sheet = ENEMIES) {
  if (!looks.has(e)) looks.set(e, pickZone(depthAt(e.y), hash(Math.round(e.y), Math.round(e.speed * 100))));
  const rate = e.flies ? 7 : 6;
  return sheet[looks.get(e)][e.flies ? 1 : 0][e.dir][Math.floor(time * rate) % 2];
}

const enemyX = e => offset + Math.round((e.x - ENEMY_R) / ART);
const enemyY = (e, camera) => Math.round((e.y - ENEMY_R) / ART) - camera;

// Coraza de The Void: chispas que giran a su alrededor. Al romperse, parpadea aturdido.
// Con Rompecorazas (`cracked`) está ya rajada: solo quedan esquirlas y un rayo, el de su icono.
function drawEnemy(e, camera, time, cracked) {
  const x = enemyX(e), y = enemyY(e, camera);
  if (!(e.stun > 0) || Math.floor(time * 12) % 2) image(enemySprite(e, time), x, y);
  if (e.stun > 0) for (const i of [0, 1, 2]) fill(x + 1 + (Math.floor(time * 8) + i * 4) % 11, y - 3, 1, 1, P.yellow);
  if (!e.armor) return;
  if (cracked) {
    const jitter = Math.floor(time * 6) % 2;
    for (const [dx, dy] of [[-3, 1], [12, -1], [-2, 9], [13, 8]]) fill(x + dx, y + dy + jitter, 2, 2, dy < 5 ? P.white : P.aura);
    [6, 5, 4, 6, 5].forEach((dx, i) => {
      fill(x + dx - 1, y - 6 + i, 3, 1, P.void);
      fill(x + dx, y - 6 + i, 1, 1, P.yellow);
    });
    return;
  }
  for (let i = 0; i < 8; i++) {
    const a = time * 2 + i / 4 * Math.PI;
    fill(x + 5 + Math.round(Math.cos(a) * 9), y + 5 + Math.round(Math.sin(a) * 9), 2, 2, i % 2 ? P.aura : P.white);
  }
}

const againstWall = g => g.x <= HALF_W || g.x >= WIDTH - HALF_W - 0.1;
const picking = g => g.mining && (!g.vx || againstWall(g)) && !g.jetting; // al cruzar una veta andando, se ve andar

function minerFrame(g, time) {
  if (g.jetting) return 4;
  if (picking(g)) return 5 + Math.floor(time * 6) % 2;
  if (!g.grounded) return g.vy > 0 ? 3 : 0;
  return g.vx ? [1, 0, 2, 0][Math.floor(time * 10) % 4] : 0;
}

// La ventaja de los Fósiles: se nota cuándo se gasta, porque la partida solo apaga `shield`.
const BLOCK_TIME = 1.8;
const shields = new WeakMap(); // por partida: si aún lo tenía y cuándo lo gastó

function blockedFor(g, time) {
  let s = shields.get(g);
  if (!s) shields.set(g, s = { had: g.shield, at: -Infinity });
  if (s.had && !g.shield) Object.assign(s, { had: false, at: time });
  return time - s.at;
}

function drawMiner(g, camera, time) {
  if (g.vx) facing = Math.sign(g.vx);
  let look = facing;
  const x = offset + Math.round((g.x - HALF_W) / ART);
  const y = Math.round((g.y - HALF_H) / ART) - camera;
  const hurt = g.invulnerable > 0 && Math.floor(time * 12) % 2 === 0;
  if (g.jetting) image(FLAME[Math.floor(time * 16) % FLAME.length], x + 3, y + 14);
  const frame = minerFrame(g, time);
  const hit = frame - 5;
  const pickX = side => (side > 0 ? x + 8 : x + 2 - PICK[side][0].width);
  // Pegado a una pared sin margen, el pico se saldría de la pantalla: se gira hacia el otro lado.
  if (picking(g) && (pickX(look) < 0 || pickX(look) + PICK[look][0].width > width)) look = -look;
  const blocked = blockedFor(g, time) < 1.2; // lo que dura sin poder recibir otro golpe
  image((hurt ? (blocked ? MINER_BLOCK : MINER_HURT) : MINER)[look][frame], x, y);
  if (picking(g)) image(PICK[look][hit], pickX(look), y + (hit ? 9 : 1));
}

// Onda del golpe parado, por delante de la oscuridad.
function drawBlock(g, camera, time) {
  const age = blockedFor(g, time);
  if (age >= 0.5) return;
  const step = Math.floor(age * 10);
  ring(ctx, offset + Math.round(g.x / ART), Math.round(g.y / ART) - camera, 10 + step * 3, step % 2 ? P.cyan : P.white);
}

// --- Dones: la partida solo cambia un dato; aquí se le pone cara ---
const BREATH_TIME = 2.2;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const BURST_TIME = 0.7;
const LIFT_NOTE = 3;
const boons = new WeakMap(); // por partida

function boonTimes(g, time, waiting) {
  let b = boons.get(g);
  if (!b) {
    // Solo el montacargas hace que una partida se vea por primera vez tan abajo.
    boons.set(g, b = { breath: g.breath, breathAt: -Infinity, stomps: g.stomps, armored: [], bursts: [], lift: !g.daily && g.depth >= LIFT_DEPTH, liftAt: null });
  }
  if (b.breath && !g.breath) Object.assign(b, { breath: false, breathAt: time });
  if (b.liftAt === null && !waiting) b.liftAt = time; // el rótulo cuenta desde que se ve, tras la raya del casco
  if (g.breaker) { // un acorazado que desaparece junto al minero al pisarlo: su coraza salta en pedazos
    if (g.stomps > b.stomps) {
      for (const e of b.armored) {
        if (!g.enemies.includes(e) && Math.hypot(e.x - g.x, e.y - g.y) < 80) b.bursts.push({ x: e.x, y: e.y, at: time });
      }
    }
    b.stomps = g.stomps;
    b.armored = g.enemies.filter(e => e.armor);
    b.bursts = b.bursts.filter(burst => ago(time, burst.at) < BURST_TIME);
  }
  return b;
}

// Rótulo de un don: su icono y su nombre, centrado.
function giftNote(id, label, y, edge) {
  const name = textSprite(label, P.white);
  const w = name.width + 26;
  const x = offset + Math.round((FIELD - w) / 2);
  panel(x, y, w, 20, P.night, edge);
  image(GIFT_ICONS[id], x + 4, y + 3);
  image(name, x + 22, y + 5);
}

// La jaula en la que se ha bajado: queda colgada arriba, con el fondo abierto, y tiene su propio farol.
function drawLift(camera) {
  const cx = offset + FIELD / 2, cy = LIFT_DEPTH / 2 * CELL - camera;
  if (cy < -20) return;
  const top = cy - 17;
  fill(cx - 1, 0, 3, Math.max(0, top), P.void); // cable
  for (let y = top - 3; y > -3; y -= 4) fill(cx, y, 1, 2, P.bone2);
  ctx.globalAlpha = 0.14;
  for (const r of [26, 19]) solid(cx, cy - 4, r, P.lava3);
  ctx.globalAlpha = 1;
  fill(cx - 14, top, 29, 5, P.void);
  fill(cx - 13, top + 1, 27, 3, P.earth3);
  fill(cx - 13, top + 1, 27, 1, P.earth5);
  fill(cx - 2, top - 3, 5, 3, P.bone1);
  for (const side of [-1, 1]) {
    const x = cx + side * 11 - 1;
    fill(x - 1, top + 4, 4, 23, P.void);
    fill(x, top + 4, 2, 22, P.earth4);
    fill(cx + side * 7 - 1, top + 5, 2, 17, P.earth2); // barrotes
    fill(x, cy + 10, 2, 9, P.earth3); // trampilla abierta
    fill(x, cy + 18, 2, 1, P.void);
  }
  fill(cx - 2, top + 5, 5, 4, P.void);
  fill(cx - 1, top + 5, 3, 3, P.lava4);
}

// Segundo aliento: fogonazo, ondas y burbujas alrededor del minero.
function drawBreath(g, camera, age, calm) {
  if (age >= BREATH_TIME) return;
  const x = offset + Math.round(g.x / ART), y = Math.round(g.y / ART) - camera;
  if (!calm && age < 0.3) {
    ctx.globalAlpha = age < 0.1 ? 0.75 : age < 0.2 ? 0.4 : 0.18;
    fill(0, 0, width, height, P.cyan);
    ctx.globalAlpha = 1;
  }
  const step = calm ? 2 : Math.floor(age * 12);
  if (age < 0.8) {
    for (const r of [10 + step * 8, 11 + step * 8, 4 + step * 6]) ring(ctx, x, y, r, step % 2 ? P.cyan : P.white);
  }
  if (!calm && age < 1.4) {
    for (let i = 0; i < 14; i++) {
      const rise = age * (30 + hash(i, 95) * 45);
      image(BUBBLES[i % 2], x - 2 + Math.round((hash(i, 96) - 0.5) * 34), Math.round(y + 14 - hash(95, i) * 18 - rise));
    }
  }
}

function drawBursts(bursts, camera, time) {
  for (const burst of bursts) {
    const age = ago(time, burst.at);
    const step = Math.floor(age * 14);
    const x = offset + Math.round(burst.x / ART), y = Math.round(burst.y / ART) - camera;
    if (step < 3) ring(ctx, x, y, 8 + step * 5, step % 2 ? P.yellow : P.white);
    for (let i = 0; i < 8; i++) { // trozos de coraza que saltan y caen
      const a = i / 4 * Math.PI + 0.3, r = 7 + step * 3;
      const px = x + Math.round(Math.cos(a) * r), py = y + Math.round(Math.sin(a) * r + step * step * 0.3);
      fill(px - 1, py - 1, 5, 5, P.void);
      fill(px, py, 3, 3, i % 2 ? P.aura : P.white);
    }
    image(GIFT_ICONS.breaker, x - 7, y - 24 - Math.min(8, step * 2));
  }
}

// Ancla: dentro del alcance de un agujero negro, se ve qué lo sujeta.
function drawAnchor(g, camera) {
  if (!g.anchor || !g.holes.some(h => Math.hypot(h.x - g.x, h.y - g.y) < HOLE_REACH)) return;
  image(ANCHOR_MARK, offset + Math.round(g.x / ART) - 3, Math.round((g.y - HALF_H) / ART) - camera - 10);
}

// Circunferencia de píxeles sueltos, sin trazados suavizados.
function ring(c, cx, cy, r, color) {
  c.fillStyle = color;
  const steps = Math.ceil(r * 7);
  for (let i = 0; i < steps; i++) {
    const a = i / steps * Math.PI * 2;
    c.fillRect(cx + Math.round(Math.cos(a) * r), cy + Math.round(Math.sin(a) * r), 1, 1);
  }
}

// --- Muerte sin aire ---
// Duración en segundos; la breve es para quien pide menos movimiento.
export const DEATH_TIME = { full: 1.7, calm: 0.7 };

// Cuánto le falta al minero para tocar suelo, en unidades del juego.
function dropToFloor(g) {
  const feet = g.y + HALF_H;
  const cols = [g.x - HALF_W, g.x + HALF_W].map(x => Math.floor(x / TILE));
  for (let row = Math.floor((feet + 1) / TILE); row < feet / TILE + 8; row++) {
    if (cols.some(col => g.rows.get(row)?.[col])) return Math.max(0, row * TILE - feet);
  }
  return 0;
}

// Cae hasta el suelo (solo en el dibujo: la partida ya está parada).
const fallen = (g, { t, calm }) => (calm ? dropToFloor(g) : Math.min(dropToFloor(g), 40 * t + 700 * t * t));

function drawDying(g, camera, { t, calm }) {
  const grounded = dropToFloor(g) < 0.01; // `g` llega ya con la caída sumada
  const pose = calm ? 3 : t < 0.45 || !grounded ? Math.floor(t * 8) % 2 : t < 0.75 ? 2 : 3;
  const sprite = MINER_DEAD[facing][pose];
  const x = offset + Math.round((g.x - HALF_W) / ART) - (sprite.width - 10) / 2;
  const y = Math.round((g.y - HALF_H) / ART) - camera;
  image(sprite, Math.max(offset, Math.min(offset + FIELD - sprite.width, x)), y);
}

// El último aire que se le escapa.
function drawBubbles(g, camera, { t, calm }) {
  if (calm) return;
  const x = offset + Math.round(g.x / ART);
  const y = Math.round((g.y - HALF_H) / ART) - camera;
  for (let i = 0; i < 6; i++) {
    const age = t - i * 0.13;
    if (age < 0 || age > 0.6) continue;
    image(BUBBLES[age < 0.35 ? 0 : 1], x - 1 + Math.round(Math.sin(age * 12 + i) * 3) + (i % 3 - 1) * 3, y - Math.round(age * 34));
  }
}

// Oscurece todo lo que queda fuera de un círculo, fila a fila: sin suavizado.
function shade(cx, cy, radius, alpha) {
  ctx.globalAlpha = alpha;
  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const half = Math.abs(dy) < radius ? Math.round(Math.sqrt(radius * radius - dy * dy)) : 0;
    fill(0, y, cx - half, 1, P.void);
    fill(cx + half, y, width - cx - half, 1, P.void);
  }
  ctx.globalAlpha = 1;
}

// La oscuridad se cierra sobre él por escalones y queda el motivo escrito.
function drawEnd(g, camera, { t, calm }) {
  const cx = offset + Math.round(g.x / ART);
  const cy = Math.round(g.y / ART) - camera + 3;
  if (calm) {
    ctx.globalAlpha = Math.min(1, Math.ceil(t / 0.15) / 3);
    fill(0, 0, width, height, P.void);
    ctx.globalAlpha = 1;
  } else if (t > 0.35) {
    const closing = Math.floor(Math.min(1, (t - 0.35) / 0.8) * 8) / 8;
    const last = Math.floor(Math.max(0, Math.min(1, (t - 1.35) / 0.2)) * 4) / 4;
    const radius = Math.round((Math.hypot(width, height) * (1 - closing) ** 2 + 22 * closing) * (1 - last));
    shade(cx, cy, Math.round(radius * 0.75), 0.6);
    shade(cx, cy, radius, 1);
  }
  if (!calm && t < 0.6) return;
  const title = textSprite('Sin aire', P.white);
  const shadow = textSprite('Sin aire', P.red);
  const x = offset + Math.round(FIELD / 2) - title.width;
  const y = Math.max(34, cy - 52);
  ctx.imageSmoothingEnabled = false; // cambiar el tamaño del lienzo lo reactiva
  for (const [sprite, drop] of [[shadow, 2], [title, 0]]) ctx.drawImage(sprite, x, y + drop, sprite.width * 2, sprite.height * 2);
}

// --- Oscuridad y luz de linterna, por escalones ---
// Luminosa en la superficie, cae durante la Mina y desde los Fósiles (80 m) fuera del haz no se ve nada.
// El Infierno no aclara: su resplandor va encima (drawHellfire) y no descubre lo que hay.
const DARKNESS = [[0, 0], [16, 0], [40, 0.36], [60, 0.66], [80, 1]];

function darkness(meters) {
  let [from, dark] = DARKNESS[0];
  for (const [to, next] of DARKNESS.slice(1)) {
    if (meters < to) return Math.round((dark + (next - dark) * (meters - from) / (to - from)) * 50) / 50;
    [from, dark] = [to, next];
  }
  return dark;
}

const masks = new Map(); // una por radio y color; la oscuridad se aplica al pintarla
function lampMask(radius, color) {
  const id = `${radius} ${color}`;
  if (masks.has(id)) return masks.get(id);
  const size = radius * 2 + 5;
  const mask = makeCanvas(size, size);
  const c = mask.getContext('2d');
  const pixels = c.createImageData(size, size);
  const [red, green, blue] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  let i = 0;
  const center = radius + 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.hypot(x - center, y - center) + ((x + y) % 2 ? 1 : -1);
      const level = distance < radius * 0.62 ? 0 : distance < radius * 0.8 ? 0.34 : distance < radius ? 0.67 : 1;
      pixels.data[i++] = red;
      pixels.data[i++] = green;
      pixels.data[i++] = blue;
      pixels.data[i++] = level * 255;
    }
  }
  c.putImageData(pixels, 0, 0);
  masks.set(id, mask);
  return mask;
}

function drawDarkness(g, camera) {
  const meters = depthAt(g.y);
  const dark = darkness(meters);
  if (!dark) return dark;
  const z = zoneAt(meters);
  const color = z > 5.5 ? P.hole1 : z > 4.5 ? P.cosmos1 : z > 3.5 ? P.hell1 : P.void;
  const radius = Math.round(g.stats.lamp / ART);
  const lampX = offset + g.x / ART, lampY = g.y / ART - camera;
  const farthest = Math.hypot(Math.max(lampX, width - lampX), Math.max(lampY, height - lampY));
  if (radius * 0.62 > farthest + 2) return dark; // la zona clara ya cubre toda la pantalla
  const mask = lampMask(radius, color);
  const left = offset + Math.round(g.x / ART) - radius - 2;
  const top = Math.round(g.y / ART) - camera - radius - 2;
  const right = left + mask.width, bottom = top + mask.height;
  ctx.globalAlpha = dark;
  image(mask, left, top);
  fill(0, 0, width, Math.max(0, top), color);
  fill(0, bottom, width, Math.max(0, height - bottom), color);
  fill(0, top, Math.max(0, left), mask.height, color);
  fill(right, top, Math.max(0, width - right), mask.height, color);
  ctx.globalAlpha = 1;
  return dark;
}

// Lo único que se ve fuera del haz: los ojos de los enemigos, para que haya aviso.
function drawEyes(g, camera, time, dark) {
  if (dark < 0.5) return;
  for (const e of g.enemies) image(enemySprite(e, time, ENEMY_EYES), enemyX(e), enemyY(e, camera));
}

// Ojos del abismo: tenues, muy al fondo (se mueven despacio) y nunca dentro del haz.
// Un píxel violeta cada uno, para que no se confundan con los ojos rojos de los enemigos.
// El suelo no los tapa: si lo hiciera, delataría los huecos a oscuras.
const covered = (g, x, y) => g.enemies.some(e => Math.abs(offset + e.x / ART - x - 3) < 10 && Math.abs(e.y / ART - y) < 7);

function drawWatchers(g, camera, time) {
  const z = zoneAt(depthAt(g.y));
  if (z < 2.5 || z > 3.6) return;
  const layer = Math.round(camera * 0.2);
  const lampX = offset + g.x / ART, lampY = g.y / ART - camera;
  ctx.globalAlpha = 0.9 * Math.min(1, (z - 2.5) * 2);
  for (let i = Math.floor(layer / 60); i <= Math.floor((layer + height) / 60); i++) {
    const x = offset + Math.floor(hash(i, 31) * (FIELD - 8)), y = i * 60 + Math.floor(hash(31, i) * 40) - layer;
    if (Math.hypot(x - lampX, y - lampY) < g.stats.lamp / ART || (time * 0.4 + hash(i, 8)) % 1 < 0.12) continue;
    if (covered(g, x, y + camera)) continue;
    fill(x, y, 1, 1, P.abyss3);
    fill(x + 6, y, 1, 1, P.abyss3);
  }
  ctx.globalAlpha = 1;
}

// Ventaja del Abismo: la silueta de cada veta cercana, muy tenue. Solo vetas: ni huecos ni reliquias.
function drawGlint(g, camera, dark) {
  if (!g.glint || dark < 0.5) return;
  const radius = g.stats.lamp / ART;
  const lampX = offset + g.x / ART, lampY = g.y / ART - camera;
  ctx.globalAlpha = 0.4;
  for (const [row, tiles] of g.rows) {
    const y = row * CELL - camera;
    tiles.forEach((tile, col) => {
      if (!tile?.ore) return;
      const x = offset + col * CELL;
      const distance = Math.hypot(x + CELL / 2 - lampX, y + CELL / 2 - lampY);
      if (distance > radius * 0.8 && distance < radius + 60) image(ORES[tile.mineral], x, y);
    });
  }
  ctx.globalAlpha = 1;
}

// --- La puerta, en la sala del Devorador ---
const LAIR_ROW = HORIZON / 2; // cada fila son 2 m
// Primera columna de la puerta, o -1 si la sala no está o no tiene puerta.
const doorColumn = g => g.rows.get(LAIR_ROW)?.findIndex(tile => tile?.door) ?? -1;

// Dos caminos a la vista: en la puerta, luz fría que sube (quedarse); en el hueco, flechas que bajan (seguir).
function drawDoor(g, camera, time) {
  const col = doorColumn(g);
  if (col < 0) return;
  const x = offset + col * CELL, y = LAIR_ROW * CELL - camera, w = DOOR_HATCH.width;
  if (y > height + 4 || y < -60) return;
  const since = ago(time, fallTimes(g, time).down); // Infinity si el Devorador ya había caído antes
  const hold = Math.min(1, g.doorHold / DOOR_HOLD);

  // La columna de luz: al aparecer llega hasta arriba y se recoge a saltos.
  if (since > 0.35) {
    const tall = since < 1.1 ? y : Math.min(56, Math.ceil((since - 1.1) * 8 + 1) * 8);
    ctx.globalAlpha = since < 1.1 ? 0.14 : 0.09;
    for (const [inset, part] of [[2, 1], [8, 0.66], [16, 0.4]]) fill(x + inset, y - Math.round(tall * part), w - inset * 2, Math.round(tall * part), P.mint);
    if (hold) { // sube alrededor del minero mientras cruza
      const up = Math.ceil(hold * 7) * 8;
      ctx.globalAlpha = 0.28;
      fill(x + 24, y - up, w - 48, up, P.mint);
      fill(x + 24, y - up, w - 48, 1, P.white);
    }
    ctx.globalAlpha = 0.9;
    for (let i = 0; i < 12; i++) {
      const rise = (time * (10 + hash(i, 52) * 14 + hold * 40) + hash(52, i) * 44) % 44;
      fill(x + 3 + Math.floor(hash(i, 54) * (w - 6)), y - 2 - Math.floor(rise), 1, 1 + i % 2, i % 3 ? P.mint : P.cyan);
    }
    ctx.globalAlpha = 1;
  }

  // La trampilla ocupa su sitio desde el primer instante (ya se pisa): primero en blanco y se revela del centro afuera.
  if (since >= 1.1) image(DOOR_HATCH, x, y);
  else {
    fill(x, y, w, CELL, since < 0.35 ? P.white : P.mint);
    const half = Math.max(0, Math.ceil((since - 0.35) / 0.75 * 5)) * 8;
    if (half) ctx.drawImage(DOOR_HATCH, w / 2 - half, 0, half * 2, CELL, x + w / 2 - half, y, half * 2, CELL);
    const step = Math.floor(since * 12); // esquirlas que saltan de la piedra
    for (let i = 0; i < 16; i++) {
      const dx = Math.floor(hash(i, 55) * w), up = Math.round(step * (2 + hash(i, 56) * 3) - step * step * 0.2);
      if (up > 0) fill(x + dx + (dx < w / 2 ? -step : step) / 2, y - up, 2, 2, i % 2 ? P.stone4 : P.white);
    }
  }
  if (hold) { // el cierre se enciende mineral a mineral, y el canto se llena desde los dos lados
    HATCH_GEMS.forEach(([gx, gy], i) => { if (hold * 8 >= i + 1) fill(x + gx - 1, y + gy - 1, 2, 2, ORE_GLINTS[i]); });
    const lit = Math.ceil(hold * w / 2);
    fill(x, y, lit, 3, P.mint);
    fill(x + w - lit, y, lit, 3, P.mint);
    if (hold > 0.9) fill(x + 39, y + 9, 3, 3, P.white);
  } else HATCH_GEMS.forEach(([gx, gy], i) => fill(x + gx, y + gy, 1, 1, ORE_GLINTS[i]));

  if (since < 0.9) return;
  // El otro camino: flechas hacia el fondo, en los colores del Horizonte.
  const middle = col ? offset + col * CELL / 2 : offset + (w + FIELD) / 2;
  const beat = Math.floor(time * 6) % 4;
  for (let i = 0; i < 3; i++) {
    const top = Math.round(y) + 3 + i * 9;
    for (const [dy, color] of [[1, P.void], [0, i === beat ? P.white : i === (beat + 3) % 4 ? P.holeRim : P.holeLip]]) {
      for (let k = 0; k < 7; k++) {
        fill(Math.round(middle) - 14 + k * 2, top + k + dy, 2, 2, color);
        fill(Math.round(middle) + 12 - k * 2, top + k + dy, 2, 2, color);
      }
    }
  }
}

// Se anuncia con una luz fría que sube desde abajo: no descubre nada, la linterna sigue mandando.
// Con la puerta ya en pantalla sobra: la luz sale de ella y el hueco de al lado tiene que quedar limpio.
function drawDoorCall(g, time) {
  const near = doorNear(g);
  if (!near || (doorColumn(g) >= 0 && LAIR_ROW * CELL - (g.y / ART - height * 0.35) < height)) return;
  ctx.globalAlpha = 0.035 * near;
  for (let i = 1; i <= 6; i++) fill(0, height - i * 16, width, i * 16, P.mint);
  ctx.globalAlpha = 0.9 * near;
  for (let i = 0; i < 28; i++) {
    const rise = (time * (8 + hash(i, 51) * 14) + hash(51, i) * height) % height;
    const x = Math.floor(hash(i, 53) * width);
    fill(x, Math.floor(height - rise), 1, 2 + i % 3, i % 2 ? P.mint : P.cyan);
  }
  ctx.globalAlpha = 1;
}

function drawHellfire(g, time) {
  const z = zoneAt(depthAt(g.y));
  const heat = Math.min(z - 3, 5 - z) * (1 - 0.85 * doorNear(g)); // ante la puerta, el fuego calla
  if (heat <= 0) return;
  ctx.globalAlpha = 0.055 * heat;
  for (let i = 1; i <= 6; i++) fill(0, height - i * 12, width, i * 12, P.lava2);
  ctx.globalAlpha = 0.75 * heat;
  for (let i = 0; i < 36; i++) {
    const rise = (time * (12 + hash(i, 41) * 26) + hash(41, i) * height) % height;
    const x = Math.floor(hash(i, 43) * width + Math.sin(time * 2 + i) * 3);
    fill(x, Math.floor(height - rise), 1, i % 3 ? 1 : 2, i % 2 ? P.lava3 : P.lava4);
  }
  ctx.globalAlpha = 1;
}

// The Void: estrellas lejanas (nunca dentro del haz ni rojas, como los ojos) y los bordes abiertos del pozo.
function drawCosmos(g, camera, time) {
  const depth = Math.min(1, zoneAt(depthAt(g.y)) - 4);
  const beyond = depthAt(g.y) >= HORIZON; // aquí las estrellas ya caen estiradas
  if (depth > 0) {
    const layer = Math.round(camera * 0.15);
    const lampX = offset + g.x / ART, lampY = g.y / ART - camera;
    ctx.globalAlpha = 0.7 * depth;
    for (let i = Math.floor(layer / 9); i <= Math.floor((layer + height) / 9); i++) {
      const x = Math.floor(hash(i, 71) * width), y = i * 9 + Math.floor(hash(71, i) * 9) - layer;
      if (Math.hypot(x - lampX, y - lampY) < g.stats.lamp / ART || (time * 0.3 + hash(i, 72)) % 1 < 0.15) continue;
      fill(x, y, 1, beyond ? 3 + i % 5 : i % 7 ? 1 : 2, [beyond ? P.holeRim : P.aura, P.white, P.violet][i % 3]);
    }
  }
  const top = Math.max(0, VOID / 2 * CELL - camera);
  for (let y = top; y < height; y += 3) {
    const wave = Math.sin((y + camera) * 0.09 + time * 4);
    ctx.globalAlpha = 0.55 + 0.4 * wave;
    const w = wave > 0.3 ? 3 : 2, color = hash(y + camera, Math.floor(time * 6)) < 0.3 ? P.magenta : beyond ? P.holeRim : P.aura;
    fill(offset, y, w, 3, color);
    fill(offset + FIELD - w, y, w, 3, color);
  }
  ctx.globalAlpha = 1;
}

// Al cruzar de lado, una onda donde se aparece. Al entrar en The Void, el aviso de que se puede.
const VOID_NOTE = 3;
const voids = new WeakMap(); // por partida: cuándo se entró y se cruzó por última vez
function voidTimes(g, time) {
  let v = voids.get(g);
  if (!v) voids.set(g, v = { entered: null, warps: 0, at: -Infinity });
  if (v.entered === null && inVoid(depthAt(g.y))) v.entered = time;
  if (g.warps > v.warps) Object.assign(v, { warps: g.warps, at: time });
  return v;
}

function drawWarp(g, camera, time) {
  const step = Math.floor((time - voidTimes(g, time).at) * 14);
  if (step < 5) ring(ctx, offset + Math.round(g.x / ART), Math.round(g.y / ART) - camera, 6 + step * 4, step % 2 ? P.magenta : P.aura);
}

// --- Agujeros negros y el Devorador: con luz propia, se ven también fuera del haz ---
// Disco de materia que gira; `front` es la mitad que pasa por delante.
function accretion(x, y, r, time, front, colors) {
  const n = r * 9;
  for (let i = 0; i < n; i++) {
    const a = i / n * Math.PI * 2 + time * (1.5 + hash(i, 91));
    if (Math.sin(a) > 0 !== front) continue;
    const reach = r * (1.25 + hash(91, i) * 0.65);
    fill(x + Math.round(Math.cos(a) * reach), y + Math.round(Math.sin(a) * reach * 0.28), 2, 1, colors[i % colors.length]);
  }
}

function solid(x, y, r, color) {
  for (let dy = -r; dy <= r; dy++) {
    const half = Math.floor(Math.sqrt(r * r + r - dy * dy));
    fill(x - half, y + dy, half * 2 + 1, 1, color);
  }
}

// Motas que caen hacia el centro: enseñan hasta dónde tira.
function inflow(x, y, reach, time, n) {
  for (let i = 0; i < n; i++) {
    const left = 1 - (time * 0.7 + hash(i, 93)) % 1;
    const a = hash(93, i) * Math.PI * 2 + (1 - left) * 2;
    fill(x + Math.round(Math.cos(a) * reach * left), y + Math.round(Math.sin(a) * reach * left), 1, 1, i % 2 ? P.magenta : P.holeRim);
  }
}

const EMBER = [P.lava3, P.lava4, P.magenta, P.white];

// Brazos en espiral que se meten en el agujero: lo que distingue al que atrae de los dibujados en el fondo.
function spiral(x, y, time, length) {
  for (let arm = 0; arm < 3; arm++) {
    for (let s = 0; s < length; s += 0.05) {
      const a = arm * Math.PI * 2 / 3 + s * 2.6 + time * 3, r = 11 + s * 20;
      const size = s < 0.45 ? 2 : 1;
      fill(x + Math.round(Math.cos(a) * r), y + Math.round(Math.sin(a) * r), size, size, s < 0.3 ? P.holeRim : s < 0.65 ? P.magenta : P.holeLip);
    }
  }
}

function drawHoles(g, camera, time) {
  for (const hole of g.holes) {
    const x = offset + Math.round(hole.x / ART), y = Math.round(hole.y / ART) - camera;
    if (y < -60 || y > height + 60) continue;
    // Con Ancla no atrae: sin motas que caigan y con los brazos recogidos. Sigue girando, porque se puede entrar.
    if (!g.anchor) inflow(x, y, HOLE_REACH / ART, time, 26);
    spiral(x, y, time, g.anchor ? 0.4 : 1);
    accretion(x, y, 9, time, false, EMBER);
    solid(x, y, 9, P.holeRim);
    solid(x, y, 7, P.void);
    accretion(x, y, 9, time, true, EMBER);
  }
}

// Fauces: se entreabren al moverse y se abren del todo cuando traga o se lanza.
const GAPE = { sleep: 0, wake: 2, drift: 2, pull: 6, aim: 4, slam: 6, rest: 1, rise: 2, hurt: 4 };
function maw(x, y, gape, tooth) {
  const top = y + 6, bottom = y + 8 + gape;
  for (let row = top; row <= bottom; row++) {
    const half = row === top || row === bottom ? 8 : 10;
    fill(x - half, row, half * 2 + 1, 1, gape ? P.lava1 : P.void);
  }
  for (const dx of [-7, -3, 1, 5]) {
    fill(x + dx, top, 3, 1, tooth);
    fill(x + dx + 1, top + 1, 1, 1, tooth);
  }
  for (const dx of [-5, -1, 3]) {
    fill(x + dx, bottom, 3, 1, tooth);
    fill(x + dx + 1, bottom - 1, 1, 1, tooth);
  }
}

function drawBoss(g, camera, time) {
  const b = g.boss;
  if (!b) return;
  const r = BOSS_R / ART;
  const shake = b.state === 'aim' || b.state === 'hurt' ? Math.floor(time * 24) % 2 * 2 - 1 : 0;
  const x = offset + Math.round(b.x / ART) + shake, y = Math.round(b.y / ART) - camera;
  if (y < -80 || y > height + 80) return;
  const asleep = b.state === 'sleep', hurt = b.state === 'hurt', resting = b.state === 'rest';
  if (b.state === 'pull') inflow(x, y, 110, time * 1.6, 90);
  if (b.state === 'aim') for (let dy = r + 4; y + dy < BOSS_FLOOR - camera; dy += 6) fill(x, y + dy, 1, 3, P.red);
  const colors = hurt ? [P.white, P.red] : asleep ? [P.hole3, P.holeLip] : EMBER;
  const spin = time * (asleep ? 0.3 : resting ? 0.6 : 1 + (BOSS_HITS - b.hits) * 0.25);
  accretion(x, y, r, spin, false, colors);
  solid(x, y, r, hurt ? P.white : asleep ? P.holeLip : P.holeRim);
  solid(x, y, r - 2, P.void);
  // El ojo sigue al minero; dormido o herido se cierra, y a medias mientras descansa.
  const open = asleep || hurt ? 0 : b.state === 'wake' ? Math.min(6, Math.floor(b.t * 6)) : resting ? 3 : 6;
  const eye = y - 5;
  if (!open) fill(x - 9, eye, 19, 1, hurt ? P.red : P.holeLip);
  for (let dy = -open; dy <= open; dy++) {
    const half = Math.round(11 * Math.sqrt(1 - (dy / (open + 1)) ** 2));
    fill(x - half, eye + dy, half * 2 + 1, 1, dy > open / 2 ? P.lava3 : P.lava4);
  }
  if (open) {
    const a = Math.atan2(g.y - b.y, g.x - b.x);
    const px = x + Math.round(Math.cos(a) * 5), py = eye + Math.round(Math.sin(a) * Math.max(0, open - 4));
    const tall = Math.min(open, 4);
    fill(px - 2, py - tall, 5, tall * 2 + 1, P.red);
    fill(px, py - tall, 1, tall * 2 + 1, P.void);
    fill(px - 2, py - tall, 2, 2, P.white); // brillo
  }
  accretion(x, y, r, spin, true, colors);
  maw(x, y, GAPE[b.state], asleep ? P.holeLip : hurt ? P.white : P.bone3); // por delante del disco, o no se ve
}
const BOSS_FLOOR = HORIZON / 2 * CELL;

// En su sala la cámara baja al minero, para verlo flotar encima; de 0 a 1, poco a poco.
const views = new WeakMap();
function bossView(g, time) {
  const v = views.get(g) ?? { at: time, level: 0 };
  const most = Math.max(0, Math.min(0.1, time - v.at)) * 1.2;
  v.level += Math.max(-most, Math.min(most, (bossAwake(g) ? 1 : 0) - v.level));
  v.at = Math.max(v.at, time);
  views.set(g, v);
  return v.level;
}

// Al vencerlo se deshace en ondas; al salir de un agujero negro, una sola.
const OPEN_NOTE = 4;
const falls = new WeakMap(); // por partida: cuándo cayó el Devorador y cuándo fue el último salto
function fallTimes(g, time) {
  let f = falls.get(g);
  if (!f) falls.set(g, f = { down: -Infinity, jumps: 0, at: -Infinity });
  if (g.bossDown && f.down === -Infinity) f.down = time;
  if (g.jumps > f.jumps) Object.assign(f, { jumps: g.jumps, at: time });
  return f;
}
// Segundos desde un suceso. Con movimiento reducido el reloj de la muerte se para en 0: lo ya ocurrido cuenta como antiguo.
const ago = (time, from) => time >= from ? time - from : Infinity;

function drawFalls(g, camera, time) {
  const { down, at } = fallTimes(g, time);
  const wave = (from, x, y, reach, color) => {
    const step = Math.floor(ago(time, from) * 14);
    if (step < reach) for (const r of [step * 6 + 4, step * 9 + 4]) ring(ctx, offset + Math.round(x / ART), Math.round(y / ART) - camera, r, step % 2 ? color : P.white);
  };
  if (g.bossDown) wave(down, g.bossDown.x, g.bossDown.y, 18, P.lava3);
  wave(at, g.x, g.y, 7, P.magenta);
}

function drawBossHud(g, time) {
  const note = (value, color, y = 115) => {
    const sprite = textSprite(value, color);
    const x = offset + Math.round((FIELD - sprite.width) / 2);
    panel(x - 5, y, sprite.width + 10, 15, P.night, color);
    image(sprite, x, y + 2);
  };
  // Abajo, donde estaba la vida del jefe: arriba taparía la puerta, el hueco o al minero mientras la cámara vuelve.
  if (ago(time, fallTimes(g, time).down) < OPEN_NOTE) note('El Horizonte se abre', P.lava4, height - (g.doorHold > 0 ? 82 : 50));
  if (!bossAwake(g)) return;
  if (g.boss.hits === BOSS_HITS && g.boss.state !== 'hurt') note('Cáele encima cuando pare', P.lava4);
  const x = offset + FIELD / 2 - 62, y = height - 50;
  panel(x, y, 124, 15, P.night, P.red);
  text('El Devorador', x + 6, y + 2);
  for (let i = 0; i < BOSS_HITS; i++) {
    fill(x + 66 + i * 11, y + 4, 9, 7, P.void);
    fill(x + 67 + i * 11, y + 5, 7, 5, i < g.boss.hits ? P.red : P.panel);
  }
}

// --- Marcadores ---
function panel(x, y, w, h, back = P.night, edge = P.edge, c = ctx) {
  const rect = (rx, ry, rw, rh, color) => { c.fillStyle = color; c.fillRect(rx, ry, rw, rh); };
  rect(x + 1, y, w - 2, h, P.void);
  rect(x, y + 1, w, h - 2, P.void);
  rect(x + 1, y + 1, w - 2, h - 2, edge);
  rect(x + 2, y + 2, w - 4, h - 4, back);
}

function text(value, x, y, color = P.white, align = 0) {
  const sprite = textSprite(value, color);
  image(sprite, x - Math.round(sprite.width * align), y);
}

function bar(x, y, fraction, color) {
  fill(x, y, 42, 7, P.void);
  fill(x + 1, y + 1, 40, 5, P.panel);
  const filled = Math.ceil(40 * Math.max(0, Math.min(1, fraction)));
  fill(x + 1, y + 1, filled, 5, color);
  fill(x + 1, y + 1, filled, 1, P.white);
}

const ARROWS = [
  ['....#....', '...##....', '..###....', '.########', '#########', '.########', '..###....', '...##....', '....#....'],
  ['....#....', '....##...', '....###..', '########.', '#########', '########.', '....###..', '....##...', '....#....'],
  ['....#....', '...###...', '..#####..', '.#######.', '#########', '..#####..', '..#####..', '..#####..', '..#####..'],
];
// Botones táctiles: [flecha][suelto, pulsado].
const BUTTONS = ARROWS.map(arrow => [false, true].map(down => {
  const button = makeCanvas(27, 19);
  const c = button.getContext('2d');
  panel(0, 0, 27, 19, down ? P.edge : P.night, down ? P.yellow : P.edge, c);
  c.fillStyle = down ? P.yellow : P.muted;
  arrow.forEach((row, y) => [...row].forEach((ch, x) => { if (ch === '#') c.fillRect(x + 9, y + 5, 1, 1); }));
  return button;
}));

// Al recoger una reliquia: su icono y su nombre un momento, arriba, sin parar nada.
const PICKUP_TIME = 2.6;
const pickups = new WeakMap(); // por partida: cuántas se habían visto y cuándo cayó la última

function drawPickup(g, time) {
  let p = pickups.get(g);
  if (!p) pickups.set(g, p = { seen: 0, at: -PICKUP_TIME });
  if (g.relics.length > p.seen) Object.assign(p, { seen: g.relics.length, at: time });
  const age = time - p.at;
  if (age >= PICKUP_TIME) return;
  const id = g.relics[p.seen - 1];
  const name = textSprite(RELICS[id].name, P.yellow);
  const w = name.width + 27;
  const x = offset + Math.round((FIELD - w) / 2);
  const y = 74 - (age < 0.18 ? Math.ceil((0.18 - age) / 0.06) * 2 : 0); // entra a saltos
  panel(x, y, w, 20, P.night, P.yellow);
  image(RELIC_ICONS[id], x + 4, y + 3);
  image(name, x + 22, y + 5);
  if (age < 0.9) {
    const big = Math.floor(age * 12) % 2;
    for (const [sx, sy] of [[x - 3, y - 2], [x + w - 2, y + 15], [x + w - 8, y - 4]]) image(TWINKLE[big], sx, sy);
  }
}

// Barra de aire. Con el jetpack se vuelve de fuego, con marcas que corren hacia el vacío: se gasta más deprisa.
function drawAir(g, time, dead, revived) {
  const x = offset + 2;
  const air = g.oxygen / g.stats.tank;
  const low = !revived && (dead || (air < 0.25 && Math.floor(time * 4) % 2 === 0));
  const burning = g.jetting && !dead;
  const flash = revived && !reducedMotion.matches && Math.floor(time * 8) % 2 === 0; // Segundo aliento: el marcador lo celebra
  panel(x, 2, 94, 17, flash ? P.tealDark : P.night, revived ? (flash ? P.white : P.cyan) : low ? P.red : burning ? P.lava3 : g.daily ? P.teal : P.edge);
  image(burning ? ICON_BURN : ICON_AIR, x + 4, 7);
  bar(x + 13, 7, air, low ? P.red : burning ? P.lava3 : P.cyan);
  if (burning) {
    const end = x + 14 + Math.ceil(40 * Math.max(0, Math.min(1, air)));
    for (let mark = end - 4 - Math.floor(time * 24) % 6; mark > x + 14; mark -= 6) fill(mark, 8, 2, 4, low ? P.white : P.lava2);
    fill(end - 2, 8, 2, 4, Math.floor(time * 12) % 2 ? P.white : P.lava4);
  }
  text(`Aire ${Math.ceil(g.oxygen)}`, x + 59, 6, low ? P.red : burning ? P.lava4 : P.white);
}

// Distintivo fijo del reto diario, con los mismos colores que su botón.
function drawChallengeTag() {
  const label = textSprite('RETO DIARIO', P.white);
  const x = offset + 2;
  panel(x, 21, label.width + 18, 14, P.tealDark, P.cyan);
  image(ICON_CHALLENGE, x + 4, 24);
  image(label, x + 14, 23);
}

function drawHud(g, pressed, time, dead, boon, camera) {
  const meters = depthAt(g.y);
  const revived = !dead && ago(time, boon.breathAt) < BREATH_TIME;
  drawAir(g, time, dead, revived);

  const right = offset + FIELD - 2;
  panel(right - 46, 2, 46, 27, P.night, g.daily ? P.teal : P.edge);
  if (g.daily) drawChallengeTag(); // donde iría lo recogido, que aquí no hay
  text(`${meters} m`, right - 5, 5, P.white, 1);
  text(ZONE_NAMES[Math.round(zoneAt(meters))], right - 5, 16, P.muted, 1);

  // Lo recogido: solo lo que se tenga, en una tira; salta de fila si no cabe (cifras muy altas).
  let x = offset + 2, y = 31;
  g.minerals.forEach((n, i) => {
    if (!n || g.daily) return; // en el reto no se gana nada
    const count = textSprite(String(n), P.white);
    const w = count.width + 12;
    if (x + w > offset + FIELD - 2) { x = offset + 2; y += 12; }
    fill(x, y, w, 11, P.void);
    image(ORE_ICONS[i], x + 1, y + 1);
    image(count, x + 11, y + 1);
    x += w + 1;
  });
  if (dead) return; // sin avisos ni botones: ya no se juega
  if (g.shield) { // aún queda el golpe gratis
    panel(offset + 98, 2, 13, 17);
    image(ICON_SHIELD, offset + 101, 6);
  }
  drawPickup(g, time);
  if (revived) giftNote('breath', GIFTS.breath.name, Math.min(height - 66, Math.round(g.y / ART) - camera + 20), P.cyan);
  if (boon.lift && ago(time, boon.liftAt ?? Infinity) < LIFT_NOTE) giftNote('lift', `${GIFTS.lift.name}: ${LIFT_DEPTH} m`, height - 58, P.earth4);
  if (blockedFor(g, time) < BLOCK_TIME) {
    const note = textSprite('¡Golpe sin perder aire!', P.cyan);
    const x = offset + Math.round((FIELD - note.width) / 2);
    panel(x - 5, 96, note.width + 10, 15, P.night, P.cyan);
    image(note, x, 98);
  }

  const { entered } = voidTimes(g, time);
  if (entered !== null && time - entered < VOID_NOTE) {
    const note = textSprite('Cruza de pared a pared', P.aura);
    const x = offset + Math.round((FIELD - note.width) / 2);
    panel(x - 5, 115, note.width + 10, 15, P.night, P.aura);
    image(note, x, 117);
  }

  drawBossHud(g, time);

  if (g.doorHold > 0) { // cuánto falta para cruzar; cualquier movimiento lo cancela. Abajo, para no tapar al minero
    const note = textSprite('Muévete para no cruzar', P.mint);
    const x = offset + Math.round((FIELD - note.width) / 2), y = height - 64;
    const w = Math.max(100, note.width + 10), left = offset + Math.round((FIELD - w) / 2);
    panel(left, y, w, 29, P.night, P.mint);
    image(note, x, y + 2);
    const full = w - 12;
    const lit = Math.ceil(full * Math.min(1, g.doorHold / DOOR_HOLD));
    fill(left + 5, y + 13, full + 2, 12, P.void);
    fill(left + 6, y + 14, full, 10, P.panel);
    fill(left + 6, y + 14, lit, 10, P.mint);
    fill(left + 6, y + 14, lit, 2, P.white);
    for (let tick = 1; tick < 4; tick++) fill(left + 6 + Math.round(full * tick / 4), y + 14, 1, 10, P.void);
  }

  if (meters > g.stats.suit) {
    const color = Math.floor(time * 3) % 2 ? P.red : P.white;
    const warning = textSprite('¡Presión! Gastas más aire', color);
    const x = offset + Math.round((FIELD - warning.width) / 2);
    panel(x - 5, 56, warning.width + 10, 15, P.night, P.red);
    image(warning, x, 58);
  }

  BUTTONS.forEach((states, i) => {
    const down = pressed[i] ? 1 : 0;
    ctx.globalAlpha = down ? 1 : 0.9;
    image(states[down], Math.round((i + 0.5) * width / 3) - 13, height - 30 + down);
  });
  ctx.globalAlpha = 1;
}

// --- La raya de cada descenso ---
export const MARK_TIME = { full: 1.3, calm: 0.7 };
export const MARK_CUT = 0.4; // cuándo empieza a rayar
const MARK_STROKE = 0.25;

let engraved = {}; // el casco antes y después de la raya nueva
function engrave(marks, slain) {
  if (engraved.marks !== marks || engraved.slain !== slain) engraved = { marks, slain, before: helmet(marks - 1, slain), after: helmet(marks, slain) };
  return engraved;
}

function drawMark({ t, calm, runs, marks, slain }) {
  ctx.globalAlpha = 0.75;
  fill(0, 0, width, height, P.void);
  ctx.globalAlpha = 1;
  const { before, after } = engrave(marks, slain);
  const x = offset + FIELD / 2 - 56;
  const y = Math.round(height * 0.4) - 36 + (calm ? 0 : Math.ceil(Math.max(0, 0.15 - t) / 0.05) * 4); // entra a saltos
  const stroke = calm ? 1 : Math.max(0, Math.min(1, (t - MARK_CUT) / MARK_STROKE));
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(stroke < 1 ? before : after, x, y, 112, 72);
  const [x0, y0, x1, y1] = markLine(visibleMarks(marks) - 1);
  const at = part => [x + 2 * Math.round(x0 + (x1 - x0) * part), y + 2 * Math.round(y0 + (y1 - y0) * part)];
  if (stroke < 1) {
    const [tipX, tipY] = at(stroke);
    for (let part = 0; stroke && part <= stroke; part += 0.1) fill(...at(part), 2, 2, P.earth1);
    const pick = PICK[-1][0]; // la punta izquierda apoya en el casco
    ctx.drawImage(pick, tipX, tipY - 6, pick.width * 2, pick.height * 2);
    if (stroke) for (const i of [0, 1, 2]) fill(tipX - 3 - i * 3, tipY + Math.floor(hash(i, Math.floor(t * 20)) * 10) - 5, 2, 2, i % 2 ? P.white : P.lava4);
  } else if (!calm && t < MARK_CUT + MARK_STROKE + 0.35) {
    const [tipX, tipY] = at(0.5);
    image(TWINKLE[Math.floor(t * 10) % 2], tipX - 2, tipY - 2);
  }
  text(`Descenso ${runs}`, offset + FIELD / 2, y + 82, P.yellow, 0.5);
}

// `death` es { t, calm } desde que se acaba el aire; `mark`, { t, calm, runs, marks, slain } antes de caer.
export function render(screen, g, pressed, time, death, mark) {
  // Cámara y minero redondean igual; si no, el minero vibra un píxel.
  const camera = Math.round(g.y / ART) - Math.round(height * (0.35 + 0.25 * bossView(g, time)));
  if (death?.calm) time = 0; // nada se mueve
  // La linterna acompaña al cuerpo mientras cae; la cámara no.
  const body = death ? { ...g, y: g.y + fallen(g, death) } : g;
  drawBackground(camera, time);
  image(SHAFTS, offset, -camera);
  drawSurface(camera);
  drawWalls(camera);
  drawTiles(g, camera, time);
  const boon = boonTimes(g, time, Boolean(mark));
  for (const e of g.enemies) drawEnemy(e, camera, time, g.breaker);
  if (death) drawDying(body, camera, death);
  else drawMiner(g, camera, time);
  const dark = drawDarkness(body, camera);
  drawGlint(body, camera, dark);
  if (boon.lift) {
    drawLift(camera);
    if (!death && g.y < LIFT_DEPTH / 2 * TILE + 40) drawMiner(g, camera, time); // dentro de la jaula
  }
  if (!death) {
    drawSparks(g, camera, time);
    drawBlock(g, camera, time);
  }
  drawWatchers(body, camera, time);
  drawHellfire(g, time);
  drawCosmos(body, camera, time);
  if (!death) drawWarp(g, camera, time);
  drawDoorCall(g, time);
  drawDoor(g, camera, time);
  drawHoles(g, camera, time);
  drawBoss(g, camera, time);
  if (!death) {
    drawFalls(g, camera, time);
    if (g.boss || g.holes.length || doorColumn(g) >= 0) drawMiner(g, camera, time); // por delante de lo que brilla
  }
  drawEyes(g, camera, time, dark);
  if (death) drawBubbles(body, camera, death);
  else {
    drawBursts(boon.bursts, camera, time);
    drawAnchor(g, camera);
    drawBreath(g, camera, ago(time, boon.breathAt), reducedMotion.matches);
  }
  drawHud(g, pressed, time, Boolean(death), boon, camera);
  if (death) drawEnd(body, camera, death);
  if (mark) drawMark(mark);

  const out = screen.getContext('2d');
  out.imageSmoothingEnabled = false;
  out.drawImage(buffer, Math.floor((screen.width - width * pixel) / 2), 0, width * pixel, height * pixel);
}

// --- El sello y el casco del menú ---
// `lit` dice qué minerales ya alcanzan.
export function drawSeal(canvas, lit, forged) {
  const c = canvas.getContext('2d');
  c.clearRect(0, 0, canvas.width, canvas.height);
  c.drawImage(SEAL_RINGS[forged ? 1 : 0], 0, 0);
  SEAL_GEMS.forEach(([x, y], i) => c.drawImage((lit[i] ? ORE_ICONS : ORE_SHADOWS)[i], x - 4, y - 4));
}

export function drawHelmet(canvas, marks, slain) {
  const c = canvas.getContext('2d');
  c.clearRect(0, 0, canvas.width, canvas.height);
  c.drawImage(helmet(marks, slain), 0, 0);
}

// --- El final (lienzo de 140x120): sellar, los tres golpes y el amanecer ---
export function drawEnding(canvas, line, t, marks, slain) {
  const c = canvas.getContext('2d');
  c.imageSmoothingEnabled = false;
  const rect = (x, y, w, h, color) => { c.fillStyle = color; c.fillRect(x, y, w, h); };
  const dim = (alpha, y = 0) => {
    c.globalAlpha = alpha;
    rect(0, y, 140, 120 - y, P.void);
    c.globalAlpha = 1;
  };
  [sealing, knocking, dawn][line]({ c, rect, dim, t, marks, slain });
}

// En la sala del Devorador: encaja el sello en la trampilla, la luz sube, el pozo late dos veces y todo se queda quieto.
// El hueco de al lado sigue abierto; sus flechas se apagan.
function sealing({ c, rect, t }) {
  const FIT = 1.4, FLOOR = 74;
  rect(0, 0, 140, 120, P.cosmos1);
  rect(0, FLOOR + 20, 140, 26, P.hole1);
  for (let i = 0; i < 46; i++) { // estrellas que caen estiradas y se paran: el pozo contiene el aliento
    const fall = (Math.min(t, 2.4) * (10 + hash(i, 61) * 18) + hash(61, i) * 120) % 120;
    rect(8 + Math.floor(hash(i, 62) * 124), Math.floor(fall), 1, 2 + i % 4, [P.holeRim, P.violet, P.aura][i % 3]);
  }
  for (const x of [0, 132]) { // paredes abiertas del Horizonte
    for (let y = 0; y < 120; y += 3) rect(x ? 137 : 0, y, 3, 3, hash(x, y) < 0.3 ? P.magenta : P.holeRim);
  }
  // La sala: a la izquierda el hueco; a la derecha la trampilla.
  const x = 56, middle = x + 40;
  const up = Math.min(9, Math.max(0, Math.floor((t - FIT) * 8))) * 8;
  if (up) {
    c.globalAlpha = 0.16;
    for (const [inset, part] of [[2, 1], [12, 0.8], [24, 0.6]]) rect(x + inset, FLOOR - Math.round(up * part), 80 - inset * 2, Math.round(up * part), P.mint);
    c.globalAlpha = 1;
    for (let i = 0; i < 16; i++) rect(x + 4 + Math.floor(hash(i, 66) * 72), FLOOR - 2 - Math.floor((hash(66, i) * up + Math.min(t, 3) * 20) % up), 1, 2, i % 2 ? P.mint : P.cyan);
  }
  c.drawImage(DOOR_HATCH, x, FLOOR);
  if (t >= FIT) {
    rect(x, FLOOR, 80, 2, P.mint);
    HATCH_GEMS.forEach(([gx, gy], i) => rect(x + gx - 1, FLOOR + gy - 1, 2, 2, ORE_GLINTS[i]));
  }
  c.globalAlpha = 1 - Math.min(4, Math.max(0, Math.floor((t - FIT) * 3))) * 0.2;
  for (let i = 0; i < 2; i++) {
    for (let k = 0; k < 7; k++) {
      for (const dx of [k * 2, 26 - k * 2]) rect(14 + dx, FLOOR + 6 + i * 10 + k, 2, 2, P.holeLip);
    }
  }
  c.globalAlpha = 1;
  c.drawImage(MINER[1][t < FIT ? 5 : 6], middle - 16, FLOOR - 14);
  const slide = Math.floor(Math.max(0, Math.min(1, (t - 0.5) / (FIT - 0.5))) * 8) / 8;
  c.drawImage(SEAL, Math.round(middle - 12 + 6 * slide), Math.round(FLOOR - 18 + 22 * slide));
  for (const beat of [FIT, FIT + 0.6]) { // los dos últimos latidos
    const age = t - beat;
    if (age < 0 || age >= 0.4) continue;
    const step = Math.floor(age * 10);
    for (const r of [10 + step * 9, 9 + step * 9]) ring(c, middle, FLOOR + 10, r, step % 2 ? P.lava3 : P.lava4);
  }
}

// Desde el otro lado llaman tres veces. Después, nada.
function knocking({ c, rect, dim, t }) {
  const KNOCKS = [0.6, 1.4, 2.2];
  const knock = KNOCKS.find(at => t >= at && t < at + 0.4);
  const age = knock === undefined ? 1 : t - knock;
  const shake = age < 0.2 ? (Math.floor(age * 30) % 2 ? -2 : 2) : 0;
  rect(0, 0, 140, 120, P.void);
  c.drawImage(DOOR_ART, -20 + shake, -48);
  if (age < 0.4) {
    const step = Math.floor(age * 10);
    for (const r of [30 + step * 11, 31 + step * 11]) ring(c, 70, 60, r, P.white);
    for (let i = 0; i < 24; i++) rect(Math.floor(hash(i, 63) * 140), Math.floor(hash(63, i) * 30) + step * 9, 1, 2, P.bone2);
  }
  // Cuántas han sonado, y luego la luz se va apagando.
  KNOCKS.forEach((at, i) => { if (t >= at) { rect(57 + i * 11, 106, 6, 6, P.void); rect(58 + i * 11, 107, 4, 4, P.white); } });
  if (t > 3) dim(t > 3.6 ? 0.55 : 0.3);
}

// Arriba amanece: el casco en las manos, con una raya más.
function dawn({ c, rect, t, marks, slain }) {
  const sky = [[0, P.sky1], [26, P.sky2], [46, P.sky3], [60, P.earth5], [68, P.lava3]];
  for (const [y, color] of sky) rect(0, y, 140, 120 - y, color);
  for (let i = 1; i < sky.length; i++) {
    for (let x = i % 2; x < 140; x += 2) rect(x, sky[i][0] - 1, 1, 1, sky[i][1]);
  }
  const sun = 74 - Math.min(20, Math.floor(t * 8));
  const half = (dy, r) => Math.floor(Math.sqrt(r * r + r - dy * dy));
  for (const [r, color] of [[17, P.earth5], [13, P.lava4], [8, P.white]]) {
    for (let dy = -r; dy <= r; dy++) rect(98 - half(dy, r), sun + dy, half(dy, r) * 2 + 1, 1, color);
  }
  rect(14, 14, 24, 4, P.white); rect(19, 11, 12, 3, P.white);
  rect(96, 22, 20, 3, P.white); rect(100, 20, 9, 2, P.white);
  for (let i = 0; i < 3; i++) { // pájaros
    const x = Math.floor(52 + i * 11 + (t * 6) % 40), y = 18 + i * 5 + Math.floor(t * 3 + i) % 2;
    for (const [dx, dy] of [[0, 0], [1, 1], [2, 0], [3, 1], [4, 0]]) rect(x + dx, y + dy, 1, 1, P.earth1);
  }
  for (let x = 0; x < 140; x += 4) {
    const hill = 8 + Math.round(Math.sin(x / 19) * 4 + hash(x, 64) * 2);
    rect(x, 78 - hill, 4, hill, P.leaf1);
  }
  c.drawImage(HEADFRAME, 6, 32);
  rect(0, 78, 140, 42, P.leaf1);
  rect(0, 78, 140, 2, P.leaf2);
  for (let i = 0; i < 40; i++) rect(Math.floor(hash(i, 65) * 138), 82 + Math.floor(hash(65, i) * 36), 2, 1, P.leaf2);
  const { before, after } = engrave(marks, slain);
  const cut = t >= 1.6;
  c.drawImage(cut ? after : before, 42, 70);
  for (const [x, side] of [[36, 1], [92, -1]]) { // manos y mangas
    rect(x, 96, 12, 14, P.void);
    rect(x + 1, 97, 10, 12, P.skin);
    for (const y of [100, 104]) rect(x + (side > 0 ? 7 : 1), y, 4, 1, P.earth3);
    rect(x - side * 3, 108, 12, 12, P.void);
    rect(x - side * 3 + 1, 109, 10, 11, P.teal);
  }
  const [x, y] = markLine(visibleMarks(marks) - 1);
  if (cut && t < 3.2) c.drawImage(TWINKLE[Math.floor(t * 6) % 2], 42 + x - 1, 70 + y - 3);
}

// Estampa del menú: la boca del pozo y las cinco zonas que hay debajo.
export function drawTitle(canvas) {
  const c = canvas.getContext('2d');
  const rect = (x, y, w, h, color) => { c.fillStyle = color; c.fillRect(x, y, w, h); };
  rect(0, 0, 140, 40, P.sky1);
  rect(0, 24, 140, 16, P.sky2);
  rect(14, 9, 24, 4, P.sky3);
  rect(106, 15, 20, 4, P.sky3);
  for (let x = 0; x < 140; x += 5) rect(x, 34 - Math.round(Math.sin(x / 17) * 3), 5, 10, P.leaf1);
  c.drawImage(HEADFRAME, 35, -6);
  TILES.forEach((tiles, zone) => {
    const y = 40 + zone * 10;
    rect(0, y, 140, 10, BACKGROUNDS[zone]);
    for (let col = 0; col < 7; col++) {
      if (col === 3) continue;
      c.drawImage(tiles[(col + zone) % 3], 0, 0, 20, 10, col * 20, y, 20, 10);
    }
  });
  rect(0, 40, 60, 2, P.leaf2);
  rect(80, 40, 60, 2, P.leaf2);
  c.drawImage(MINER[1][3], 65, 41);
  c.drawImage(ORES[3], 0, 0, 20, 10, 20, 50, 20, 10);
  c.drawImage(ORES[4], 0, 0, 20, 10, 100, 70, 20, 10);
  c.drawImage(ENEMIES[1][1][1][0], 64, 58);
  c.drawImage(ENEMIES[3][1][-1][0], 64, 73);
}
