// Paleta y sprites de POZO. Un píxel de arte son 2 unidades del juego.
// Todo se prepara una sola vez, al importar el módulo.
import { ZONES } from './game.js';

export const PALETTE = {
  void: '#0a0810', night: '#171124', panel: '#261c38', edge: '#4a3866', muted: '#c9bba6', dim: '#a096b0',
  white: '#fff8ea', yellow: '#ffd23f', red: '#ff4d5e', magenta: '#ff6fb5', cyan: '#4fe0ff', violet: '#b58cff',
  mint: '#5dffb0', skin: '#f2b488', teal: '#2e9c95', tealDark: '#1d5c66',
  earth1: '#3a2024', earth2: '#6b3a2a', earth3: '#9c5a33', earth4: '#cf8a4a', earth5: '#f0bd72',
  leaf1: '#3f7a4a', leaf2: '#8cc152', sky1: '#5fb7d4', sky2: '#a8e0e4', sky3: '#f4f1d8',
  stone1: '#23324a', stone2: '#3d5470', stone3: '#627d92', stone4: '#a9c0c2',
  bone1: '#6e6253', bone2: '#b3a284', bone3: '#eadfba',
  abyss1: '#15112a', abyss2: '#251e42', abyss3: '#4b3d78', rune: '#2fa58f',
  hell1: '#1c0a0e', hell2: '#3d1418', lava1: '#8a1f1c', lava2: '#e0481f', lava3: '#ff9a2e', lava4: '#ffe27a',
  // Tonos apagados, solo para los fondos.
  bgMine: '#4a2a2b', bgMineFar: '#57322e', bgMineLit: '#754332',
  bgFossil: '#1c2940', bgFossilFar: '#2a3b55', bgBone: '#1f1925', bgBoneFar: '#3b3138',
  bgAbyss: '#0d0b18', bgAbyssFar: '#1e1a36', bgHell: '#2a0c10', bgHellFar: '#4d1517',
  ossuary: '#4a3d45',
  cosmos1: '#060a1a', cosmos2: '#0f2038', cosmos3: '#1d4a63', bgCosmosFar: '#152c50', bgCosmosLit: '#3b3f86', aura: '#7dffe6',
  hole1: '#06030d', hole2: '#1d1033', hole3: '#4a2570', holeRim: '#ffd0a6', holeLip: '#b0457f', bgHoleFar: '#1c1030', bgHoleLit: '#5a2a5e',
  // Minerales: sombra, cuerpo y, en su caso, luz o borde.
  copper1: '#99401f', copper2: '#e8712f', copper3: '#ffbd85',
  iron1: '#424b66', iron2: '#7f8ba6', iron3: '#c5cede',
  silver1: '#7fa3c4', silver2: '#cde3f0',
  amethyst1: '#62208f', amethyst2: '#b448ee', amethyst3: '#efc0ff',
  obsidian: '#2b2142', obsidianRim: '#d6c8ff',
  ruby1: '#8c0630', ruby2: '#f5134c', ruby3: '#ff97aa', rubyRim: '#ffe3e8',
};
const P = PALETTE;

export const ZONE_NAMES = ['Mina', 'Fósiles', 'Osario', 'Abismo', 'Infierno', 'The Void', 'Horizonte'];
const LIMITS = ZONES.slice(1);
const BLEND = 24;

// 0..6; los decimales indican cuánto se ha fundido ya con la zona siguiente.
export const zoneAt = m => LIMITS.reduce((z, limit) => z + Math.max(0, Math.min(1, (m - limit + BLEND) / (2 * BLEND))), 0);
export const pickZone = (m, chance) => {
  const z = zoneAt(m);
  return Math.floor(z) + (chance < z % 1 ? 1 : 0);
};

export function hash(a, b = 0, c = 0) {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// Lienzo con primitivas de píxel entero: nada de trazados suavizados.
function paint(width, height, draw) {
  const canvas = makeCanvas(width, height);
  const c = canvas.getContext('2d');
  const rect = (x, y, w, h, color) => { c.fillStyle = color; c.fillRect(x, y, w, h); };
  const dot = (x, y, color) => rect(Math.round(x), Math.round(y), 1, 1, color);
  const line = (x0, y0, x1, y1, color, thick = 1) => {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= n; i++) rect(Math.round(x0 + (x1 - x0) * i / n), Math.round(y0 + (y1 - y0) * i / n), thick, thick, color);
  };
  const disc = (cx, cy, r, color) => {
    for (let y = -r; y <= r; y++) {
      const half = Math.floor(Math.sqrt(r * r + r - y * y));
      rect(cx - half, cy + y, half * 2 + 1, 1, color);
    }
  };
  draw({ rect, dot, line, disc, c });
  return canvas;
}

const KEY = {
  k: P.void, w: P.white, y: P.yellow, Y: P.earth4, r: P.red, R: P.lava1, o: P.lava3, O: P.lava2, l: P.lava4,
  s: P.skin, t: P.teal, T: P.tealDark, b: P.earth2, e: P.earth3, B: P.bone3, n: P.bone2, m: P.bone1,
  c: P.cyan, v: P.violet, V: P.abyss3, p: P.magenta, g: P.mint, q: P.stone3, Q: P.stone4, z: P.stone2,
};

function sprite(rows, key = KEY) {
  return paint(rows[0].length, rows.length, ({ dot }) => {
    rows.forEach((row, y) => [...row].forEach((ch, x) => { if (ch !== '.') dot(x, y, key[ch]); }));
  });
}

const mirror = source => paint(source.width, source.height, ({ c }) => {
  c.scale(-1, 1);
  c.drawImage(source, -source.width, 0);
});

const tint = (source, color) => paint(source.width, source.height, ({ c }) => {
  c.drawImage(source, 0, 0);
  c.globalCompositeOperation = 'source-in';
  c.fillStyle = color;
  c.fillRect(0, 0, source.width, source.height);
});

const facing = frames => ({ 1: frames, [-1]: frames.map(mirror) });

// --- Minero (10x14, mirando a la derecha) ---
const HEAD = [
  '...kkkk...',
  '..kyyyyk..',
  '.kyyyyyykk',
  'kYYYYYYYww',
  '.kbsssssk.',
  '.kbsksskk.',
  '.kOsssssk.',
  '..kOOOOOk.',
];
const BODY = {
  stand: ['.kTtOOOtk.', 'kTTttttttk', 'kTktttTksk', '.kkTTTTTk.'],
  arms: ['sktTOOOtks', 'kttttttttk', '.kktttTkk.', '..kTTTTk..'],
  swing: ['.kTtOOOtk.', 'kTTtttttss', 'kTktttTkk.', '.kkTTTTTk.'],
};
const LEGS = {
  stand: ['..kTk.kTk.', '.kbbk.kbbk'],
  stepA: ['.kTk...kTk', 'kbbk...kbb'],
  stepB: ['...kTkTk..', '..kbbkbbk.'],
  fall: ['.kTk..kbbk', 'kbbk......'],
  jet: ['...kTTTk..', '...kbbbbk.'],
};
const miner = (body, legs) => sprite([...HEAD, ...BODY[body], ...LEGS[legs]]);
export const MINER = facing([
  miner('stand', 'stand'), // 0 quieto
  miner('stand', 'stepA'), // 1 andar
  miner('stand', 'stepB'), // 2 andar
  miner('arms', 'fall'), //   3 caer
  miner('stand', 'jet'), //   4 jetpack
  miner('stand', 'stand'), // 5 picar, pico arriba
  miner('swing', 'stand'), // 6 picar, golpe
]);
const tinted = color => ({ 1: MINER[1].map(f => tint(f, color)), [-1]: MINER[-1].map(f => tint(f, color)) });
export const MINER_HURT = tinted(P.red);
export const MINER_BLOCK = tinted(P.cyan); // golpe que no quita aire

// --- Muerte sin aire: manos al cuello, de rodillas y tendido ---
const PALE = HEAD.map((row, y) => (y > 3 ? row.replaceAll('s', 'Q') : row)); // cara sin color
const SHUT = PALE.map((row, y) => (y === 5 ? '.kbkkQkkk.' : row));
const CHOKE = ['.kTssOssk.', 'kTtttttTtk', '.kttttTtk.', '.kkTTTTTk.'];
export const MINER_DEAD = facing([
  sprite([...HEAD, ...CHOKE, ...LEGS.stepA]), // 0 ahogándose
  sprite([...PALE, ...CHOKE, ...LEGS.stepB]), // 1 ahogándose
  sprite(['..........', '..........', ...SHUT, '.kTssOssk.', 'kTtttttttk', 'kTkTTTTTkk', 'kbbbkkkbbk']), // 2 de rodillas
  sprite([ // 3 tendido: sobresale 2 px por cada lado, ya no colisiona
    ...Array(8).fill('..............'),
    '.......kkkkk..',
    '....kkkQQQYyk.',
    '..kkTttQkkYyyk',
    '.kTTTtOOQQYyyk',
    'kbbTktttOOYyk.',
    'kbbkkkkkkkkk..',
  ]),
]);
export const BUBBLES = [sprite(['.c.', 'c.c', '.c.']), sprite(['cc', 'cc'])];

export const PICK = facing([
  sprite(['.QQQ...', 'kkkeQQ.', '...ek.Q', '..ek..Q', '.ek....', 'ek.....']),
  sprite(['ee.....', '..ee.Q.', '....eQQ', '....QQe', '...QQ..', '..Q....']),
]);

export const FLAME = [
  sprite(['llll', 'oool', '.oo.', '.O..', '....']),
  sprite(['llll', 'looo', '.oo.', '.Oo.', '..O.']),
  sprite(['llll', 'oloo', 'ooO.', '..O.', '.R..']),
];

// --- Enemigos (12x12): [zona][0 andante, 1 volador][fotograma] ---
const WALKER_LEGS = [['.kk..kk..kk.'], ['..kk..kk..kk']];
const walker = rows => WALKER_LEGS.map(legs => sprite([...rows, ...legs]));
const flyer = (a, b) => [sprite(a), sprite(b)];

export const ENEMIES = [
  [ // Mina: escarabajo y murciélago
    walker([
      '....kkkk....', '..kkrrrrkk..', '.krrwwrrrrk.', '.krwrrrrrrk.', 'krrrrrrrrrrk', 'krrrrrrkkkkk',
      'krrrrrkwwkwk', 'kRrrrrkwkkkk', 'kRRrrrkwwwwk', '.kRRRRRkkkk.', '..kkkkkkkk..',
    ]),
    flyer([
      'kk........kk', 'kvk......kvk', 'kvvk.kk.kvvk', 'kvvvkvvkvvvk', 'kvvvvvvvvvvk', 'kvVvywvywVvk',
      'kvVvyyvyyVvk', 'kVkVvvvvVkVk', 'kk.kvwwvk.kk', '....kvvk....', '....kvvk....', '.....kk.....',
    ], [
      '....k..k....', '...kvkkvk...', '...kvvvvk...', '..kvvvvvvk..', '.kkvywvywkk.', 'kvvvyyvyyvvk',
      'kvvVvvvvVvvk', 'kvVkvwwvkVvk', 'kVk.kvvk.kVk', 'kVk.kvvk.kVk', 'kk...kk...kk', 'kk........kk',
    ]),
  ],
  [ // Fósiles: trilobites y ammonite flotante
    walker([
      '........k..k', '...kkkkk.kk.', '..krOrOrkkk.', '.krOkOkOkrrk', 'kOrkOkOkrrrk', 'krOkOkOkwwrk',
      'kOrkOkOkwkrk', 'krOkOkOkrrrk', 'kOrkOkOkrryk', 'krOkOkOkrrk.', '.kkkkkkkkkk.',
    ]),
    flyer([
      '...kkkkk....', '.kkvvvvvkk..', 'kvvkkkkvvvk.', 'kvkvvvvkvvk.', 'kvkvkkvkvvk.', 'kvkvkvvkvvkk',
      'kvvkkkkvywvk', 'kvvvvvvvyyvk', '.kkvvvvvvvk.', '...kkppppk..', '...kp.kp.kp.', '..kp.kp.kp..',
    ], [
      '...kkkkk....', '.kkvvvvvkk..', 'kvvkkkkvvvk.', 'kvkvvvvkvvk.', 'kvkvkkvkvvk.', 'kvkvkvvkvvkk',
      'kvvkkkkvywvk', 'kvvvvvvvyyvk', '.kkvvvvvvvk.', '...kkppppk..', '..kp.kp.kp..', '...kp.kp.kp.',
    ]),
  ],
  [ // Osario: calavera con patas y calavera alada
    walker([
      '...kkkkkk...', '..kBBBBBBk..', '.kBBBBBBBBk.', 'kBBBBBBBBBBk', 'kBBkkkBkkkBk', 'kBBkrrBkrrBk',
      'kBBkrkBkrkBk', 'knBBBBkkBBBk', '.knnBBBBBBk.', '..knBkBkBk..', '..kkkkkkkk..',
    ]),
    flyer([
      'kk........kk', 'kvk.kkkk.kvk', 'kvvkBBBBkvvk', 'kvvBBBBBBvvk', 'kvkBkkBkkBvk', '.vkBkpBkpBk.',
      '..kBBBkBBBk.', '...kBkBkBk..', '...kkkkkkk..', '....kvvk....', '.....kv.....', '.....kk.....',
    ], [
      '....kkkk....', '...kBBBBk...', '..kBBBBBBk..', '..kBBBBBBk..', '.kkBkkBkkBk.', 'kvkBkpBkpBkk',
      'kvvBBBkBBBvk', 'kvvkBkBkBvvk', 'kvk.kkkkkkvk', 'kk..kvvk..kk', '.....kv.....', '.....kk.....',
    ]),
  ],
  [ // Abismo: el que mira y ojo flotante
    walker([
      '.k........k.', 'krk..kk..krk', '.krkkrrkkrk.', '..krrrrrrk..', '.krrkkkkrrk.', 'krrkwwwwkrrk',
      'krkwwwkkwkrk', 'krrkwwkkkrrk', 'krrrkkkkrrrk', 'kRrrwrwrwrRk', '.kRRRRRRRRk.',
    ]),
    flyer([
      '....kkkk....', '..kkvvvvkk..', '.kvvwwwwvvk.', 'kvvwwwwwwvvk', 'kvwwwpppwwvk', 'kvwwwpkkpwvk',
      'kvvwwpkkpvvk', '.kvvwwppvvk.', '..kkvvvvkk..', '.kvkvkkvkvk.', '.kv.kv.vk.vk', 'kv..kv.vk..v',
    ], [
      '....kkkk....', '..kkvvvvkk..', '.kvvwwwwvvk.', 'kvvwwwwwwvvk', 'kvwwwpppwwvk', 'kvwwwpkkpwvk',
      'kvvwwpkkpvvk', '.kvvwwppvvk.', '..kkvvvvkk..', '.kvkvkkvkvk.', 'kv.kv..kv.vk', '.kv.kvvk.vk.',
    ]),
  ],
  [ // Infierno: diablillo de magma y calavera en llamas
    walker([
      'kk........kk', 'klk......klk', 'kookkkkkkook', '.koOOOOOOok.', 'kOOOOOOOOOOk', 'kOOllOOllOOk',
      'kOOOlOOlOOOk', 'kOOOOOOOOOOk', 'kOOklwlwlkOk', 'kRROkkkkORRk', '.kRRRRRRRRk.',
    ]),
    flyer([
      '..o...o.....', '..oo.oo..o..', '.Ooooooo.oO.', '.OoBBBBBooO.', 'OoBBBBBBBoO.', 'OoBkkBkkBoOO',
      'OoBkrBkrBoO.', 'OOBBBkBBBoO.', '.OOBkBkBOO..', '..OOOOOOO...', '...ROOOR....', '.....R......',
    ], [
      '......o.....', '...o.oo..o..', '..oooooooo..', '.OoBBBBBooO.', '.oBBBBBBBoOO', 'OoBkkBkkBoO.',
      'OoBkrBkrBoO.', '.OBBBkBBBoOO', '.OOBkBkBOOO.', '..OOOOOOOO..', '....ROOR....', '....R.......',
    ]),
  ],
  [ // The Void: ídolo de un solo ojo y medusa
    walker([
      '.....gg.....', '....kggk....', '...kvvvvk...', '..kvVVVVvk..', '.kvVkkkkVvk.', 'kvVkrrrrkVvk',
      'kvVkrwwrkVvk', 'kvVVkkkkVVvk', 'kvgVVggVVgvk', '.kvVgVVgVvk.', '..kkkkkkkk..',
    ]),
    flyer([
      '....kkkk....', '..kkppppkk..', '.kpppwwpppk.', 'kppkkppkkppk', 'kpkrrkkrrkpk', 'kppkkppkkppk',
      'kvppppppppvk', '.kvkvkkvkvk.', '.g.g.gg.g.g.', 'g..g.gg.g..g', 'g.g..gg..g.g', '..g......g..',
    ], [
      '....kkkk....', '..kkppppkk..', '.kpppwwpppk.', 'kppkkppkkppk', 'kpkrrkkrrkpk', 'kppkkppkkppk',
      'kvppppppppvk', '.kvkvkkvkvk.', '.g.g.gg.g.g.', '..gg.gg.gg..', '.g..g..g..g.', '.g..g..g..g.',
    ]),
  ],
  [ // Horizonte: eco de un minero y singularidad errante
    walker([
      '....kkkk....', '..kkvvvvkk..', '.kvvllvvvvk.', '.kvvvvvvvVk.', 'kvvvvvvvvVVk', '.kkrrkkrrkk.', '.kkrrkkrrkk.',
      '.kkkkkkkkkk.', '.kVVVVVVVVk.', 'kVkVVVVVVkVk', '.kkVVVVVVkk.',
    ]),
    flyer([
      '....vvvv....', '..vvkkkkvv..', '.vkkkkkkkkv.', '.vkrrkkrrkv.', 'ovkrrkkrrkvo', 'oollllllllOo', '.OOoolloOOO.',
      '.vkkkkkkkkv.', '..vvkkkkvv..', '....vvvv....', '...o....o...', '..o......o..',
    ], [
      '....vvvv....', '..vvkkkkvv..', '.vkkkkkkkkv.', '.vkrrkkrrkv.', '.vkrrkkrrkv.', 'oolllllllloo', 'OOOoollooOOO',
      '.vkkkkkkkkv.', '..vvkkkkvv..', '....vvvv....', '..o......o..', '.....oo.....',
    ]),
  ],
].map(zone => zone.map(facing));

// Ojos: lo único que se ve de un enemigo fuera del haz. Rectángulos [x, y, ancho, alto] mirando a la derecha,
// con la misma forma [zona][tipo][fotograma] que ENEMIES.
const same = eyes => [eyes, eyes];
const EYES = [
  [same([[7, 6, 2, 2], [10, 6, 1, 2]]), [[[4, 5, 2, 2], [7, 5, 2, 2]], [[4, 4, 2, 2], [7, 4, 2, 2]]]],
  [same([[8, 5, 2, 2], [11, 5, 1, 2]]), same([[8, 6, 2, 2], [11, 6, 1, 2]])],
  [same([[4, 6, 2, 2], [8, 6, 2, 2]]), same([[4, 4, 2, 2], [7, 4, 2, 2]])],
  [same([[4, 5, 2, 3], [6, 5, 2, 1]]), same([[5, 4, 3, 1], [4, 5, 2, 2], [8, 5, 1, 2], [5, 7, 3, 1]])],
  [same([[3, 5, 2, 2], [7, 5, 2, 2]]), same([[3, 5, 2, 2], [6, 5, 2, 2]])],
  [same([[4, 5, 4, 2]]), same([[3, 4, 2, 1], [7, 4, 2, 1]])],
  [same([[3, 5, 2, 2], [7, 5, 2, 2]]), same([[3, 3, 2, 2], [7, 3, 2, 2]])],
];
export const ENEMY_EYES = EYES.map(zone => zone.map(frames => facing(frames.map(eyes => paint(12, 12, ({ rect }) => {
  for (const [x, y, w, h] of eyes) rect(x, y, w, h, P.red);
})))));

// --- Vetas: cada mineral tiene su silueta además de su color ---
// En el orden de MINERALS. Máscara: o luz, # cuerpo, x sombra. El borde es oscuro salvo en los
// minerales que se perderían sobre su fondo (obsidiana en el abismo, rubí en el infierno).
const ORE_STYLES = [
  { // Cobre: pepita redonda
    colors: [P.copper3, P.copper2, P.copper1],
    mask: ['..oo...', '.oo##..', '.o####.', 'o#####x', '#####xx', '.##xxx.', '..xx...'],
  },
  { // Hierro: cubo
    colors: [P.iron3, P.iron2, P.iron1],
    mask: ['..ooooo', '.ooooox', '#####xx', '#o###xx', '#####xx', '#####x.', 'xxxxx..'],
  },
  { // Plata: dos lingotes
    colors: [P.white, P.silver2, P.silver1],
    mask: ['.oooo..', 'o####x.', 'xxxxxx.', '.......', '..oooo.', '.o####x', '.xxxxxx'],
  },
  { // Oro: estrella
    colors: [P.lava4, P.yellow, P.earth4],
    mask: ['...o...', '..oo#..', 'ooo##xx', '.o###x.', '..###..', '.##.xx.', '.x...x.'],
  },
  { // Amatista: racimo de puntas
    colors: [P.amethyst3, P.amethyst2, P.amethyst1],
    mask: ['...o...', '..oo#..', '..o#x..', 'o.o#x.o', 'oxo#xo#', 'o#o#x#x', 'xxxxxxx'],
  },
  { // Obsidiana: lasca en diagonal, negra con borde claro
    colors: [P.violet, P.obsidian, P.night], rim: P.obsidianRim, glint: P.violet,
    mask: ['....o..', '...o##.', '..o###.', '.#####x', '.####xx', '###xx..', '##.....'],
  },
  { // Rubí infernal: gema tallada, con borde claro
    colors: [P.ruby3, P.ruby2, P.ruby1], rim: P.rubyRim,
    mask: ['.......', '.oo###.', 'oo####x', 'xxxxxxx', '.##xxx.', '..#xx..', '...x...'],
  },
];

// Materia oscura: un aspa de cuatro puntas con el corazón negro. No es redonda, para no parecer un agujero negro.
// Va aparte: no es uno de los siete del sello.
const WILD_STYLE = {
  colors: [P.white, P.magenta, P.void], glint: P.holeRim,
  mask: ['##...##', '###.###', '.##x##.', '..xox..', '.##x##.', '###.###', '##...##'],
};
const ALL_ORES = [...ORE_STYLES, WILD_STYLE]; // en el orden de STOCK

function outlined({ colors: [light, main, dark], mask, rim = P.void }) {
  const tones = { o: light, '#': main, x: dark };
  return paint(9, 9, ({ dot }) => {
    const on = (x, y) => mask[y]?.[x] !== undefined && mask[y][x] !== '.';
    for (let y = 0; y < 9; y++) {
      for (let x = 0; x < 9; x++) {
        if (on(x - 1, y - 1)) dot(x, y, tones[mask[y - 1][x - 1]]);
        else if (on(x, y - 1) || on(x - 2, y - 1) || on(x - 1, y) || on(x - 1, y - 2)) dot(x, y, rim);
      }
    }
  });
}

export const ORE_ICONS = ALL_ORES.map(outlined);
export const ORES = ORE_ICONS.map(icon => paint(20, 20, ({ c }) => {
  c.drawImage(icon, 1, 3);
  c.drawImage(icon, 10, 10);
}));
export const ORE_GLINTS = ALL_ORES.map(({ colors, glint = colors[1] }) => glint);

// --- Reliquias (14x14), en el orden de RELICS (src/lore.js) ---
export const RELIC_ICONS = [
  [ // farol de barro
    '......kk......', '.....kYYk.....', '......kk......', '....kkeekk....', '..kkeYYYYekk..', '..kkkkkkkkkk..', '..keklllOkek..',
    '..keklwlOkek..', '..keklllOkek..', '..kekOOOOkek..', '..kkkkkkkkkk..', '..keYYYYYYek..', '...kbbbbbbk...', '....kkkkkk....',
  ],
  [ // cuenco con marcas
    '..............', '..............', '..............', '..............', '.kkkkkkkkkkkk.', 'kBBBBBBBBBBBBk', 'kekbbbbbbbbkek',
    'keekkkkkkkkeek', '.kYkYkYkYkYek.', '.keYkYkYkYkek.', '..keeeeeeeek..', '...kkeeeekk...', '.....kkkk.....', '..............',
  ],
  [ // muñeca de trapo
    '....kkkkkk....', '...keeeeeek...', '..keesssseek..', '..keskssksek..', '..kessssssek..', '...kssrrssk...', '....kkkkkk....',
    '.kkkttttttkkk.', 'kssktttyttkssk', '.kk.kttttk.kk.', '...kttytttk...', '...kTTTTTTk...', '...kssk.kssk..', '...kkkk.kkkk..',
  ],
  [ // collar de amonites
    '.nn........nn.', '.n..........n.', '.kk........kk.', 'kQqk......kqQk', '.kk........kk.', '..n........n..', '...n.kkkk.n...',
    '....kQQQQk....', '...kQzzzzQk...', '...kQzQQzQk...', '...kQzQzzQk...', '...kQzQQQQk...', '....kQzzzQk...', '.....kkkkk....',
  ],
  [ // tablilla del aliento
    '...kkkkkkkk...', '..kQQQQQQQQk..', '.kQqqqqqqqqQk.', '.kqzzqzzzqzqk.', '.kqqqqqqqqqqk.', '.kqzqzzqzzqqk.', '.kqqqqqqqqqqk.',
    '.kqzzzqzqzzqk.', '.kqqqqqqqqqqk.', '.kqzqzzqzzqqk.', '.kqqqqqqqqqqk.', '.kqzzqzzqzzqk.', '.kzzzzzzzzzzk.', '..kkkkkkkkkk..',
  ],
  [ // mapa sin fondo
    '..............', '.kk........kk.', 'kYekkkkkkkkeYk', 'kYeBBBBBBBBeYk', 'kYeBbbbBBBBeYk', 'kYeBBBbBBrBeYk', 'kYeBbbbbbBBeYk',
    'kYeBbBBBbBBeYk', 'kYeBbBBBbbbeYk', 'kYeBBBBBBBBeYk', 'kYekkkkkkkkeYk', '.kk........kk.', '..............', '..............',
  ],
  [ // máscara de hueso
    '....kkkkkk....', '..kkBBBBBBkk..', '.kBBBBmmBBBBk.', '.kBBBBBmBBBBk.', 'kBkkkBBBBkkkBk', 'kBkkkkBBkkkkBk', 'kBBkkBBBBkkBBk',
    'kBBBBBkkBBBBBk', '.kBBBkkkkBBBk.', '.knBBBBBBBBnk.', '..knkBkBkBnk..', '..knBBBBBBnk..', '...kknnnnkk...', '.....kkkk.....',
  ],
  [ // campana sin badajo
    '......kk......', '.....kYYk.....', '.....k..k.....', '....kkkkkk....', '...kylyyyYk...', '...kylyyyYk...', '..kylyyyyyYk..',
    '..kylyyyyyYk..', '..kylyyyyyYk..', '.kylyyyyyyyYk.', 'kyyyyyyyyyyyYk', 'kYYYYYYYYYYYYk', 'kkkkkkkkkkkkkk', '..............',
  ],
  [ // llave de costilla
    '...kkkk.......', '..kBBBBk......', '.kBkkkkBk.....', '.kBk..kBk.....', '.kBk..kBk.....', '.kBBkkBBk.....', '..kBBBBk......',
    '...kkkBBk.....', '......kBBk....', '.......kBBk...', '........kBBkk.', '.......kBkBBBk', '......kBk.kBBk', '.......k...kk.',
  ],
  [ // ojo de obsidiana
    '..............', '..............', '.....vvvv.....', '...vvkkkkvv...', '..vkkkVVkkkv..', '.vkkVvvvvVkkv.', 'vkkVvkkkkvVkkv',
    'vkkVvkwkkvVkkv', '.vkkVvvvvVkkv.', '..vkkkVVkkkv..', '...vvkkkkvv...', '.....vvvv.....', '..............', '..............',
  ],
  [ // última carta
    '..............', '..............', 'kkkkkkkkkkkkkk', 'kBkBBBBBBBBkBk', 'kBBkBBBBBBkBBk', 'kBBBkBBBBkBBBk', 'kBBBBkrrkBBBBk',
    'kBBBBrRRrBBBBk', 'kBBBnkrrknBBBk', 'kBBnBBkkBBnBBk', 'kBnBBBBBBBBnBk', 'kkkkkkkkkkkkkk', '..............', '..............',
  ],
  [ // corona hundida
    '..............', '......kk......', '.....kyyk.....', '.k...kyyk...k.', 'kyk..kyyk..kyk', 'kyyk.kyyk.kyyk', 'kyyykyyyykyyyk',
    'kyyyyyyyyyyyYk', 'kyrryyccyyrrYk', 'kyyyyyyyyyyyYk', 'kYYYYYYYYYYYYk', 'kkkkkkkkkkkkkk', '..z..zzz..z...', '.zz.zz...zzz..',
  ],
  [ // sello partido
    '....kkkk.kk...', '..kkrrrk.krkk.', '.krrrrrk.krrrk', '.krrRRk.kRRrrk', 'krrRRRk.kkRRrk', 'krrRRRRk.kRRrk', 'krrRRRk.kRRRrk',
    'krrRRRk.kkRRrk', 'krrRRRRk.kRRrk', '.krrRRk.kRRrrk', '.krrrrk.krrrk.', '..kkrrk.krkk..', '....kk.kkk....', '..............',
  ],
  [ // corazón de brasa
    '..............', '..kkk....kkk..', '.kOOOk..kOOOk.', 'kOoooOkkOOOOOk', 'kOollooOOOOORk', 'kOolloOORROORk', 'kOOooORRlROORk',
    'kOOOOORlOOORRk', '.kOOOORRlORRk.', '..kOOOORlRRk..', '...kOORlRRk...', '....kORRRk....', '.....kRRk.....', '......kk......',
  ],
  [ // casco de minero
    '..............', '..............', '....kkkkkk....', '..kkYYYYYYkk..', '.kYYYYYkYYYYk.', '.kYYkkkkkYYYk.', 'kYYYkllwkYkYYk',
    'kYYYklllkYkYYk', 'kYYYkkkkkYkYYk', 'kYkkYYYYYYYYYk', 'keeeeeeeeeeeek', 'kkkkkkkkkkkkkk', '.kbk......kbk.', '..............',
  ],
].map(rows => sprite(rows));
export const RELIC_SHADOWS = RELIC_ICONS.map(icon => tint(icon, P.earth2));

// Enterrada: una sola pieza grande en una hornacina con marco, distinta de las dos pepitas de una veta.
export const RELICS_BURIED = RELIC_ICONS.map(icon => paint(20, 20, ({ rect, c }) => {
  rect(2, 1, 16, 18, P.bone3);
  rect(1, 2, 18, 16, P.bone3);
  rect(2, 2, 16, 16, P.night);
  rect(3, 3, 14, 14, P.panel);
  c.drawImage(icon, 3, 3);
}));
export const TWINKLE = [sprite(['.w.', 'www', '.w.']), sprite(['..w..', '..y..', 'wywyw', '..y..', '..w..'])];

// --- Suelo (20x20, con 6 px de adornos colgando) ---
const GROUND = [
  { body: P.earth2, shade: P.earth1, speck: P.earth3, top: P.earth5, lip: P.earth4 },
  { body: P.stone2, shade: P.stone1, speck: P.stone3, top: P.stone4, lip: P.stone3 },
  { body: P.ossuary, shade: P.bgBone, speck: P.bone1, top: P.bone3, lip: P.bone2 },
  { body: P.abyss2, shade: P.abyss1, speck: P.abyss3, top: P.violet, lip: P.abyss3 },
  { body: P.hell2, shade: P.hell1, speck: P.lava1, top: P.lava3, lip: P.lava2 },
  { body: P.cosmos2, shade: P.cosmos1, speck: P.cosmos3, top: P.aura, lip: P.rune },
  { body: P.hole2, shade: P.hole1, speck: P.hole3, top: P.holeRim, lip: P.holeLip },
];

function groundTile(zone, variant) {
  const { body, shade, speck, top, lip } = GROUND[zone];
  return paint(20, 26, ({ rect, dot, line, disc }) => {
    rect(0, 0, 20, 20, body);
    for (let i = 0; i < 34; i++) {
      const x = Math.floor(hash(zone, variant, i) * 19), y = 5 + Math.floor(hash(i, zone, variant) * 13);
      rect(x, y, 2, 1, i % 3 ? shade : speck);
    }
    rect(0, 0, 20, 2, top);
    rect(0, 2, 20, 2, lip);
    for (let x = 0; x < 20; x++) if (hash(x, zone, variant) < 0.4) dot(x, 4, lip);
    rect(0, 18, 20, 2, shade);
    rect(19, 4, 1, 14, shade);

    if (zone === 0) {
      for (let x = 1; x < 20; x += 3) if (hash(x, variant, 9) < 0.5) dot(x, 0, P.leaf2);
      if (variant) { disc(5 + variant * 3, 11, 2, P.earth3); dot(4 + variant * 3, 10, P.earth4); }
      const x = 4 + variant * 6;
      line(x, 20, x + 2, 23, P.earth3);
      line(x + 2, 23, x + 1, 25, P.earth2);
    } else if (zone === 1) {
      line(9, 4, 9, 10, shade);
      line(0, 11, 19, 11, shade);
      line(4, 12, 4, 17, shade);
      if (variant === 1) { // amonites incrustado
        disc(13, 13, 4, shade); disc(13, 13, 3, P.stone4); disc(14, 13, 2, shade); disc(14, 14, 1, P.stone4);
      }
      if (variant === 2) for (let x = 6; x < 16; x += 2) line(x, 13, x + 1, 16, P.stone4);
    } else if (zone === 2) {
      const y = 8 + variant * 3;
      line(4, y, 14, y + 2, P.bone2, 2);
      disc(4, y, 1, P.bone2); disc(4, y + 2, 1, P.bone2); disc(15, y + 2, 1, P.bone2); disc(15, y + 4, 1, P.bone2);
      if (variant === 2) { disc(14, 8, 3, P.bone2); dot(13, 8, P.void); dot(15, 8, P.void); }
      if (variant === 0) line(10, 20, 10, 23, P.bone1, 2);
    } else if (zone === 3) {
      line(0, 10, 19, 10, shade);
      line(6 + variant * 3, 4, 6 + variant * 3, 9, shade);
      line(13 - variant * 3, 11, 13 - variant * 3, 17, shade);
      if (variant) { rect(2 + variant * 2, 13, 3, 1, P.rune); rect(3 + variant * 2, 12, 1, 4, P.rune); }
      if (variant === 2) line(16, 20, 16, 24, P.abyss3);
    } else if (zone === 5) { // constelación grabada y goteo de luz
      const stars = [[3, 8 + variant * 2], [8, 14 - variant], [13, 7 + variant], [17, 15 - variant * 2]];
      stars.slice(1).forEach(([x, y], i) => line(...stars[i], x, y, P.cosmos3));
      stars.forEach(([x, y], i) => dot(x, y, i === variant ? P.magenta : P.aura));
      const x = 5 + variant * 5;
      dot(x, 21, P.rune); dot(x, 23, P.aura);
    } else if (zone === 6) { // piedra torcida hacia un punto, que se deshace por debajo
      const cx = 6 + variant * 4;
      for (const r of [3, 6]) {
        for (let a = variant; a < variant + 4; a += 0.25) dot(cx + Math.cos(a) * r, 11 + Math.sin(a) * r * 0.7, P.hole3);
      }
      rect(cx - 1, 10, 3, 2, P.void);
      for (let i = 0; i < 5; i++) dot(hash(i, variant, 6) * 19, 20 + hash(variant, i, 6) * 5, i % 2 ? P.holeLip : P.hole3);
    } else {
      let x = 3 + variant * 5;
      for (let y = 4; y < 20; y += 3) {
        const next = x + Math.round(hash(y, variant) * 6) - 3;
        line(x, y, next, y + 3, P.lava2);
        dot(x, y, P.lava4);
        x = Math.max(1, Math.min(18, next));
      }
      if (variant === 1) { line(14, 20, 14, 22, P.lava2); dot(14, 24, P.lava3); }
    }
  });
}
export const TILES = GROUND.map((_, zone) => [0, 1, 2].map(variant => groundTile(zone, variant)));
export const EDGES = GROUND.map(g => g.top);

// Paredes del pozo, para cuando la pantalla es más ancha que la casilla 9x.
export const WALLS = GROUND.map(({ body, shade, speck }, zone) => paint(40, 40, ({ rect }) => {
  rect(0, 0, 40, 40, shade);
  for (let row = 0; row < 4; row++) {
    for (let col = -1; col < 4; col++) {
      const x = col * 12 + (row % 2) * 6 + Math.floor(hash(zone, row, col & 3) * 3);
      rect(x, row * 10 + 1, 10, 7, body);
      rect(x + 1, row * 10 + 1, 7, 1, speck);
    }
  }
}));

// --- Fondo del menú: la galería de la mina (roca viva y entibado de madera) ---
// Peñascos irregulares sobre tierra; la baldosa casa consigo misma por los cuatro lados.
const mineRock = paint(96, 96, ({ rect, dot }) => {
  const stones = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 6; col++) {
      stones.push({ x: col * 16 + (row % 2) * 8 + hash(col, row, 41) * 9, y: row * 12 + hash(row, col, 42) * 7, raised: hash(col, row, 43) < 0.65 });
    }
  }
  const wrap = d => d - Math.round(d / 96) * 96;
  // La piedra de cada píxel, o null en las juntas.
  const cells = Array.from({ length: 96 * 96 }, (_, i) => {
    let best = 999, next = 999, found;
    for (const s of stones) {
      const d = Math.hypot(wrap(i % 96 - s.x), wrap(Math.floor(i / 96) - s.y) * 1.35);
      if (d < best) [next, best, found] = [best, d, s];
      else if (d < next) next = d;
    }
    return next - best > 1.8 && found.raised ? found : null;
  });
  const at = (x, y) => cells[((y + 96) % 96) * 96 + (x + 96) % 96];
  rect(0, 0, 96, 96, P.earth1);
  for (let y = 0; y < 96; y++) {
    for (let x = 0; x < 96; x++) {
      const stone = at(x, y);
      if (stone) dot(x, y, at(x, y - 1) !== stone ? P.bgMineFar : P.bgMine);
      else if (at(x, y - 1)) dot(x, y, P.hell1); // sombra bajo cada piedra
      else if (hash(x, y, 44) < 0.025) dot(x, y, P.bgMineFar);
    }
  }
});

const minePost = paint(8, 64, ({ rect }) => {
  rect(0, 0, 8, 64, P.void);
  rect(1, 0, 6, 64, P.earth2);
  rect(2, 0, 1, 64, P.earth3);
  rect(6, 0, 1, 64, P.earth1);
  for (const [x, y, h] of [[4, 3, 14], [3, 24, 9], [5, 36, 17], [4, 56, 6]]) rect(x, y, 1, h, P.earth1);
  rect(0, 45, 8, 4, P.void); // abrazadera de hierro
  rect(1, 46, 6, 2, P.bone1);
  rect(3, 46, 1, 1, P.bone3);
});

const mineLintel = paint(40, 10, ({ rect }) => {
  rect(0, 0, 40, 10, P.void);
  rect(0, 0, 40, 8, P.earth2);
  rect(0, 0, 40, 2, P.earth3);
  for (const [x, y, w] of [[3, 3, 11], [22, 4, 9], [10, 6, 16], [34, 6, 6]]) rect(x, y, w, 1, P.earth1);
  rect(29, 1, 2, 6, P.void); // junta de dos tablones, con sus clavos
  rect(27, 3, 1, 2, P.bone2);
  rect(32, 3, 1, 2, P.bone2);
});

// --- Fondos: adornos apagados de cada zona ---
const lantern = lit => paint(27, 34, ({ rect, line, disc, c }) => {
  c.globalAlpha = 0.14; disc(13, 17, lit ? 13 : 12, P.lava3);
  c.globalAlpha = 0.2; disc(13, 17, lit ? 8 : 7, P.lava3);
  c.globalAlpha = 1;
  line(13, 0, 13, 11, P.earth1);
  rect(10, 12, 7, 2, P.earth1);
  rect(11, 14, 5, 6, P.earth4);
  rect(12, 15, 3, 4, P.earth5);
  rect(10, 20, 7, 2, P.earth1);
});
const LANTERNS = [lantern(true), lantern(false)];
// En el orden de las capas de #menu (index.html).
export const MENU_LAYERS = [LANTERNS[0], LANTERNS[0], mineLintel, minePost, minePost, mineRock];

const beam = paint(62, 66, ({ rect, line }) => {
  for (const x of [4, 50]) {
    rect(x, 6, 7, 60, P.bgMineFar);
    rect(x, 6, 2, 60, P.bgMineLit);
    for (let y = 14; y < 64; y += 13) rect(x + 3, y, 3, 1, P.earth1);
  }
  rect(0, 0, 62, 7, P.bgMineFar);
  rect(0, 0, 62, 2, P.bgMineLit);
  line(11, 22, 25, 7, P.bgMineFar, 3);
  line(47, 22, 33, 7, P.bgMineFar, 3);
});

const roots = seed => paint(40, 56, ({ line }) => {
  for (let r = 0; r < 4; r++) {
    let x = 8 + r * 8, y = 0;
    for (let i = 0; i < 6; i++) {
      const nx = x + Math.round(hash(seed, r, i) * 10) - 5, ny = y + 4 + Math.round(hash(r, i, seed) * 5);
      line(x, y, nx, ny, P.earth2, i < 2 ? 2 : 1);
      [x, y] = [nx, ny];
    }
  }
});

// Vetas de roca: estratos rectos, para que no parezcan nubes ni plataformas.
const rocks = color => paint(44, 12, ({ rect }) => {
  rect(8, 0, 22, 1, color);
  rect(20, 1, 18, 1, color);
  rect(0, 5, 17, 2, color);
  rect(12, 7, 14, 1, color);
  rect(24, 10, 20, 1, color);
});

const ammonite = paint(42, 42, ({ disc, line }) => {
  disc(21, 21, 20, P.bgFossilFar);
  for (let a = 0; a < 40; a++) {
    const t = a / 40 * Math.PI * 2;
    line(21 + Math.round(Math.cos(t) * 11), 21 + Math.round(Math.sin(t) * 11), 21 + Math.round(Math.cos(t + 0.3) * 19), 21 + Math.round(Math.sin(t + 0.3) * 19), a % 4 ? P.bgFossilFar : P.stone1);
  }
  let px = 21, py = 21;
  for (let a = 0; a < 90; a++) {
    const t = a / 7, r = a / 5;
    const x = Math.round(21 + Math.cos(t) * r), y = Math.round(21 + Math.sin(t) * r);
    line(px, py, x, y, P.stone2);
    [px, py] = [x, y];
  }
});

const footprints = paint(40, 60, ({ disc, line }) => {
  for (let i = 0; i < 3; i++) {
    const x = 9 + (i % 2) * 18, y = 50 - i * 20;
    disc(x, y, 4, P.bgFossilFar);
    for (const dx of [-7, 0, 7]) line(x, y - 2, x + dx, y - 9, P.bgFossilFar, 2);
  }
});

const skeleton = paint(84, 40, ({ rect, line }) => {
  const color = P.stone2;
  rect(2, 8, 16, 9, color); // cráneo alargado
  rect(5, 10, 3, 3, P.bgFossil);
  rect(2, 14, 12, 1, P.bgFossil);
  for (let x = 3; x < 13; x += 3) rect(x, 14, 1, 2, color);
  rect(4, 19, 13, 2, color);
  line(18, 13, 56, 17, color, 2);
  line(56, 17, 72, 26, color, 2);
  line(72, 26, 82, 23, color);
  for (let x = 24; x < 52; x += 5) { line(x, 15, x + 2, 24, color); line(x + 2, 24, x - 1, 30, color); }
  for (const x of [20, 52]) { line(x, 18, x - 3, 30, color, 2); line(x - 3, 30, x + 2, 36, color, 2); }
});

const ribcage = paint(96, 80, ({ rect, line }) => {
  rect(45, 0, 6, 80, P.bgBoneFar);
  for (let i = 0; i < 6; i++) {
    const y = 4 + i * 12, w = 44 - Math.abs(i - 2) * 6;
    for (const side of [-1, 1]) {
      const x = 47 + side * w;
      line(47 + side * 3, y, x - side * 8, y + 2, P.bgBoneFar, 3);
      line(x - side * 8, y + 2, x, y + 9, P.bgBoneFar, 3);
      line(x, y + 9, x - side * 6, y + 18, P.bgBoneFar, 2);
    }
    rect(43, y, 10, 3, P.bone1);
  }
});

const skull = paint(48, 52, ({ rect, disc }) => {
  disc(23, 22, 21, P.bgBoneFar);
  rect(12, 34, 24, 14, P.bgBoneFar);
  disc(14, 25, 6, P.bgBone); disc(33, 25, 6, P.bgBone);
  rect(22, 33, 4, 6, P.bgBone);
  for (let x = 16; x < 34; x += 5) rect(x, 42, 1, 6, P.bgBone);
});

const pile = paint(56, 22, ({ disc, line }) => {
  for (let i = 0; i < 16; i++) {
    const x = 4 + Math.floor(hash(i, 7) * 40), y = 8 + Math.floor(hash(7, i) * 10);
    const dy = Math.round(hash(i, i) * 8) - 4;
    line(x, y, x + 10, y + dy, P.bgBoneFar, 2);
    disc(x, y, 2, P.bgBoneFar);
  }
});

const column = paint(30, 90, ({ rect }) => {
  rect(6, 10, 18, 80, P.bgAbyssFar);
  for (const x of [10, 15, 20]) rect(x, 14, 1, 76, P.bgAbyss);
  rect(2, 8, 26, 5, P.bgAbyssFar);
  rect(6, 3, 8, 5, P.bgAbyssFar);
  rect(18, 6, 4, 2, P.bgAbyssFar);
  for (let y = 24; y < 80; y += 14) { rect(12, y, 6, 1, P.abyss3); rect(14, y - 2, 1, 6, P.abyss3); }
});

const arch = paint(74, 66, ({ rect, disc }) => {
  disc(36, 34, 34, P.bgAbyssFar);
  disc(36, 34, 23, P.bgAbyss);
  rect(2, 34, 12, 32, P.bgAbyssFar);
  rect(59, 34, 12, 32, P.bgAbyssFar);
  rect(14, 35, 45, 31, P.bgAbyss);
  for (const [x, y] of [[8, 28], [20, 10], [36, 4], [52, 10], [65, 28]]) { rect(x - 1, y, 3, 1, P.abyss3); rect(x, y - 1, 1, 4, P.abyss3); }
  for (let y = 0; y < 14; y++) rect(44 + Math.floor(y / 2), y, 2, 1, P.bgAbyss); // grieta
});

const spire = paint(40, 90, ({ rect, line }) => {
  for (let y = 0; y < 90; y++) {
    const half = Math.max(1, Math.round(y / 90 * 17 + hash(y >> 2, 3) * 3));
    rect(20 - half, y, half * 2, 1, P.bgHellFar);
  }
  line(20, 30, 17, 52, P.lava1); line(17, 52, 23, 70, P.lava1); line(23, 70, 20, 89, P.lava1);
});

const lavafall = shift => paint(12, 80, ({ rect }) => {
  rect(2, 0, 8, 80, P.bgHellFar);
  rect(4, 0, 4, 80, P.lava1);
  for (let y = shift; y < 80; y += 9) rect(4 + (y % 2) * 2, y, 2, 4, P.lava2);
  rect(0, 0, 12, 4, P.bgHellFar);
});

// The Void: planeta con anillo, monolito flotante, espiral y ojo.
const planet = paint(70, 50, ({ rect, dot, disc }) => {
  disc(35, 25, 17, P.bgCosmosFar);
  for (let y = 12; y < 40; y += 6) rect(24 + (y % 4), y, 20, 1, P.bgCosmosLit);
  for (let a = 0; a < 200; a++) {
    const t = a / 100 * Math.PI, x = Math.cos(t) * 33, y = Math.sin(t) * 7;
    if (y < 0 && Math.abs(x) < 17) continue; // por detrás
    dot(35 + x, 25 + y - x * 0.25, P.bgCosmosLit);
  }
});
const monolith = paint(26, 74, ({ rect, line }) => {
  rect(4, 4, 18, 58, P.bgCosmosFar);
  rect(4, 4, 2, 58, P.bgCosmosLit);
  line(4, 4, 13, 0, P.bgCosmosFar, 2); line(13, 0, 21, 4, P.bgCosmosFar, 2);
  for (let i = 0; i < 5; i++) {
    rect(10, 12 + i * 10, 7, 1, P.bgCosmosLit);
    rect(10 + i % 3 * 3, 10 + i * 10, 1, 5, P.bgCosmosLit);
  }
  for (const [x, y] of [[6, 65], [13, 70], [18, 66]]) rect(x, y, 3, 2, P.bgCosmosFar); // se deshace por abajo
});
const galaxy = paint(64, 44, ({ dot, disc }) => {
  for (let i = 0; i < 260; i++) {
    const r = i / 260 * 30, t = i / 26 + (i % 2) * Math.PI;
    dot(32 + Math.cos(t) * r, 22 + Math.sin(t) * r * 0.6, i % 5 ? P.bgCosmosFar : P.bgCosmosLit);
  }
  disc(32, 22, 3, P.bgCosmosLit);
});
const greatEye = paint(66, 36, ({ rect, disc }) => {
  for (let x = 0; x < 66; x++) {
    const half = Math.round(16 * Math.sin((x + 0.5) / 66 * Math.PI));
    rect(x, 18 - half, 1, half * 2, P.bgCosmosFar);
  }
  disc(33, 18, 11, P.bgCosmosLit); disc(33, 18, 8, P.cosmos1);
  rect(32, 8, 3, 20, P.bgCosmosLit);
});

// Horizonte: agujero negro lejano, apagado y sin borde continuo para no confundirlo con los que atraen;
// y lo que queda de la mina estirado hacia él.
const blackHole = paint(84, 60, ({ dot, disc }) => {
  const orbit = front => {
    for (let i = 0; i < 500; i++) {
      const t = i / 250 * Math.PI, r = 18 + hash(i, 81) * 23;
      if (Math.sin(t) > 0 === front) dot(42 + Math.cos(t) * r, 30 + Math.sin(t) * r * 0.25 - Math.cos(t) * r * 0.2, P.bgHoleFar);
    }
  };
  orbit(false);
  disc(42, 30, 13, P.bgHoleFar); disc(42, 30, 12, P.void);
  orbit(true);
});
const tornBeam = paint(74, 80, ({ c }) => {
  for (let y = 0; y < 66; y++) {
    const pull = (y / 66) ** 2;
    c.drawImage(beam, 0, y, 62, 1, 6 + pull * 26, y * 1.2, 62 * (1 - pull * 0.85), 1);
  }
  c.globalCompositeOperation = 'source-atop';
  c.fillStyle = P.bgHoleLit;
  c.fillRect(0, 0, 74, 80);
});
const lens = paint(60, 60, ({ dot }) => {
  for (const [r, from] of [[28, 0], [22, 2], [15, 4]]) {
    for (let a = from; a < from + 3.6; a += 0.03) dot(30 + Math.cos(a) * r, 30 + Math.sin(a) * r, r === 22 ? P.bgHoleLit : P.bgHoleFar);
  }
});

// Cada zona: lista de adornos; un adorno puede tener varios fotogramas.
export const DECOR = [
  [[beam], [roots(1)], [roots(2)], LANTERNS, LANTERNS, [rocks(P.bgMineFar)]],
  [[ammonite], [ammonite], [footprints], [skeleton], [skeleton], [rocks(P.bgFossilFar)]],
  [[ribcage], [ribcage], [skull], [skull], [pile], [pile]],
  [[column], [column], [arch], [arch], [rocks(P.bgAbyssFar)]],
  [[spire], [spire], [lavafall(0), lavafall(3), lavafall(6)], [rocks(P.bgHellFar)]],
  [[planet], [monolith], [monolith], [galaxy], [greatEye]],
  [[blackHole], [blackHole], [tornBeam], [lens]],
];
export const BACKGROUNDS = [P.bgMine, P.bgFossil, P.bgBone, P.bgAbyss, P.bgHell, P.cosmos1, P.hole1];

// --- Superficie ---
export const HEADFRAME = paint(70, 46, ({ rect, line, disc }) => {
  line(8, 45, 24, 4, P.earth2, 4);
  line(58, 45, 42, 4, P.earth2, 4);
  rect(20, 3, 30, 5, P.earth3);
  rect(20, 3, 30, 1, P.earth5);
  line(18, 24, 50, 24, P.earth3, 2);
  line(17, 30, 46, 22, P.earth2);
  disc(35, 14, 6, P.void); disc(35, 14, 5, P.bone1); disc(35, 14, 2, P.void);
  line(35, 20, 35, 30, P.void);
});

// --- Iconos ---
export const ICON_AIR = sprite(['..kkk..', '.kccck.', 'kcwccck', 'kcwccck', 'kccccck', '.kccck.', '..kkk..']);
// Con el jetpack encendido sustituye al del aire: llama.
export const ICON_BURN = sprite(['...k...', '..kOk..', '.kOok..', 'kOoloOk', 'kOllloO', '.kOloOk', '..kkk..']);

// Reto diario: banderín de competición y, mientras toca esperar, reloj de arena.
export const ICON_CHALLENGE = sprite(['kkkkkkkk', 'kQcccccc', 'kQcwwccc', 'kQcccck.', 'kQcck...', 'kQk.....', 'kQk.....', 'kkk.....']);
export const ICON_WAIT = sprite(['kkkkkkk.', 'kQQQQQk.', '.kyyyk..', '..kyk...', '..kQk...', '.kQyQk..', 'kQyyyQk.', 'kkkkkkk.']);

export const UPGRADE_ICONS = {
  pick: sprite(['..kkkkk...', '.kQQQQQk..', '..kkkeQQk.', '....kekQQk', '...kek.kQk', '..kek..kQk', '.kek....k.', 'kek.......', 'kk........', '..........']),
  jet: sprite(['.kkk..kkk.', 'kQqqkkQqqk', 'kQqqOOQqqk', 'kQqqOOQqqk', 'kQqqkkQqqk', 'kkkkkkkkkk', '.kOk..kOk.', '.olo..olo.', '..o....o..', '..........']),
  lamp: sprite(['...kkkk...', '..k....k..', '.kkkkkkkk.', '.kyllllyk.', '.kyllwlyk.', '.kyllllyk.', '.kyyllyyk.', '.kkkkkkkk.', 'keeeeeeeek', 'kkkkkkkkkk']),
  suit: sprite(['...kkkk...', '..kQQQQk..', '.kQccccQk.', '.kQcwccQk.', '.kQQQQQQk.', 'kkktOOtkkk', 'kttttttttk', 'ktkttttktk', 'kkktttTkkk', '..kkkkkk..']),
  tank: sprite(['....kk....', '...kQQk...', '..kkkkkk..', '.kccccccTk', '.kcwcccTk.', '.kcwcccTk.', '.kwwwwwwk.', '.kccccTTk.', '.kccccTTk.', '..kkkkkk..']),
  boots: sprite(['..kkkkk...', '..kYYYYk..', '..keQeek..', '..keeQek..', '..keQeek..', '..keeeekk.', '.keeeeeeYk', 'keeeeeeeek', 'kbbbbbbbbk', '.kk.kk.kk.']),
  helmet: sprite(['..........', '...kkkk...', '..kyyyyk..', '.kyklwkyk.', '.kykllkyk.', 'kyyykkyyYk', 'kyyyyyyyYk', 'kkkkkkkkkk', 'kYYYYYYYYk', '.kkkkkkkk.']),
  basket: sprite(['...kkkk...', '..k....k..', '.k.kk...k.', '.kkcckyyk.', 'kkkkkkkkkk', 'kYeYeYeYek', 'keYeYeYeYk', '.kYeYeYek.', '.keYeYeYk.', '..kkkkkk..']),
};

// --- Dones (14x14), con las claves de GIFTS. Cada uno tiene su silueta. ---
export const GIFT_ICONS = {
  breath: sprite([ // burbuja con alas que vuelve a subir
    '..............', '......kk......', '.....kyyk.....', 'kk..kyyyyk..kk', 'kwk..kyyk..kwk', 'kwwk.kkkk.kwwk', 'kQwwkcccckwwQk',
    '.kQkcwwccckQk.', '..kkcwcccckk..', '...kccccTTk...', '....kTTTTk....', '.....kkkk.....', '..............', '..............',
  ]),
  breaker: sprite([ // coraza partida por un rayo
    '..............', '.kkkkkkyykkkk.', 'kQQQQQkyykQQQk', 'kQwqqkyykqqqzk', 'kQwqkyykqqqqzk', 'kQqqkyyyykqqzk', 'kQqqqkkyykqqzk',
    '.kqqqqkyykqzk.', '.kqqqkyykqqzk.', '..kqqkykqqzk..', '...kqkykqzk...', '....kkkkzk....', '......kk......', '..............',
  ]),
  anchor: sprite([
    '.....kkkk.....', '....kQkkQk....', '....kQkkQk....', '.....kQQk.....', '..kkkkQQkkkk..', '..kQQQQQQQzk..', '..kkkkQqkkkk..',
    '.....kQqk.....', 'kk...kQqk...kk', 'kQk..kQqk..kzk', 'kQQk.kQqk.kzzk', '.kQqkkQqkkqzk.', '..kqqQQqqqzk..', '...kkkkkkkk...',
  ]),
  lift: sprite([ // jaula colgada de su polea
    '.....kkkk.....', '....kQqqzk....', '....kQkkzk....', '.....kkkk.....', '......kk......', '.kkkkkkkkkkkk.', '.kyYYYYYYYYYk.',
    '.kQ.q.qq.q.Qk.', '.kQ.q.yy.q.Qk.', '.kQ.q.yy.q.Qk.', '.kQ.q.qq.q.Qk.', '.kyYYYYYYYYYk.', '.kYYYYYYYYYYk.', '.kkkkkkkkkkkk.',
  ]),
  heir: sprite([ // arcón
    '......w.......', '.....wyw...w..', '......w.......', '..kkkkkkkkkk..', '.kYeeeyyeeeYk.', 'kYeeeeyyeeeeYk', 'kyyyyyyyyyyyyk',
    'kkkkkkyykkkkkk', 'kYeeekllkeeeYk', 'kYeeekykkeeeYk', 'kYeeeekkeeeeYk', 'kyyyyyyyyyyyyk', 'kbbbbbbbbbbbbk', '.kkkkkkkkkkkk.',
  ]),
};
// El Ancla en pequeño, sobre el minero, cuando un agujero negro no puede con él.
export const ANCHOR_MARK = sprite(['..kkk..', '..kQk..', '.kkQkk.', '.kQQQk.', 'kkkQkkk', 'kQkQkQk', 'kQQQQQk', '.kkkkk.']);
// Marca del don elegido: se distingue sin mirar el color.
export const ICON_CHECK = sprite(['.......kk', '......kyk', '.....kyyk', 'kk..kyyk.', 'kyk.kyk..', 'kyykyyk..', '.kyyyk...', '..kyk....', '...k.....']);

// En la tienda, una mejora en el tope de la vuelta: la flecha que da contra el techo.
export const ICON_CAP = sprite(['yyyyyyyy', 'YYYYYYYY', '........', '...gg...', '..gggg..', '.gggggg.', '...gg...', '...gg...']);

// --- El sello ---
export const ORE_SHADOWS = ORE_ICONS.map(icon => tint(icon, P.earth2));

// Dónde va cada mineral en el medallón, en el orden de MINERALS: en círculo, empezando arriba.
const around = (center, radius) => ORE_STYLES.map((_, i) => {
  const angle = (i / ORE_STYLES.length - 0.25) * Math.PI * 2;
  return [center + Math.round(Math.cos(angle) * radius), center + Math.round(Math.sin(angle) * radius)];
});
export const SEAL_GEMS = around(24, 15);

// Medallón del menú (49x49): [sin forjar, forjado].
export const SEAL_RINGS = [false, true].map(forged => paint(49, 49, ({ disc }) => {
  disc(24, 24, 24, P.void);
  disc(24, 24, 23, forged ? P.yellow : P.bone1);
  disc(24, 24, 22, forged ? P.earth4 : P.earth1);
  disc(24, 24, 20, P.hell1);
  for (const [x, y] of SEAL_GEMS) { disc(x, y, 6, forged ? P.earth4 : P.earth3); disc(x, y, 5, P.void); }
  disc(24, 24, 6, forged ? P.yellow : P.earth3);
  disc(24, 24, 5, forged ? P.lava2 : P.void);
  if (forged) disc(24, 24, 2, P.lava4);
}));

// El sello en las manos (13x13).
export const SEAL = paint(13, 13, ({ disc, dot }) => {
  disc(6, 6, 6, P.void);
  disc(6, 6, 5, P.yellow);
  disc(6, 6, 4, P.earth4);
  around(6, 3).forEach(([x, y], i) => dot(x, y, ORE_GLINTS[i]));
  disc(6, 6, 1, P.lava4);
});

// --- Casco con sus rayas, en grupos de cinco (56x36) ---
const HELMET_MARKS = 30; // las que caben; el número exacto va escrito al lado
// Cuando no caben más, se borra el grupo más viejo: la última raya siempre se ve.
export const visibleMarks = n => (n <= HELMET_MARKS ? n : HELMET_MARKS - 4 + (n - 1) % 5);
// Extremos de la raya `i`.
export function markLine(i) {
  const x = 15 + Math.floor(i / 5) % 3 * 11, y = i < 15 ? 11 : 19;
  return i % 5 < 4 ? [x + (i % 5) * 2, y, x + (i % 5) * 2, y + 6] : [x - 1, y + 5, x + 7, y + 1];
}

// Vencido el Devorador, su ojo ocupa la lámpara.
const TROPHY = sprite([
  '....kkkkkk....', '..kkppppppkk..', '.kpllrrrrllpk.', 'kplwlrkkrlllpk',
  'kplllrkkrlllpk', '.kpllrrrrllpk.', '..kkppppppkk..', '....kkkkkk....',
]);
export const helmet = (marks, slain) => paint(56, 36, ({ rect, line, c }) => {
  const half = y => Math.round(25 * Math.sqrt(1 - ((27 - y) / 25) ** 2));
  for (let y = 3; y < 28; y++) rect(27 - half(y), y - 1, half(y) * 2 + 2, 2, P.void); // contorno primero
  for (let y = 3; y < 28; y++) {
    const w = half(y);
    rect(28 - w, y, w * 2, 1, P.yellow);
    rect(28 + w - 5, y, 5, 1, P.earth4);
  }
  rect(16, 5, 9, 1, P.lava4);
  rect(12, 7, 4, 1, P.lava4);
  if (slain) c.drawImage(TROPHY, 21, 0);
  else {
    rect(22, 0, 12, 7, P.void); // lámpara
    rect(23, 1, 10, 5, P.bone1);
    rect(25, 2, 6, 3, P.lava4);
  }
  rect(0, 27, 56, 7, P.void);
  rect(1, 28, 54, 5, P.earth4);
  rect(1, 28, 54, 1, P.lava4);
  rect(1, 32, 54, 1, P.earth2);
  for (let i = 0; i < visibleMarks(marks); i++) line(...markLine(i), P.earth1);
});

// Retrato del menú, debajo del casco compartido con la pantalla de rayas.
// Se prepara una sola vez; el casco se superpone con las rayas del guardado.
export const TITLE_MINER = paint(140, 90, ({ rect }) => {
  rect(0, 0, 140, 90, P.bgMine);
  // Cabeza y orejas.
  rect(48, 25, 44, 28, P.void);
  rect(45, 33, 5, 12, P.void);
  rect(90, 33, 5, 12, P.void);
  rect(47, 35, 4, 8, P.skin);
  rect(89, 35, 4, 8, P.skin);
  rect(50, 27, 40, 23, P.skin);
  rect(53, 48, 34, 5, P.skin);
  rect(50, 27, 5, 19, P.earth4);
  rect(57, 37, 4, 4, P.void);
  rect(79, 37, 4, 4, P.void);
  rect(64, 45, 12, 2, P.earth2);
  // Traje, tirantes y mochila.
  rect(42, 52, 56, 25, P.void);
  rect(38, 57, 6, 18, P.void);
  rect(96, 57, 6, 18, P.void);
  rect(40, 59, 5, 13, P.tealDark);
  rect(95, 59, 5, 13, P.tealDark);
  rect(44, 54, 52, 21, P.tealDark);
  rect(49, 54, 42, 17, P.teal);
  rect(56, 54, 6, 17, P.earth4);
  rect(78, 54, 6, 17, P.earth4);
  rect(62, 59, 16, 8, P.void);
  rect(64, 61, 12, 4, P.lava3);
  rect(44, 65, 8, 10, P.skin);
  rect(88, 65, 8, 10, P.skin);
  // Pantalón y botas.
  rect(50, 75, 40, 12, P.void);
  rect(52, 75, 15, 9, P.tealDark);
  rect(73, 75, 15, 9, P.tealDark);
  rect(47, 83, 21, 6, P.void);
  rect(72, 83, 21, 6, P.void);
  rect(49, 84, 17, 3, P.earth2);
  rect(74, 84, 17, 3, P.earth2);
});

// --- La puerta de los Hondos (180x240): piedra labrada y luz fría, nada del rojo del Infierno ---
// Las 20 primeras filas son el piso que se pisa; debajo ya no hay pozo.
const RUNES = [
  ['#...#', '.#.#.', '..#..', '..#..', '.###.'],
  ['.###.', '#...#', '#.#.#', '#...#', '.###.'],
  ['..#..', '.###.', '#.#.#', '..#..', '..#..'],
  ['#####', '....#', '.##.#', '.#..#', '.####'],
];

export const DOOR_ART = paint(180, 240, ({ rect, dot, disc }) => {
  const rune = (n, x, y, color) => RUNES[n % RUNES.length].forEach((row, dy) =>
    [...row].forEach((ch, dx) => { if (ch === '#') dot(x + dx, y + dy, color); }));
  rect(0, 0, 180, 240, P.night);
  // Sillares del fondo
  for (let y = 24; y < 240; y += 12) {
    rect(0, y, 180, 1, P.void);
    for (let x = (y % 24 ? 6 : 18); x < 180; x += 24) rect(x, y, 1, 12, P.void);
  }
  // Arco en tres anillos
  const rings = [[62, P.stone4], [60, P.stone2], [54, P.void], [53, P.rune], [51, P.tealDark], [47, P.void]];
  for (const [r, color] of rings) {
    disc(90, 92, r, color);
    rect(90 - r, 92, r * 2 + 1, 148, color);
  }
  // Las dos hojas
  rect(45, 92, 91, 148, P.stone1);
  disc(90, 92, 45, P.stone1);
  for (let y = 58; y < 240; y += 22) {
    for (const x of [50, 82, 97, 129]) { rect(x, y, 2, 2, P.stone3); dot(x + 1, y + 1, P.void); }
  }
  for (const [i, y] of [152, 174, 196].entries()) {
    rect(48, y - 4, 85, 1, P.stone2);
    for (let x = 54, n = i; x < 126; x += 12, n++) rune(n, x, y, i ? P.rune : P.mint);
  }
  rect(88, 47, 5, 193, P.void);
  rect(90, 47, 1, 193, P.mint);
  // El cierre: el mismo círculo de siete que el sello
  disc(90, 108, 29, P.void);
  disc(90, 108, 27, P.earth4);
  disc(90, 108, 25, P.yellow);
  disc(90, 108, 23, P.void);
  disc(90, 108, 21, P.tealDark);
  disc(90, 108, 19, P.night);
  ORE_STYLES.forEach((_, i) => {
    const angle = (i / 7 - 0.25) * Math.PI * 2;
    const x = 90 + Math.round(Math.cos(angle) * 14), y = 108 + Math.round(Math.sin(angle) * 14);
    disc(x, y, 3, P.rune);
    disc(x, y, 1, ORE_GLINTS[i]);
  });
  disc(90, 108, 7, P.teal);
  disc(90, 108, 5, P.void);
  // Dos guardianes tallados a los lados
  for (const x of [1, 153]) {
    rect(x, 24, 26, 216, P.void);
    rect(x + 1, 24, 24, 216, P.stone2);
    rect(x + 1, 24, 3, 216, P.stone3);
    disc(x + 13, 46, 11, P.stone4);
    rect(x + 2, 46, 23, 26, P.stone3);
    rect(x + 7, 41, 13, 18, P.void); // capucha
    rect(x + 8, 43, 11, 14, P.bone3);
    for (const eye of [9, 15]) { rect(x + eye, 47, 3, 2, P.void); dot(x + eye + 1, 47, P.cyan); }
    rect(x + 12, 52, 3, 4, P.bone2);
    rect(x + 10, 62, 7, 14, P.bone2); // manos juntas
    rect(x + 13, 62, 1, 14, P.void);
    for (let y = 86, n = 0; y < 236; y += 16, n++) {
      rect(x + 5, y - 4, 16, 1, P.stone1);
      rune(n, x + 11, y, n % 2 ? P.rune : P.mint);
    }
  }
  // Dintel: el suelo que se pisa
  rect(0, 0, 180, 24, P.void);
  rect(0, 0, 180, 20, P.stone2);
  rect(0, 0, 180, 1, P.white);
  rect(0, 1, 180, 1, P.cyan);
  rect(0, 2, 180, 2, P.stone4);
  rect(0, 17, 180, 2, P.tealDark);
  for (let col = 0; col < 9; col++) {
    const x = col * 20;
    rect(x, 4, 1, 13, P.void);
    rect(x + 1, 4, 1, 13, P.stone3);
    if (col === 4) continue;
    rect(x + 5, 5, 11, 11, P.night);
    rune(col, x + 8, 8, P.mint);
  }
  disc(90, 11, 8, P.void);
  disc(90, 11, 7, P.yellow);
  disc(90, 11, 5, P.void);
  dot(90, 11, P.cyan);
  rect(0, 22, 180, 2, P.stone3);
  // El pie se pierde en la negrura
  for (let y = 214; y < 240; y++) {
    const step = y < 222 ? 4 : y < 231 ? 2 : 1;
    for (let x = y % step; x < 180; x += step) dot(x, y, P.void);
  }
});

// La puerta en la sala del Devorador: una trampilla de cuatro casillas (80x20), lo que mide su piso.
export const DOOR_HATCH = paint(80, 20, ({ rect, dot, disc }) => {
  rect(0, 0, 80, 20, P.void);
  rect(1, 0, 78, 1, P.white);
  rect(1, 1, 78, 1, P.cyan);
  rect(1, 2, 78, 1, P.stone4);
  rect(1, 3, 78, 15, P.stone2);
  rect(1, 16, 78, 2, P.tealDark);
  for (const x of [1, 76]) { // herrajes en los cantos
    rect(x, 3, 3, 15, P.stone3);
    for (const y of [5, 13]) dot(x + 1, y, P.void);
  }
  [7, 19, 56, 68].forEach((x, n) => {
    rect(x - 2, 5, 9, 9, P.night);
    RUNES[n].forEach((row, dy) => [...row].forEach((ch, dx) => { if (ch === '#') dot(x + dx, 7 + dy, P.rune); }));
  });
  for (const x of [33, 46]) rect(x, 3, 1, 15, P.void);
  disc(40, 10, 8, P.void);
  disc(40, 10, 7, P.yellow);
  disc(40, 10, 5, P.night);
});
// Los siete huecos de su cierre, que se encienden mientras se cruza.
export const HATCH_GEMS = around(0, 4).map(([x, y]) => [40 + x, 10 + y]);

export const ICON_SHIELD = sprite(['kkkkkkk', 'kQwQQQk', 'kQwccQk', 'kQcccQk', 'kQcccQk', '.kQcQk.', '..kQk..', '...k...']);

// --- Texto: la misma fuente pixel en el canvas y en el menú, sin suavizado ---
const texts = new Map();
document.fonts?.load('8px Tiny5').then(() => texts.clear());

export function textSprite(text, color) {
  const id = `${color} ${text}`;
  let canvas = texts.get(id);
  if (canvas) return canvas;
  const probe = makeCanvas(1, 1).getContext('2d');
  probe.font = '8px Tiny5, monospace';
  canvas = makeCanvas(Math.max(1, Math.ceil(probe.measureText(text).width)), 10);
  const c = canvas.getContext('2d', { willReadFrequently: true });
  c.font = probe.font;
  c.fillStyle = color;
  c.fillText(text, 0, 8);
  const image = c.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = image.data[i] > 127 ? 255 : 0;
  c.putImageData(image, 0, 0);
  if (texts.size > 300) texts.clear();
  texts.set(id, canvas);
  return canvas;
}
