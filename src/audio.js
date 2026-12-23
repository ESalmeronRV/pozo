// Música, ambiente y efectos de POZO, sintetizados con Web Audio: no hay archivos de sonido.
// Importar el módulo no toca el navegador; todo empieza en initAudio().
import { STEP, DOOR_HOLD, LIFT_DEPTH, activePerks } from './game.js';

// ───────────────────────── Qué ha pasado en la partida ─────────────────────────

const PICK_EVERY = 10; // pasos de simulación entre dos picotazos
const LOW_AIR = 0.25; // el mismo umbral con el que parpadea el HUD
const CRITICAL_AIR = 0.1;

const zonesDone = found => activePerks(found).filter(Boolean).length;
// Gemas encendidas al cruzar la puerta: las mismas que dibuja src/scene.js.
const gemsLit = hold => Math.min(7, Math.floor(hold / DOOR_HOLD * 8));

// Devuelve dos funciones: before(g) antes de step() y after(g) después, que da los sucesos del paso.
// `found` son las reliquias que ya se tenían al empezar el descenso.
export function createWatcher(found = []) {
  let prev = null;
  let picking = 0;
  let alarm = 0;
  let wasCritical = false;
  let started = false;
  return {
    before(g) {
      prev = {
        boss: g.boss && { ...g.boss }, jumps: g.jumps,
        minerals: [...g.minerals], veins: g.veins, doubles: g.doubles, stomps: g.stomps, cracks: g.cracks, warps: g.warps, mining: g.mining, invulnerable: g.invulnerable,
        grounded: g.grounded, jetting: g.jetting, vy: g.vy, relics: g.relics.length, shield: g.shield, doorHold: g.doorHold,
        depth: g.depth, breath: g.breath,
        // Con Rompecorazas la coraza no deja cuenta propia: se mira quién la llevaba.
        armored: g.breaker ? g.enemies.filter(e => e.armor) : [],
      };
    },
    after(g) {
      const events = [];
      const add = (name, arg) => events.push({ name, arg });

      if (g.jetting !== prev.jetting) add('jet', g.jetting);
      if (!prev.grounded && g.grounded && prev.vy > 100) add('land', prev.vy);

      if (!g.mining) picking = 0;
      else if (picking-- <= 0) {
        add('pick', g.mining.relic !== undefined);
        picking = PICK_EVERY - 1;
      }

      // Montacargas: en el primer paso, cuando ya se ve el descenso.
      if (!started && prev.depth >= LIFT_DEPTH) add('lift');
      started = true;

      // Coraza y enemigo de una vez: un solo golpe, no 'crack' más 'stomp'.
      if (g.stomps > prev.stomps) add(prev.armored.some(e => !g.enemies.includes(e)) ? 'smash' : 'stomp');
      const revived = prev.breath && !g.breath;
      if (revived) add('breath');
      if (g.cracks > prev.cracks) add('crack');
      if (g.warps > prev.warps) add('warp');
      if (g.jumps > prev.jumps) add('jump');
      const felled = prev.boss && !g.boss;
      if (felled) {
        add('bossDown');
        if (g.seal) add('doorOpen');
      }
      else if (g.boss && prev.boss) {
        if (g.boss.hits < prev.boss.hits) add('bossHit', g.boss.hits);
        else if (g.boss.state !== prev.boss.state && ['wake', 'pull', 'aim', 'rest'].includes(g.boss.state)) add('boss', g.boss.state);
      }
      const relic = g.relics.length > prev.relics;
      if (g.veins > prev.veins || relic) add('break');
      // Un solo sonido por mineral, también cuando son dos unidades.
      const double = g.doubles > prev.doubles;
      g.minerals.forEach((n, i) => {
        const gained = n - prev.minerals[i];
        if (gained > 0 && !felled) add(double && gained > 1 ? 'double' : 'ore', i);
      });
      if (relic) {
        add('relic');
        // La tercera de una zona: además, la ventaja.
        if (zonesDone([...found, ...g.relics]) > zonesDone([...found, ...g.relics.slice(0, prev.relics)])) add('perk');
      }

      // Cruzar la puerta: una nota por gema. Soltar antes solo suena si ya había alguna encendida.
      const gems = gemsLit(g.doorHold), had = gemsLit(prev.doorHold);
      if (gems > had) add('gem', gems - 1);
      else if (had && !g.doorHold) add('doorCancel');

      // El golpe que para la ventaja no quita aire: suena a parada, no a daño.
      if (g.invulnerable > prev.invulnerable && g.invulnerable > 0) add(prev.shield && !g.shield ? 'block' : 'hurt');

      // Aviso de poco aire: al cruzar el umbral y después a intervalos, más seguidos al final.
      const air = g.oxygen / g.stats.tank;
      // Fuera de peligro la espera sigue corriendo: rondar el umbral no monta una sirena sobre otra.
      // Segundo aliento deja el aire aún bajo: el alivio suena solo y el aviso vuelve tras su espera entera.
      if (revived) alarm = Math.round(3 / STEP);
      else if (air >= LOW_AIR || g.over) alarm = Math.max(0, alarm - 1);
      else {
        const critical = air < CRITICAL_AIR;
        const wait = Math.round((critical ? 1.2 : 3) / STEP);
        // Al entrar en crítico el primero no espera al ritmo nuevo: 0,8 s como mucho.
        alarm = Math.min(alarm, critical && !wasCritical ? Math.round(0.8 / STEP) : wait);
        if (alarm-- <= 0) {
          add('alarm', critical);
          alarm = wait - 1;
        }
      }
      wasCritical = air < CRITICAL_AIR;
      return events;
    },
  };
}

// ───────────────────────────────── Partituras ──────────────────────────────────

// Notas en corcheas, 8 por compás (separados por |): 'A4' toca, '-' alarga y '.' calla.
// El tema es C G . E A - G . y cada zona lo cita en su modo.
const bars = text => text.trim().split('|').map(bar => bar.trim().split(/\s+/));

export const SCORES = {
  title: {
    bpm: 132,
    chords: 'C Am F G C Am F G F G Em Am C Am F C',
    melody: bars(`
      C5 G5 . E5 A5 - G5 . | E5 - C5 D5 E5 - . . | F5 A5 . F5 C6 - A5 . | G5 - F5 E5 D5 - . G4 |
      C5 G5 . E5 A5 - G5 . | C6 - B5 A5 E5 - . . | A5 G5 F5 A5 G5 - D5 E5 | F5 E5 D5 B4 C5 - . . |
      A5 - - A5 C6 - A5 F5 | B5 - - G5 D6 - B5 G5 | G5 E5 B4 E5 G5 - B5 - | A5 - E5 - C5 - . . |
      C5 G5 . E5 A5 - G5 . | E5 - C5 D5 E5 - G5 . | F5 A5 . F5 C6 - B5 D6 | C6 - - - . . G4 B4`),
    bass: 'r . o . f . o .', arp: '0 1 2 1 0 1 2 1', drums: 'k h s h k k s h',
  },
  // El amanecer del final: el tema principal, despacio, sin batería y con acordes sostenidos.
  dawn: {
    bpm: 92,
    warm: true,
    bass: 'r - - - f - - -', arp: '0 . 1 . 2 . 1 .', drums: '. . . . . . . .',
  },
  mine: {
    bpm: 144,
    chords: 'Dm C G Dm Dm C G Am F C Dm G F C G Am',
    melody: bars(`
      D5 A5 . F5 B5 - A5 . | G5 E5 C5 E5 G5 - E5 . | D5 G5 B5 G5 D6 - B5 . | A5 - F5 E5 D5 - A4 C5 |
      D5 A5 . F5 B5 - A5 . | C6 - G5 E5 G5 - C6 . | B5 A5 G5 B5 A5 G5 E5 G5 | A5 - E5 - C5 E5 A5 . |
      F5 - A5 C6 - A5 F5 . | E5 - G5 C6 - G5 E5 . | D5 F5 A5 D6 C6 A5 F5 A5 | B5 - G5 - D5 - . . |
      A5 - F5 C5 F5 - A5 . | G5 - E5 C5 E5 - G5 . | D5 E5 F5 G5 A5 B5 C6 D6 | E6 - - . E5 . A4 C5`),
    bass: 'r . f . r r f .', arp: '0 . 1 . 2 . 1 .', drums: 'k h s h k h s s',
  },
  fossil: {
    bpm: 104,
    echo: true,
    chords: 'Am F Dm E Am F Dm E F G Am Am Dm Am F E',
    melody: bars(`
      A4 E5 . C5 F5 - E5 . | . . C5 - A4 - . . | D5 - F5 . A5 - . . | G#5 - - . E5 . . . |
      A4 E5 . C5 F5 - E5 . | A5 . . F5 . . C5 . | D5 . F5 . A#5 - A5 - | B4 - - - G#4 - . . |
      . C5 F5 A5 - - . . | . D5 G5 B5 - - . . | C6 - B5 - A5 - E5 - | . . . . E5 . A5 . |
      F5 - D5 . A4 - . . | E5 - C5 . A4 - . . | A4 C5 F5 . E5 C5 . . | B4 . E5 . G#5 - . .`),
    bass: 'r - - . f - . .', arp: '0 . . 2 . . 1 .', drums: '. . h . . . h .',
  },
  bone: {
    bpm: 116,
    chords: 'Em F Em Dm C F Em Dm Am G Em F F G C F',
    melody: bars(`
      E4 B4 . G4 C5 - B4 . | A4 - F4 . . . . . | E4 B4 . G4 C5 - D5 . | F5 - E5 - . . . . |
      . . B4 . C5 . B4 . | A4 . F4 . A4 - . . | G4 - E4 . B3 - . . | D4 - F4 - E4 - . . |
      E5 . . D5 . . C5 . | B4 - - . . . F4 G4 | E4 B4 . G4 C5 - B4 . | . . . . F4 E4 . . |
      C5 . B4 . A4 . F4 . | G4 - - - . . . . | E4 . F4 . G4 . A4 . | F4 - E4 - - - . .`),
    bass: 'r . . r . . f .', arp: '0 . . . . . . .', drums: 'x . x x . x k x',
  },
  abyss: {
    bpm: 66,
    echo: true,
    level: 0.45, // casi silencio
    chords: 'Cm Cm Cm Cm G# G# Cm Cm Fm Fm Cm Cm C# C# Cm Cm',
    melody: bars(`
      C4 - - - - - . . | . . . . G4 - - - | . . . . . . . . | . . . . . . . . |
      G#4 - - - - - . . | . . . . . . . . | . . D#4 - - - . . | . . . . . . . . |
      . . . . C4 - - - | G4 - - - - - - - | . . . . . . . . | . . . . . . . . |
      C#5 - - - . . . . | . . . . G#4 - - - | G4 - - - - - - - | . . . . . . . .`),
    bass: 'r - - - - - - -', arp: '. . . . . . . .', drums: 'k . . . . . . .',
  },
  hell: {
    bpm: 168,
    chords: 'Cm Cm Cm C# Cm Cm G# G Fm Fm C# C# Cm C# G# G',
    melody: bars(`
      C4 G4 . D#4 G#4 - G4 . | C4 C4 C#4 C4 D#4 - C#4 . | C4 G4 . D#4 G#4 - A#4 . | B4 - G#4 - G4 - F4 D#4 |
      C4 G4 . D#4 G#4 - G4 . | C5 - A#4 G#4 G4 - D#4 . | G#4 G#4 . G#4 C5 - G#4 . | G4 G4 . G4 B4 - D5 . |
      F4 C5 . G#4 C#5 - C5 . | F5 - C#5 C5 G#4 - F4 . | C#5 - - C5 C#5 - F5 . | C#5 C5 A#4 G#4 F4 G#4 C#5 . |
      C4 G4 . D#4 G#4 - G4 . | C#4 G#4 . F4 A4 - G#4 . | D#5 - C5 - G#4 - C5 D#5 | D5 - B4 - G4 F4 D#4 D4`),
    bass: 'r r o r r r f r', arp: '0 2 1 2 0 2 1 2', drums: 'k h s k k k s s',
  },
  void: { // el tema en lidio: suena abierto y sin suelo
    bpm: 88,
    echo: true,
    level: 0.8,
    chords: 'C D C D G# A# C C Em D Em D G# A# C D',
    melody: bars(`
      C5 G5 . E5 F#5 - G5 . | A5 - - F#5 D5 - . . | C5 G5 . E5 B5 - G5 . | A5 - F#5 - E5 - . . |
      G#4 D#5 . C5 F5 - D#5 . | F5 - - D5 A#4 - . . | E5 - G5 - C6 - - - | B5 - G5 - F#5 - . . |
      B4 E5 G5 B5 - - F#5 . | A5 - F#5 - D5 - . . | B4 E5 G5 B5 - - D6 . | A5 - F#5 - A5 - . . |
      C6 - G#5 D#5 G#5 - C6 . | D6 - A#5 F5 A#5 - . . | C6 - - G5 E5 - G5 . | F#5 - - - D5 - . .`),
    bass: 'r - - - f - - -', arp: '0 2 1 2 0 2 1 2', drums: 'k . . h . . h .',
  },
  boss: { // el tema en menor, a la carrera
    bpm: 176,
    chords: 'Dm Dm A# A Dm Dm Gm A Gm Gm Dm Dm A# C A A',
    melody: bars(`
      D5 A5 . F5 A#5 - A5 . | D5 D5 . D5 F5 - E5 . | D5 A#5 . F5 A#5 - A5 . | C#5 - E5 - A5 - G5 E5 |
      D5 A5 . F5 A#5 - A5 . | D6 - C6 A5 F5 - A5 . | G5 A#5 . G5 D6 - A#5 . | A5 - C#6 - E6 - . . |
      D6 - A#5 G5 D6 - A#5 G5 | D6 C6 A#5 A5 G5 - . . | A5 - F5 D5 A5 - F5 D5 | A5 G5 F5 E5 D5 - . . |
      A#4 D5 F5 A#5 - - F5 . | C5 E5 G5 C6 - - G5 . | A5 . A5 . A5 C#6 E6 . | A5 G5 E5 C#5 A4 - C#5 E5`),
    bass: 'r r o r r r o f', arp: '0 1 2 0 1 2 0 2', drums: 'k h s k k h s s',
  },
  horizon: { // cuesta abajo sin fin: arpegio continuo y melodía larga
    bpm: 126,
    echo: true,
    level: 0.85,
    chords: 'Am F C G Am F Dm E F G Am C F G A A',
    melody: bars(`
      A4 E5 . C5 F5 - E5 . | A5 - - F5 C5 - . . | G5 - E5 C5 G5 - A5 . | B5 - G5 - D5 - . . |
      A4 E5 . C5 F5 - E5 . | C6 - - A5 F5 - . . | D5 F5 A5 D6 - C6 A5 . | B5 - G#5 - E5 - . . |
      C6 - A5 - F5 - A5 C6 | D6 - B5 - G5 - B5 D6 | E6 - - C6 A5 - E5 . | G5 - E5 G5 C6 - - . |
      A5 C6 . A5 F5 - C5 . | B5 D6 . B5 G5 - D5 . | E6 - - - C#6 - A5 . | E5 - A5 - C#6 - - .`),
    bass: 'r . r o . r f .', arp: '0 1 2 1 0 2 1 2', drums: 'k . h h s . h k',
  },
};
Object.assign(SCORES.dawn, { chords: SCORES.title.chords, melody: SCORES.title.melody });
export const ZONE_SCENES = ['mine', 'fossil', 'bone', 'abyss', 'hell', 'void', 'horizon'];

const SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export function midi(note) {
  const [, letter, sharp, octave] = note.match(/^([A-G])(#?)(\d)$/);
  return 12 * (Number(octave) + 1) + SEMITONES[letter] + (sharp ? 1 : 0);
}
const hz = note => 440 * 2 ** ((note - 69) / 12);

// ─────────────────────────────────── Motor ─────────────────────────────────────

const PREFS_KEY = 'pozo-sonido';
const LOOKAHEAD = 0.2;

export const prefs = { music: true, sfx: true };

let ac = null;
let broken = false;
let nodes; // buses
let noiseBuffer;
let pulses;
let scene = 'title'; // lo que debe sonar; null = nada (muerte)
let tracks = []; // músicas y ambientes vivos, incluidos los que se están apagando
let jet = null;
let jingle = null; // frase suelta (muerte o estampa del final) que se puede cortar
let door = 0; // cercanía a la puerta, de 0 a 1
let doorWait = 0; // hasta entonces suenan la victoria y la puerta que aparece: el efecto de cercanía espera

export function setPref(name, on) {
  prefs[name] = on;
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* sin guardado: dura la sesión */ }
  if (!ac) return;
  nodes[name].gain.setTargetAtTime(on ? 1 : 0, ac.currentTime, 0.03);
}

export function initAudio() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY));
    for (const name of Object.keys(prefs)) if (typeof saved?.[name] === 'boolean') prefs[name] = saved[name];
  } catch { /* preferencia ilegible o sin almacenamiento */ }
  // Los navegadores solo dejan sonar tras un gesto; en táctil vale al soltar, no al apoyar.
  for (const type of ['pointerdown', 'pointerup', 'touchend', 'keydown', 'click']) addEventListener(type, unlock, true);
  document.addEventListener('visibilitychange', () => {
    if (!ac) return;
    (document.hidden ? ac.suspend() : ac.resume()).catch(() => {});
  });
}

function unlock() {
  // Apoyar el dedo (o pulsar Escape) no cuenta como gesto: crear ahí el contexto deja un aviso y no suena.
  if (broken || document.hidden || navigator.userActivation?.isActive === false) return;
  try {
    if (!ac) build();
    if (ac.state !== 'running') ac.resume().catch(() => {});
  } catch {
    broken = true; // sin audio el juego sigue igual
    ac = null;
  }
}

function build() {
  ac = new (window.AudioContext || window.webkitAudioContext)();
  const gain = (to, value = 1) => {
    const node = ac.createGain();
    node.gain.value = value;
    node.connect(to);
    return node;
  };
  // El limitador evita saturar cuando coinciden muchos sonidos.
  const limiter = ac.createDynamicsCompressor();
  for (const [name, value] of Object.entries({ threshold: -10, knee: 6, ratio: 12, attack: 0.002, release: 0.2 })) {
    limiter[name].value = value;
  }
  limiter.connect(ac.destination);
  const master = gain(limiter, 0.7);
  const music = gain(master, prefs.music ? 1 : 0);
  const sfx = gain(master, prefs.sfx ? 1 : 0);
  // Música y ambiente pasan por un atenuador que baja con los avisos de peligro.
  // El jetpack tiene el suyo: se aparta mientras suena la sirena.
  nodes = { master, limiter, music, sfx, duckMusic: gain(music), duckAmbient: gain(sfx), duckJet: gain(sfx) };

  noiseBuffer = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

  pulses = Object.fromEntries([['pulse25', 0.25], ['pulse12', 0.125]].map(([name, duty]) => {
    const real = new Float32Array(32), imag = new Float32Array(32);
    for (let n = 1; n < 32; n++) {
      real[n] = Math.sin(2 * Math.PI * n * duty) / n;
      imag[n] = (1 - Math.cos(2 * Math.PI * n * duty)) / n;
    }
    return [name, ac.createPeriodicWave(real, imag)];
  }));

  setInterval(pump, 40); // solo despierta: las notas se fechan con el reloj de audio
  if (scene) startScene(scene, ac.currentTime + 0.05, 0.05);
}

// ─────────────────────────────── Síntesis básica ───────────────────────────────

function envelope(to, at, dur, vol, attack = 0.004) {
  const node = ac.createGain();
  node.gain.setValueAtTime(0, at);
  node.gain.linearRampToValueAtTime(vol, at + attack);
  node.gain.setValueAtTime(vol, at + Math.max(attack, dur * 0.5));
  node.gain.linearRampToValueAtTime(0, at + dur);
  node.connect(to);
  return node;
}

function play(source, chain, at, dur) {
  source.onended = () => { for (const node of [source, ...chain]) node.disconnect(); };
  source.start(at, source.buffer ? Math.random() * 1.5 : undefined);
  source.stop(at + dur + 0.02);
}

// Un tono de `from` Hz que, si se pide, resbala hasta `to`.
function tone(dest, at, { from, to, dur, vol, type = 'square', attack }) {
  const osc = ac.createOscillator();
  if (pulses[type]) osc.setPeriodicWave(pulses[type]);
  else osc.type = type;
  osc.frequency.setValueAtTime(from, at);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, at + dur);
  const amp = envelope(dest, at, dur, vol, attack);
  osc.connect(amp);
  play(osc, [amp], at, dur);
}

function noiseSource() {
  const source = ac.createBufferSource();
  source.buffer = noiseBuffer;
  source.loop = true;
  return source;
}

function filterNode(type, frequency, q = 1) {
  const node = ac.createBiquadFilter();
  node.type = type;
  node.frequency.value = frequency;
  node.Q.value = q;
  return node;
}

function noise(dest, at, { dur, vol, type = 'lowpass', from = 2000, to, q, attack }) {
  const source = noiseSource();
  const filter = filterNode(type, from, q);
  if (to) {
    filter.frequency.setValueAtTime(from, at);
    filter.frequency.exponentialRampToValueAtTime(to, at + dur);
  }
  const amp = envelope(dest, at, dur, vol, attack);
  source.connect(filter).connect(amp);
  play(source, [filter, amp], at, dur);
}

// ─────────────────────────────────── Efectos ───────────────────────────────────

const around = (value, spread = 0.12) => value * (1 + (Math.random() * 2 - 1) * spread);

function dip(node, until, level = 0.35) {
  const now = ac.currentTime;
  node.gain.cancelScheduledValues(now);
  node.gain.setTargetAtTime(level, now, 0.03);
  node.gain.setTargetAtTime(1, until, 0.2);
}

let duckUntil = 0;
let duckLevel = 1;
function duck(seconds, level = 0.35) {
  // Un aviso corto o suave no acorta ni levanta la bajada de otro sonido en curso.
  duckLevel = ac.currentTime < duckUntil ? Math.min(duckLevel, level) : level;
  duckUntil = Math.max(duckUntil, ac.currentTime + seconds);
  dip(nodes.duckMusic, duckUntil, duckLevel);
  dip(nodes.duckAmbient, duckUntil, duckLevel);
}

// Cada mineral tiene su nota (do mayor pentatónico y hacia arriba); los raros añaden más.
const ORE_NOTES = ['C5', 'D5', 'E5', 'G5', 'A5', 'C6', 'E6', 'G6'];
const ORE_CHIMES = [[0], [0], [0, 7], [0, 7], [0, 4, 12], [0, 7, 12], [0, 4, 7, 12, 16], [0, -5, -12, 0, 7]];

function oreChime(out, at, tier) {
  const root = midi(ORE_NOTES[tier]);
  ORE_CHIMES[tier].forEach((interval, i) => {
    const when = at + 0.06 + i * 0.065;
    tone(out, when, { from: hz(root + interval), dur: 0.11 + tier * 0.02, vol: 0.12 + tier * 0.008, type: 'pulse25' });
    if (tier >= 4) tone(out, when + 0.13, { from: hz(root + interval + 12), dur: 0.1, vol: 0.04, type: 'triangle' });
  });
}

const EFFECTS = {
  pick(out, at, relic) {
    noise(out, at, { dur: 0.045, vol: 0.2, type: 'bandpass', from: around(2600, 0.25), q: 2 });
    tone(out, at, { from: around(230), to: 120, dur: 0.05, vol: 0.1 });
    // Bajo la reliquia algo resuena a hueco.
    if (relic) tone(out, at, { from: around(hz(midi('E6')), 0.02), dur: 0.14, vol: 0.07, type: 'triangle' });
  },
  break(out, at) {
    noise(out, at, { dur: 0.22, vol: 0.35, from: around(2400), to: 250 });
    tone(out, at, { from: around(170), to: 50, dur: 0.16, vol: 0.28, type: 'triangle' });
  },
  ore: oreChime,
  // Veta doble: la nota del mineral y, al terminar, un «ti-ti» una octava arriba.
  double(out, at, tier) {
    oreChime(out, at, tier);
    const after = at + 0.16 + ORE_CHIMES[tier].length * 0.065 + tier * 0.02;
    const from = hz(midi(ORE_NOTES[tier]) + 12);
    for (const when of [after, after + 0.08]) tone(out, when, { from, dur: 0.05, vol: 0.13, type: 'pulse12' });
  },
  // Reliquia: cuatro notas lentas y huecas, con eco, sobre un grave que crece.
  relic(out, at) {
    const start = at + 0.12; // después del golpe que rompe la casilla
    tone(out, start, { from: hz(midi('A2')), dur: 1.5, vol: 0.2, type: 'triangle', attack: 0.3 });
    ['E5', 'A#4', 'B4', 'F#5'].forEach((note, i) => {
      const when = start + i * 0.22, from = hz(midi(note)), dur = i === 3 ? 0.6 : 0.2;
      tone(out, when, { from, dur, vol: 0.2, type: 'triangle', attack: 0.02 });
      tone(out, when, { from: from * 1.012, dur, vol: 0.07, type: 'sine', attack: 0.02 }); // vibra al batir
      tone(out, when + 0.33, { from, dur, vol: 0.06, type: 'triangle', attack: 0.02 });
    });
    duck(1.6);
  },
  stomp(out, at) {
    tone(out, at, { from: around(520), to: 90, dur: 0.13, vol: 0.2 });
    tone(out, at + 0.07, { from: around(300), to: 700, dur: 0.09, vol: 0.12, type: 'pulse25' });
    noise(out, at, { dur: 0.08, vol: 0.2, from: 1200 });
  },
  // Rompecorazas: un golpe seco y grave, con el chasquido de la coraza dentro, todo a la vez.
  smash(out, at) {
    tone(out, at, { from: around(210), to: 40, dur: 0.24, vol: 0.38, type: 'triangle' });
    noise(out, at, { dur: 0.16, vol: 0.3, from: around(3200), to: 180 });
    tone(out, at, { from: around(1318, 0.03), dur: 0.09, vol: 0.07, type: 'triangle' });
  },
  // Segundo aliento: una bocanada y un acorde mayor que sube, lo contrario de la sirena de poco aire.
  breath(out, at) {
    noise(out, at, { dur: 0.6, vol: 0.14, type: 'bandpass', from: 350, to: 1500, q: 1.2, attack: 0.35 });
    ['G4', 'C5', 'E5', 'G5'].forEach((note, i) => {
      tone(out, at + 0.3 + i * 0.11, { from: hz(midi(note)), dur: i === 3 ? 0.7 : 0.3, vol: 0.15, type: 'triangle', attack: 0.04 });
    });
    duck(1.2, 0.5);
    dip(nodes.duckJet, at + 0.8);
  },
  // Montacargas: el torno que frena y la campanilla de llegada.
  lift(out, at) {
    [0, 0.07, 0.16, 0.28].forEach(delay => noise(out, at + delay, { dur: 0.03, vol: 0.12, type: 'bandpass', from: around(1200, 0.1), q: 6 }));
    tone(out, at, { from: 110, to: 65, dur: 0.38, vol: 0.12, type: 'triangle', attack: 0.04 });
    tone(out, at + 0.42, { from: hz(midi('A5')), dur: 0.4, vol: 0.08, type: 'triangle' });
    tone(out, at + 0.42, { from: hz(midi('E6')), dur: 0.3, vol: 0.03, type: 'sine' });
  },
  // Elegir don: dos notas suaves; se oye una vez por cada cambio de elección.
  pickGift(out, at) {
    tone(out, at, { from: hz(midi('E5')), dur: 0.07, vol: 0.11, type: 'triangle' });
    tone(out, at + 0.06, { from: hz(midi('B5')), dur: 0.16, vol: 0.11, type: 'triangle' });
  },
  // Coraza rota: cristal, más agudo que vencerlo, para saber que aún queda.
  crack(out, at) {
    noise(out, at, { dur: 0.12, vol: 0.22, type: 'highpass', from: 5000 });
    [1760, 1318, 1975].forEach((from, i) => tone(out, at + i * 0.04, { from: around(from, 0.03), dur: 0.12, vol: 0.11, type: 'triangle' }));
    tone(out, at, { from: 260, to: 90, dur: 0.12, vol: 0.2, type: 'triangle' });
  },
  warp(out, at) {
    const bend = around(1, 0.08);
    tone(out, at, { from: 300 * bend, to: 1200 * bend, dur: 0.12, vol: 0.12, type: 'sine' });
    tone(out, at + 0.08, { from: 1200 * bend, to: 420 * bend, dur: 0.18, vol: 0.09, type: 'triangle' });
  },
  // El Devorador avisa: cada estado tiene su sonido, para jugar también de oído.
  boss(out, at, state) {
    if (state === 'wake') {
      tone(out, at, { from: 45, to: 160, dur: 1, vol: 0.4, type: 'sawtooth', attack: 0.5 });
      noise(out, at, { dur: 1.1, vol: 0.35, from: 200, to: 1800, attack: 0.7 });
      duck(1.2);
    } else if (state === 'pull') { // avisos de peligro: la música se aparta
      noise(out, at, { dur: 1.4, vol: 0.22, type: 'bandpass', from: 2400, to: 200, q: 3, attack: 0.3 });
      duck(1.2);
    } else if (state === 'aim') {
      for (const i of [0, 1, 2]) tone(out, at + i * 0.18, { from: 440 + i * 110, dur: 0.1, vol: 0.22, type: 'pulse25' });
      duck(0.6);
    } else {
      tone(out, at, { from: 110, to: 30, dur: 0.4, vol: 0.5, type: 'triangle' });
      noise(out, at, { dur: 0.35, vol: 0.4, from: 900, to: 80 });
    }
  },
  // Cada anillo roto suena un tono más arriba.
  bossHit(out, at, left) {
    const root = midi('D5') + (5 - left) * 2;
    noise(out, at, { dur: 0.15, vol: 0.3, type: 'highpass', from: 4000 });
    tone(out, at, { from: 220, to: 45, dur: 0.3, vol: 0.4, type: 'triangle' });
    [0, 3, 7, 12].forEach((n, i) => tone(out, at + i * 0.05, { from: hz(root + n), dur: 0.14, vol: 0.15, type: 'pulse25' }));
    duck(0.4);
  },
  bossDown(out, at) {
    tone(out, at, { from: 200, to: 25, dur: 1.4, vol: 0.5, type: 'sawtooth' });
    noise(out, at, { dur: 1.6, vol: 0.45, from: 5000, to: 60 });
    ['D5', 'F#5', 'A5', 'D6', 'F#6', 'A6'].forEach((note, i) => {
      tone(out, at + 0.5 + i * 0.1, { from: hz(midi(note)), dur: i === 5 ? 0.9 : 0.16, vol: 0.17, type: 'pulse25' });
    });
    duck(2);
    doorWait = at + 2.2;
  },
  // La puerta aparece bajo la fanfarria, a los tiempos de su dibujo: la losa se descubre de 0,35 a 1,1 s
  // y después queda la luz, en el re de la victoria, que se apaga cuando entra el Horizonte.
  doorOpen(out, at) {
    noise(out, at + 0.35, { dur: 0.75, vol: 0.12, type: 'bandpass', from: 260, to: 620, q: 1.5, attack: 0.25 });
    tone(out, at + 1.1, { from: 95, to: 45, dur: 0.22, vol: 0.2, type: 'triangle' });
    for (const note of ['D5', 'A5']) tone(out, at + 1.15, { from: hz(midi(note)), dur: 1.1, vol: 0.04, type: 'sine', attack: 0.4 });
  },
  // Cruzando: cada gema, una nota suave más arriba.
  gem(out, at, i) {
    const note = ['E5', 'G5', 'A5', 'B5', 'D6', 'E6', 'G6'][i];
    tone(out, at, { from: hz(midi(note)), dur: 0.18, vol: 0.085 - i * 0.004, type: 'triangle', attack: 0.012 });
    duck(0.25, 0.6);
  },
  // La luz se deshace: dos notas bajas que caen, sin golpe ni ruido.
  doorCancel(out, at) {
    tone(out, at, { from: hz(midi('B4')), dur: 0.08, vol: 0.06, type: 'sine', attack: 0.015 });
    tone(out, at + 0.07, { from: hz(midi('E4')), dur: 0.14, vol: 0.06, type: 'sine', attack: 0.015 });
  },
  jump(out, at) {
    const bend = around(1, 0.08);
    tone(out, at, { from: 900 * bend, to: 60, dur: 0.35, vol: 0.2, type: 'sine' });
    tone(out, at + 0.3, { from: 120, to: 1400 * bend, dur: 0.2, vol: 0.12, type: 'triangle' });
  },
  // El pico raya el casco.
  mark(out, at) {
    noise(out, at, { dur: 0.25, vol: 0.18, type: 'bandpass', from: 2600, to: 5200, q: 3 });
    tone(out, at + 0.27, { from: hz(midi('E6')), dur: 0.2, vol: 0.06, type: 'triangle' });
  },
  hurt(out, at) {
    tone(out, at, { from: 330, to: 70, dur: 0.3, vol: 0.25, type: 'sawtooth' });
    tone(out, at, { from: 311, to: 62, dur: 0.3, vol: 0.14 });
    noise(out, at, { dur: 0.18, vol: 0.3, from: 3000, to: 300 });
    duck(0.35);
  },
  land(out, at, speed) {
    const force = Math.min(1, speed / 320);
    tone(out, at, { from: around(130), to: 45, dur: 0.1, vol: 0.3 * force, type: 'triangle' });
    noise(out, at, { dur: 0.09, vol: 0.2 * force, from: around(500) });
  },
  // Dos notas suaves que caen en tritono: nada más en el juego suena así. Dura mientras falte aire,
  // así que no chilla; al final la urgencia la dan el ritmo y un poco más de volumen.
  alarm(out, at, critical) {
    const vol = critical ? 0.24 : 0.19;
    tone(out, at, { from: hz(midi('B5')), dur: 0.13, vol, type: 'triangle', attack: 0.015 });
    tone(out, at + 0.15, { from: hz(midi('F5')), dur: 0.22, vol, type: 'triangle', attack: 0.015 });
    duck(0.45, 0.6);
    dip(nodes.duckJet, at + 0.37);
  },
  button(out, at) {
    tone(out, at, { from: 660, dur: 0.05, vol: 0.12, type: 'pulse25' });
    tone(out, at + 0.045, { from: 880, dur: 0.07, vol: 0.12, type: 'pulse25' });
  },
  // Golpe parado: un tañido metálico que sube, sin la caída grave del daño.
  block(out, at) {
    noise(out, at, { dur: 0.04, vol: 0.25, type: 'highpass', from: 4000 });
    tone(out, at, { from: 988, dur: 0.06, vol: 0.14 });
    tone(out, at + 0.04, { from: 1568, dur: 0.35, vol: 0.2, type: 'triangle' });
    tone(out, at + 0.04, { from: 2349, dur: 0.25, vol: 0.08, type: 'sine' });
  },
  // Sello forjado: tres martillazos en el yunque y el metal que queda cantando.
  forge(out, at) {
    [0, 0.24, 0.48].forEach((delay, i) => {
      noise(out, at + delay, { dur: 0.07, vol: 0.3, type: 'bandpass', from: 2800, q: 3 });
      tone(out, at + delay, { from: 130, to: 60, dur: 0.1, vol: 0.3, type: 'triangle' });
      for (const from of [880, 1347]) tone(out, at + delay, { from: from * (1 + i * 0.06), dur: 0.18, vol: 0.08, type: 'triangle' });
    });
    ['E4', 'B4', 'E5', 'G#5', 'B5'].forEach((note, i) => {
      tone(out, at + 0.75 + i * 0.08, { from: hz(midi(note)), dur: 1.1 - i * 0.08, vol: 0.09, type: i % 2 ? 'pulse12' : 'triangle' });
    });
    duck(1.8);
  },
  // Tres reliquias de una zona: llega cuando la voz de la reliquia ya se apaga.
  perk(out, at) {
    const start = at + 1.45;
    ['G4', 'C5', 'E5', 'G5', 'E5'].forEach((note, i) => {
      tone(out, start + i * 0.09, { from: hz(midi(note)), dur: 0.11, vol: 0.14, type: 'pulse25' });
    });
    for (const [note, vol] of [['C3', 0.26], ['E5', 0.08], ['G5', 0.08], ['C6', 0.14]]) {
      tone(out, start + 0.48, { from: hz(midi(note)), dur: 0.7, vol, type: 'triangle' });
    }
    duck(2.7);
  },
  // Otra vuelta: el pozo toma aire, lo suelta, y el tema vuelve a asomar desde muy abajo.
  // Si además se ha elegido un don, antes brilla el premio.
  round(out, at, gift) {
    if (gift) {
      ['G4', 'D5', 'G5', 'B5', 'D6'].forEach((note, i) => {
        tone(out, at + i * 0.08, { from: hz(midi(note)), dur: i === 4 ? 0.6 : 0.12, vol: 0.1, type: i === 4 ? 'triangle' : 'pulse25' });
      });
      tone(out, at + 0.32, { from: hz(midi('G5')), dur: 0.6, vol: 0.06, type: 'triangle' });
    }
    noise(out, at, { dur: 1, vol: 0.28, from: 150, to: 1400, attack: 0.6 });
    noise(out, at + 1, { dur: 1.1, vol: 0.22, from: 1400, to: 120, attack: 0.15 });
    [['C3', 0], ['G3', 0.2], ['E3', 0.6], ['A3', 0.8], ['G3', 1.2]].forEach(([note, delay]) => {
      tone(out, at + 0.6 + delay, { from: hz(midi(note)), dur: delay === 1.2 ? 0.8 : 0.25, vol: 0.25, type: 'triangle' });
    });
    duck(2.6);
  },
  buy(out, at) {
    ['C5', 'E5', 'G5', 'C6'].forEach((note, i) => tone(out, at + i * 0.07, { from: hz(midi(note)), dur: 0.12, vol: 0.14 }));
    tone(out, at + 0.28, { from: hz(midi('G6')), dur: 0.3, vol: 0.09, type: 'triangle' });
    noise(out, at + 0.28, { dur: 0.25, vol: 0.06, type: 'highpass', from: 6000 });
  },
};

const audible = () => ac && prefs.sfx && (ac.state === 'running' || !ac.currentTime);

export function sfx(name, arg) {
  if (name === 'jet') return setJet(arg);
  if (audible()) EFFECTS[name](nodes.sfx, ac.currentTime + 0.005, arg);
}

// El jetpack suena mientras dura el empuje.
function setJet(on) {
  if (Boolean(jet) === on) return;
  if (!on) {
    const { source, rumble, amp } = jet;
    jet = null;
    if (!source) return;
    amp.gain.setTargetAtTime(0, ac.currentTime, 0.03);
    source.stop(ac.currentTime + 0.2);
    rumble.stop(ac.currentTime + 0.2);
    return;
  }
  if (!ac) {
    jet = {};
    return;
  }
  const source = noiseSource(), rumble = ac.createOscillator();
  const filter = filterNode('bandpass', 850, 0.8), amp = ac.createGain(), low = ac.createGain();
  rumble.type = 'triangle';
  rumble.frequency.value = 75;
  low.gain.value = 0.6;
  amp.gain.value = 0;
  amp.gain.setTargetAtTime(0.14, ac.currentTime, 0.03);
  source.connect(filter).connect(amp).connect(nodes.duckJet);
  rumble.connect(low).connect(amp);
  source.onended = () => { for (const node of [source, rumble, filter, low, amp]) node.disconnect(); };
  source.start();
  rumble.start();
  jet = { source, rumble, amp };
}

function newJingle() {
  cutJingle();
  jingle = ac.createGain();
  jingle.connect(nodes.sfx);
}

// Cada estampa del final, con los tiempos que usa su dibujo en src/scene.js.
const ENDING_SOUNDS = [
  // Victoria: tres notas solemnes que suben; el sello se arrastra, encaja a 1,4 s y el corazón late por última vez.
  (out, at) => {
    tone(out, at, { from: hz(midi('C3')), dur: 1.4, vol: 0.24, type: 'triangle', attack: 0.05 });
    [['C4', 0, 0.34], ['G4', 0.36, 0.34], ['C5', 0.72, 0.68], ['E4', 0.72, 0.68]].forEach(([note, delay, dur]) => {
      tone(out, at + delay, { from: hz(midi(note)), dur, vol: 0.14, type: 'pulse25', attack: 0.02 });
    });
    noise(out, at + 0.5, { dur: 0.9, vol: 0.09, type: 'bandpass', from: 350, to: 800, q: 2, attack: 0.2 });
    noise(out, at + 1.4, { dur: 0.16, vol: 0.4, from: 2200, to: 200 });
    tone(out, at + 1.4, { from: 1319, dur: 0.3, vol: 0.09, type: 'triangle' });
    for (const [beat, vol] of [[1.4, 0.5], [2, 0.42]]) {
      tone(out, at + beat, { from: 95, to: 38, dur: 0.38, vol, type: 'triangle' });
      tone(out, at + beat, { from: 190, to: 70, dur: 0.12, vol: vol * 0.3, type: 'sine' }); // para altavoces pequeños
    }
    for (const note of ['C5', 'G5', 'D6']) { // la luz fría recorre la puerta y todo se queda quieto
      tone(out, at + 1.5, { from: hz(midi(note)), dur: 1.6, vol: 0.045, type: 'sine', attack: 0.7 });
    }
  },
  // Tres golpes desde el otro lado, y nada más.
  (out, at) => {
    for (const knock of [0.6, 1.4, 2.2]) {
      noise(out, at + knock, { dur: 0.14, vol: 0.5, from: 700, to: 120 });
      tone(out, at + knock, { from: 140, to: 55, dur: 0.24, vol: 0.55, type: 'triangle' });
    }
  },
  // Amanecer: a 1,6 s se graba la raya nueva. La música la pone la escena 'dawn'.
  (out, at) => {
    noise(out, at + 1.6, { dur: 0.16, vol: 0.14, type: 'bandpass', from: 2600, to: 5200, q: 3 });
    tone(out, at + 1.75, { from: hz(midi('E6')), dur: 0.25, vol: 0.06, type: 'sine' });
    tone(out, at + 1.87, { from: hz(midi('G6')), dur: 0.4, vol: 0.06, type: 'sine' });
  },
];

// Lo de la estampa anterior se corta: avanzar deprisa no monta unas sobre otras.
export function endingScene(line) {
  setJet(false);
  setScene(line === 2 ? 'dawn' : null);
  if (!ac) return;
  newJingle();
  ENDING_SOUNDS[line](jingle, ac.currentTime + 0.02);
}

// Se acabó el aire: calla la zona y cae una frase de derrota que cabe en la secuencia de muerte.
export function die(seconds) {
  setJet(false);
  setScene(null);
  if (!audible()) return;
  newJingle();
  const now = ac.currentTime + 0.02;
  const unit = (seconds - 0.1) / 8;
  [['G4', 0, 1], ['D#4', 1, 1], ['C4', 2, 1], ['B3', 3, 1.5]].forEach(([note, beat, length]) => {
    tone(jingle, now + beat * unit, { from: hz(midi(note)), dur: length * unit, vol: 0.2, type: 'pulse25' });
  });
  tone(jingle, now + 4.5 * unit, { from: hz(midi('C3')), to: hz(midi('F#2')), dur: 3.5 * unit, vol: 0.34, type: 'triangle' });
  noise(jingle, now + 4.5 * unit, { dur: 3.5 * unit, vol: 0.18, from: 900, to: 80 });
}

function cutJingle() {
  if (!jingle) return;
  const node = jingle;
  jingle = null;
  node.gain.setTargetAtTime(0, ac.currentTime, 0.015);
  setTimeout(() => node.disconnect(), 2000);
}

// ────────────────────────────── Música y ambiente ──────────────────────────────

// Cambia de escena: 'title', 'boss', una de ZONE_SCENES o null para el silencio.
export function setScene(next) {
  if (next === scene) return;
  const previous = scene;
  scene = next;
  // Fuera del descenso no hay puerta; las pistas que se apagan conservan su volumen.
  if (!ZONE_SCENES.includes(next)) door = 0;
  if (!ac) return;
  const now = ac.currentTime;
  if (next === 'title') cutJingle();
  // Entre zonas: en el siguiente compás y fundiendo durante un compás entero.
  const current = tracks.find(t => t.melody && t.name === previous && t.end === Infinity);
  if (current && ZONE_SCENES.includes(previous) && ZONE_SCENES.includes(next)) {
    const bar = current.step * 8;
    const at = current.origin + Math.ceil((now + 0.05 - current.origin) / bar) * bar;
    stopTracks(at, bar, track => !track.door); // la puerta no depende de la zona: su efecto sigue
    startScene(next, at, bar);
  } else if (previous === 'dawn' && next === 'title') {
    // El amanecer se apaga del todo antes de que entre el tema de inicio: no se pisan.
    stopTracks(now, 0.4);
    startScene(next, now + 0.6, 0.3);
  } else if (next === 'boss') {
    // La zona se apaga mientras despierta, y su tema entra cuando ya ha rugido.
    stopTracks(now, 0.8);
    startScene(next, now + 1, 0.1);
  } else if (previous === 'boss' && next === 'horizon') {
    // La fanfarria de la victoria suena sola; el Horizonte llega detrás.
    stopTracks(now, 0.5);
    startScene(next, now + 2, 0.8);
  } else {
    stopTracks(now, 0.12);
    if (next) startScene(next, now + 0.1, next === 'dawn' ? 0.6 : 0.1);
  }
}

// Cerca de la puerta, la zona se aparta un poco y crecen un pedal frío (música) y un latido (efectos).
// El pedal es de mi y si, que casan con The Void y con el Horizonte.
export function setDoor(near) {
  const level = Math.round(near * 40) / 40;
  if (level === door) return;
  door = level;
  if (!ac) return;
  const now = ac.currentTime;
  if (!door) stopTracks(now, 1, track => track.door);
  else if (!tracks.some(track => track.door && track.end === Infinity)) startDoor(Math.max(now, doorWait));
  for (const track of tracks) track.far.gain.setTargetAtTime(track.mix(door), now, 0.3);
}

function startDoor(at) {
  const pedal = makeTrack('door', nodes.duckMusic, at, 1, { step: 0.25, door: true, mix: near => near, events() {} });
  [
    { wave: 'triangle', frequency: 82.4, vol: 0.07, sway: 0.25 },
    { wave: 'triangle', frequency: 123.5, vol: 0.04, sway: 0.4 },
    { wave: 'sine', frequency: 659.3, vol: 0.008, sway: 0.2 }, // la luz: dos agudos que baten despacio
    { wave: 'sine', frequency: 660.5, vol: 0.008, sway: 0.13 },
  ].forEach(bed => startBed(pedal, at, bed));
  let beat = at;
  const heart = makeTrack('door', nodes.duckAmbient, at, 0.6, {
    step: 0.25, door: true, mix: near => near,
    events(out, when) {
      if (when < beat) return;
      beat = when + 2.4 - door; // cuanto más cerca, más deprisa
      for (const [delay, vol] of [[0, 0.26], [0.2, 0.18]]) {
        tone(out, when + delay, { from: 100, to: 40, dur: 0.18, vol, type: 'triangle' });
      }
    },
  });
  tracks.push(pedal, heart);
}

function stopTracks(at, fade, which = () => true) {
  for (const track of tracks) {
    if (!which(track) || track.end <= at + fade) continue;
    track.out.gain.cancelScheduledValues(at);
    track.out.gain.setTargetAtTime(0, at, fade / 4);
    track.end = at + fade * 1.2;
  }
}

function makeTrack(name, bus, at, fade, extra) {
  const out = ac.createGain();
  out.gain.value = 0;
  out.gain.setTargetAtTime(extra.level ?? 1, at, fade / 4);
  const mix = extra.mix ?? (near => 1);
  const far = ac.createGain();
  far.gain.value = mix(door);
  out.connect(far).connect(bus);
  return { name, out, far, mix, origin: at, next: at, index: 0, end: Infinity, extra: [out, far], loops: [], ...extra };
}

function startScene(name, at, fade) {
  const score = SCORES[name];
  const step = 30 / score.bpm;
  const music = makeTrack(name, nodes.duckMusic, at, fade, {
    ...score, step, chords: score.chords.split(' '), mix: near => 1 - 0.35 * near * near,
  });
  music.input = music.out;
  if (score.echo) {
    const input = ac.createGain(), delay = ac.createDelay(2), feedback = ac.createGain();
    delay.delayTime.value = step * 3;
    feedback.gain.value = 0.38;
    input.connect(music.out);
    input.connect(delay).connect(feedback).connect(delay);
    feedback.connect(music.out);
    music.input = input;
    music.extra.push(input, delay, feedback);
  }
  tracks.push(music);
  if (AMBIENTS[name]) {
    const ambient = makeTrack(name, nodes.duckAmbient, at, Math.max(fade, 0.6), { step: 0.25, mix: near => 1 - 0.3 * near });
    AMBIENTS[name].beds.forEach(bed => startBed(ambient, at, bed));
    ambient.events = AMBIENTS[name].events;
    tracks.push(ambient);
  }
}

function pump() {
  if (!ac || ac.state !== 'running') return;
  const now = ac.currentTime;
  tracks = tracks.filter(track => {
    if (now < track.end + (track.echo ? 1.5 : 0.1)) return true;
    for (const source of track.loops) source.stop();
    for (const node of track.extra) node.disconnect();
    return false;
  });
  for (const track of tracks) {
    // Si el hilo principal se ha parado, se saltan las notas perdidas sin salirse del compás.
    if (track.next < now) {
      const missed = Math.ceil((now - track.next) / track.step);
      track.index += missed;
      track.next += missed * track.step;
    }
    for (; track.next < now + LOOKAHEAD && track.next < track.end; track.next += track.step, track.index++) {
      if (track.melody ? prefs.music : prefs.sfx) (track.melody ? playStep : playAmbient)(track, track.next);
    }
  }
}

const CHORD = { '': [0, 4, 7], m: [0, 3, 7] };

function playStep(track, at) {
  const { melody, chords, step, input } = track;
  const total = melody.length * 8;
  const i = track.index % total;
  const lap = Math.floor(track.index / total);
  const bar = Math.floor(i / 8), beat = i % 8;
  // En las vueltas impares cambia el timbre, entra poco a poco y hay redobles: cansa menos.
  const odd = lap % 2 === 1;

  const [, letter, minor] = chords[bar].match(/^([A-G]#?)(m?)$/);
  const root = midi(`${letter}2`);
  const chord = CHORD[minor];

  const note = melody[bar][beat];
  if (note !== '.' && note !== '-') {
    let length = 1;
    for (let k = i + 1; k % 8 && melody[bar][k % 8] === '-'; k++) length++;
    const dur = length * step * 0.95;
    if (track.warm) { // voz redonda, con su octava grave
      tone(input, at, { from: hz(midi(note)), dur: dur * 1.15, vol: 0.2, type: 'triangle', attack: 0.03 });
      tone(input, at, { from: hz(midi(note) - 12), dur: dur * 1.15, vol: 0.07, type: 'sine', attack: 0.03 });
      tone(input, at, { from: hz(midi(note)), dur, vol: 0.035, type: 'pulse25', attack: 0.03 });
    } else {
      tone(input, at, { from: hz(midi(note)), dur, vol: 0.13, type: odd ? 'pulse12' : 'pulse25' });
      if (odd && bar >= 8) tone(input, at, { from: hz(midi(note) - 12), dur, vol: 0.06, type: 'triangle' });
    }
  }
  if (track.warm && !beat) { // el acorde entero, sostenido todo el compás
    for (const interval of chord) {
      tone(input, at, { from: hz(root + 24 + interval), dur: step * 8, vol: 0.05, type: 'triangle', attack: 0.3 });
    }
  }

  const pattern = track.bass.split(' ');
  if ('rfo'.includes(pattern[beat])) {
    let length = 1;
    while (pattern[beat + length] === '-') length++;
    const interval = { r: 0, f: 7, o: 12 }[pattern[beat]];
    tone(input, at, { from: hz(root + interval), dur: length * step * 0.9, vol: 0.26, type: 'triangle' });
  }

  const arp = track.arp.split(' ')[beat];
  if (arp !== '.' && !(odd && bar < 4)) {
    tone(input, at, { from: hz(root + 24 + chord[arp]), dur: step * 0.6, vol: 0.04, type: 'pulse12' });
  }

  const drum = odd && bar % 4 === 3 && beat > 5 && track.name !== 'abyss' ? 's' : track.drums.split(' ')[beat];
  if (drum === 'k') tone(input, at, { from: 150, to: 40, dur: track.name === 'abyss' ? 0.6 : 0.1, vol: 0.28, type: 'triangle' });
  if (drum === 's') noise(input, at, { dur: 0.09, vol: 0.1, type: 'bandpass', from: 1800, q: 0.7 });
  if (drum === 'h') noise(input, at, { dur: 0.03, vol: 0.05, type: 'highpass', from: 7000 });
  if (drum === 'x') { // hueso contra hueso
    const pitch = beat % 3 ? 900 : 640;
    tone(input, at, { from: pitch, to: pitch * 0.85, dur: 0.035, vol: 0.09, type: 'triangle' });
    noise(input, at, { dur: 0.025, vol: 0.16, type: 'bandpass', from: pitch * 2.6, q: 6 });
  }
}

// Fondo continuo: ruido filtrado o un grave, con un vaivén lento de volumen.
function startBed(track, at, { wave, frequency, type, q, vol, sway = 0.07 }) {
  const source = wave ? ac.createOscillator() : noiseSource();
  if (wave) {
    source.type = wave;
    source.frequency.value = frequency;
  }
  const filter = filterNode(type ?? 'lowpass', wave ? 800 : frequency, q);
  const amp = ac.createGain(), lfo = ac.createOscillator(), depth = ac.createGain();
  amp.gain.value = vol;
  lfo.frequency.value = sway;
  depth.gain.value = vol * 0.6;
  lfo.connect(depth).connect(amp.gain);
  source.connect(filter).connect(amp).connect(track.out);
  source.start(at);
  lfo.start(at);
  track.loops.push(source, lfo);
  track.extra.push(source, filter, amp, lfo, depth);
}

// `events` se llama cuatro veces por segundo y de vez en cuando hace sonar algo.
const chance = seconds => Math.random() < 0.25 / seconds;
const AMBIENTS = {
  dawn: { // aire de la mañana y pájaros
    beds: [{ frequency: 700, vol: 0.025, sway: 0.09 }],
    events(out, at) {
      if (!chance(1.6)) return;
      const pitch = around(2600, 0.2);
      for (let i = 0; i < 3; i++) tone(out, at + i * 0.09, { from: pitch, to: pitch * 1.35, dur: 0.05, vol: 0.035, type: 'sine' });
    },
  },
  mine: { // viento suave y madera
    beds: [{ frequency: 450, vol: 0.09, sway: 0.11 }, { wave: 'sine', frequency: 110, vol: 0.025 }],
    events(out, at) {
      if (chance(5)) tone(out, at, { from: around(150, 0.2), to: around(105, 0.2), dur: 0.35, vol: 0.03, type: 'sawtooth', attack: 0.08 });
      if (chance(6)) noise(out, at, { dur: 0.06, vol: 0.09, type: 'bandpass', from: around(500), q: 8 });
    },
  },
  fossil: { // frío, goteo y ecos
    beds: [{ frequency: 2500, type: 'highpass', vol: 0.012 }, { frequency: 300, vol: 0.05, sway: 0.05 }],
    events(out, at) {
      if (!chance(1.8)) return;
      const pitch = around(1100, 0.3);
      [0.09, 0.035, 0.014].forEach((vol, i) => tone(out, at + i * 0.23, { from: pitch, to: pitch * 1.6, dur: 0.07, vol, type: 'sine' }));
    },
  },
  bone: { // hueco, crujidos
    beds: [{ frequency: 240, type: 'bandpass', q: 7, vol: 0.2 }, { frequency: 370, type: 'bandpass', q: 9, vol: 0.09, sway: 0.13 }],
    events(out, at) {
      if (!chance(3.5)) return;
      const clicks = 2 + Math.floor(Math.random() * 4);
      for (let i = 0; i < clicks; i++) {
        noise(out, at + i * around(0.06, 0.5), { dur: 0.025, vol: 0.14, type: 'bandpass', from: around(1500, 0.35), q: 7 });
      }
    },
  },
  abyss: { // casi silencio, graves y susurros
    beds: [{ wave: 'sine', frequency: 55, vol: 0.035, sway: 0.04 }, { wave: 'sine', frequency: 82.9, vol: 0.018, sway: 0.09 }],
    events(out, at) {
      if (!chance(6)) return;
      for (let i = 0; i < 3; i++) {
        noise(out, at + i * 0.3, { dur: 0.45, vol: 0.06, type: 'bandpass', from: around(1800, 0.3), to: around(1100, 0.3), q: 5, attack: 0.2 });
      }
    },
  },
  hell: { // rugido de lava, brasas y tensión
    beds: [
      { frequency: 190, vol: 0.3, sway: 0.3 },
      { wave: 'sawtooth', frequency: 65.4, vol: 0.022, sway: 0.15 },
      { wave: 'sawtooth', frequency: 69.3, vol: 0.022, sway: 0.21 },
    ],
    events(out, at) {
      for (let i = 0; i < 3; i++) {
        if (chance(0.5)) noise(out, at + Math.random() * 0.25, { dur: 0.015, vol: 0.09, type: 'highpass', from: around(3500, 0.4) });
      }
      if (chance(3)) tone(out, at, { from: around(80), to: 40, dur: 0.6, vol: 0.14, type: 'triangle', attack: 0.1 });
    },
  },
  horizon: { // un grave que late y cosas que caen muy lejos
    beds: [{ wave: 'sine', frequency: 41.2, vol: 0.09, sway: 0.5 }, { frequency: 160, vol: 0.14, sway: 0.08 }],
    events(out, at) {
      if (chance(4)) tone(out, at, { from: around(1500, 0.4), to: 70, dur: 1.4, vol: 0.03, type: 'sine', attack: 0.1 });
    },
  },
  void: { // zumbido que bate y cantos lejanos, como de ballena
    beds: [{ wave: 'sine', frequency: 65.4, vol: 0.05, sway: 0.05 }, { wave: 'sine', frequency: 146.8, vol: 0.02, sway: 0.13 }, { wave: 'sine', frequency: 147.9, vol: 0.02, sway: 0.09 }],
    events(out, at) {
      if (chance(5)) {
        const from = around(420, 0.3);
        tone(out, at, { from, to: from * 1.8, dur: 0.9, vol: 0.035, type: 'sine', attack: 0.3 });
        tone(out, at + 0.9, { from: from * 1.8, to: from * 1.2, dur: 0.8, vol: 0.03, type: 'sine', attack: 0.1 });
      }
      if (chance(3)) tone(out, at, { from: around(2200, 0.3), dur: 0.25, vol: 0.02, type: 'triangle', attack: 0.05 });
    },
  },
};

function playAmbient(track, at) {
  track.events(track.out, at);
}
