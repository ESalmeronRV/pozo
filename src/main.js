import { createGame, createDaily, step, STEP, DOOR, PERKS, activePerks, statBonus, doorNear, bossAwake, roundYield, UPGRADES, GIFTS, STOCK, WILD, VOID, HORIZON, cost } from './game.js';
import {
  load, update, storageOk, dayKey, seedFor, canPlay, nextRunAt, startRun, recordRun, buy, levelCap, startLevel, lostLevels,
  forgeSeal, newRound, giftOffer, completedRounds, helmetMarks, priceParts, affordable, SEAL_PRICE,
  dailySeed, canPlayDaily, startDaily, recordDaily, shownMark,
} from './save.js';
import { RELICS, ENDING, NEW_ROUND } from './lore.js';
import {
  PALETTE, MENU_LAYERS, ORE_ICONS, UPGRADE_ICONS, RELIC_ICONS, RELIC_SHADOWS, ZONE_NAMES, ICON_CHALLENGE, ICON_WAIT, ICON_CAP,
  GIFT_ICONS, ICON_CHECK, TWINKLE, zoneAt,
} from './art.js';
import { resize, render, drawTitle, drawSeal, drawHelmet, drawEnding, DEATH_TIME, MARK_TIME, MARK_CUT } from './scene.js';
import {
  initAudio, createWatcher, setScene, setDoor, endingScene, sfx, die, prefs, setPref, ZONE_SCENES,
} from './audio.js';

// shortcut: límite diario desactivado para probar el juego; poner a true antes de publicar.
const DAILY_LIMIT = true;

const $ = selector => document.querySelector(selector);
const canvas = $('canvas');
const menu = $('#menu');
const live = $('#live');
const touchControls = $('#touch-controls');
const main = $('main');
const listMinerals = counts => counts.flatMap((n, i) => (n ? [`${STOCK[i].name} ${n}`] : [])).join(', ');

for (const [name, color] of Object.entries(PALETTE)) document.documentElement.style.setProperty(`--${name}`, color);
$('meta[name="theme-color"]').content = PALETTE.night;
menu.style.backgroundImage = MENU_LAYERS.map(layer => `url(${layer.toDataURL()})`).join();
drawTitle($('#title'));
for (const [name, icon] of [['cap', ICON_CAP], ['check', ICON_CHECK], ['twinkle', TWINKLE[0]]]) {
  document.documentElement.style.setProperty(`--${name}`, `url(${icon.toDataURL()})`);
}
const giftUrls = Object.fromEntries(Object.entries(GIFT_ICONS).map(([id, icon]) => [id, icon.toDataURL()]));
$('#lift img').src = giftUrls.lift;

initAudio();

let game = null;
let watcher = null; // compara la partida antes y después de cada paso para saber qué suena
let viewHeight = 640;
let lastTime = 0;
let pending = 0;
let raf = 0;
let marking = null; // { t, calm, runs, marks } mientras se graba la raya, antes de caer
let dying = null; // { t, calm } mientras dura la secuencia de muerte
let ending = null; // { line, at } mientras se cuenta el final
let lateDay = ''; // día del reto acabado pasada la medianoche: su marca sigue a la vista
let held = false; // tras morir, las teclas que siguen pulsadas solo repiten: no cuentan
const taps = new Set(); // punteros que bajaron ya durante la secuencia

const KEYS = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'jet', KeyW: 'jet', Space: 'jet' };
const ZONES = ['left', 'right', 'jet'];
const keys = new Set();
const pointers = new Map();
const controlKeys = new Map();
const controlClicks = new Map();

// Los botones de sonido no mueven al minero ni saltan la muerte.
const onSound = e => Boolean(e.target.closest?.('#sound'));
for (const button of document.querySelectorAll('#sound button')) {
  const name = button.dataset.pref;
  const show = () => button.setAttribute('aria-pressed', prefs[name]);
  const toggle = () => {
    setPref(name, !prefs[name]);
    show();
    sfx('button');
  };
  button.onclick = e => {
    toggle();
    // Suelta el foco para que Espacio vuelva al jetpack o a saltar la muerte; con teclado, en el menú lo conserva.
    if (e.detail || game) button.blur();
  };
  // El navegador no genera click para un segundo dedo (mientras el primero juega).
  button.onpointerup = e => {
    if (!e.isPrimary && button.contains(document.elementFromPoint(e.clientX, e.clientY))) toggle();
  };
  show();
}

addEventListener('keydown', e => {
  if (onSound(e) && (e.code === 'Space' || e.code === 'Enter')) return;
  if (ending) {
    if (e.ctrlKey || e.metaKey || e.altKey || /^(Tab|Shift|Escape|F\d+)$/.test(e.key)) return; // del navegador
    e.preventDefault();
    if (!e.repeat) advanceEnding(); // una tecla que ya venía pulsada no cuenta
    return;
  }
  if (e.repeat && held) return e.preventDefault();
  held = false;
  if (dying) {
    if (e.ctrlKey || e.metaKey || e.altKey) return; // atajos del navegador
    if (KEYS[e.code] || e.code === 'Enter') e.preventDefault();
    held = true;
    return endDeath();
  }
  if (marking && !e.repeat && (KEYS[e.code] || e.code === 'Enter')) marking = null; // se salta, y la tecla ya juega
  if (!game || !KEYS[e.code]) return;
  e.preventDefault();
  keys.add(e.code);
});
addEventListener('keyup', e => {
  if (ending && e.code === 'Space' && !onSound(e)) e.preventDefault(); // soltar Espacio no pulsa el botón del final
  keys.delete(e.code);
  const action = controlKeys.get(e.code);
  if (action) {
    controlKeys.delete(e.code);
    syncControl(action);
  }
});
const releaseAll = () => {
  keys.clear();
  pointers.clear();
  controlKeys.clear();
  for (const timeout of controlClicks.values()) clearTimeout(timeout);
  controlClicks.clear();
  for (const button of touchControls.querySelectorAll('button')) button.setAttribute('aria-pressed', 'false');
};
addEventListener('blur', releaseAll);
// Se salta al soltar un toque nuevo; el que ya estaba apoyado al morir no cuenta.
addEventListener('pointerdown', e => {
  if (onSound(e)) return;
  marking = null;
  if (dying) taps.add(e.pointerId);
});
addEventListener('pointerup', e => { if (dying && taps.has(e.pointerId)) endDeath(); });

// Una pulsación que empezó antes de aparecer una pantalla o un botón no lo pulsa al levantarse.
const down = new Set();
const stale = new Set();
let staleClick = false; // el click llega justo después de su pointerup
const expirePresses = () => down.forEach(id => stale.add(id));
addEventListener('pointerdown', e => { down.add(e.pointerId); stale.delete(e.pointerId); }, true);
for (const type of ['pointerup', 'pointercancel']) {
  addEventListener(type, e => { down.delete(e.pointerId); staleClick = stale.delete(e.pointerId); }, true);
}
addEventListener('click', e => {
  if (!staleClick || !e.detail) return; // sin detail: teclado o lector de pantalla
  e.preventDefault();
  e.stopPropagation();
}, true);

function trackPointer(e) {
  const box = canvas.getBoundingClientRect();
  const zone = Math.floor((e.clientX - box.left) / box.width * ZONES.length);
  pointers.set(e.pointerId, ZONES[Math.max(0, Math.min(ZONES.length - 1, zone))]);
}
canvas.addEventListener('pointerdown', e => { trackPointer(e); canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', e => { if (pointers.has(e.pointerId)) trackPointer(e); });
for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, e => pointers.delete(e.pointerId));
canvas.addEventListener('contextmenu', e => e.preventDefault());

// Controles HTML multitáctiles. Cada puntero conserva su acción en el mapa común.
function syncControl(action) {
  const pressed = [...pointers.values(), ...controlKeys.values(), ...controlClicks.keys()].includes(action);
  const button = touchControls.querySelector(`[data-action="${action}"]`);
  if (button) button.setAttribute('aria-pressed', String(pressed));
}

for (const button of touchControls.querySelectorAll('button')) {
  let keyboardClickPending = false;
  let keyboardClickTimer = 0;
  button.addEventListener('pointerdown', e => {
    e.preventDefault();
    marking = null;
    pointers.set(e.pointerId, button.dataset.action);
    syncControl(button.dataset.action);
    button.setPointerCapture(e.pointerId);
  });
  const release = e => {
    pointers.delete(e.pointerId);
    syncControl(button.dataset.action);
  };
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', release);
  button.addEventListener('contextmenu', e => e.preventDefault());
  button.addEventListener('keydown', e => {
    if (e.code !== 'Space' && e.code !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation(); // no dejes que Espacio active también el jetpack global
    if (e.repeat) return;
    clearTimeout(keyboardClickTimer);
    keyboardClickPending = true;
    marking = null;
    controlKeys.set(e.code, button.dataset.action);
    syncControl(button.dataset.action);
  });
  button.addEventListener('keyup', e => {
    const action = controlKeys.get(e.code);
    if (!action) return;
    controlKeys.delete(e.code);
    syncControl(action);
    // Descarta el click nativo asociado a esta tecla; sin click, libera el guard al terminar el evento.
    keyboardClickTimer = setTimeout(() => { keyboardClickPending = false; }, 0);
  });
  button.addEventListener('blur', () => {
    for (const [code, action] of controlKeys) {
      if (action === button.dataset.action) controlKeys.delete(code);
    }
    keyboardClickPending = false;
    clearTimeout(keyboardClickTimer);
    syncControl(button.dataset.action);
  });
  // Los clicks sintetizados por lectores de pantalla también producen un pulso de entrada.
  // Clicks de puntero (detail > 0) ya se gestionan como pulsación mantenida arriba.
  button.addEventListener('click', e => {
    if (e.detail !== 0) return;
    if (keyboardClickPending) {
      keyboardClickPending = false;
      clearTimeout(keyboardClickTimer);
      return;
    }
    const action = button.dataset.action;
    clearTimeout(controlClicks.get(action));
    controlClicks.set(action, setTimeout(() => {
      controlClicks.delete(action);
      syncControl(action);
    }, 120));
    marking = null;
    syncControl(action);
  });
}

function readInput() {
  const active = new Set([...pointers.values(), ...controlKeys.values(), ...controlClicks.keys(), ...[...keys].map(code => KEYS[code])]);
  return { left: active.has('left'), right: active.has('right'), jet: active.has('jet') };
}

new ResizeObserver(([entry]) => {
  // Píxeles reales del dispositivo: así cada píxel de arte mide lo mismo.
  const size = (real, css) => {
    const estimate = Math.round(css * devicePixelRatio);
    return Math.abs(real - estimate) <= 2 ? real : estimate; // al emular móviles, Chrome informa mal
  };
  const real = entry.devicePixelContentBoxSize?.[0];
  canvas.width = size(real?.inlineSize, canvas.clientWidth);
  canvas.height = size(real?.blockSize, canvas.clientHeight);
  viewHeight = resize(canvas.width, canvas.height);
  if (game) draw();
}).observe(canvas);

function draw() {
  render(canvas, game, lastTime / 1000, dying, marking);
}

// Por la profundidad máxima: en el límite de dos zonas la música no va y viene.
// Vencido el jefe, la profundidad aún es de The Void (su sala está encima): se pasa ya al Horizonte.
const sceneOf = g => bossAwake(g) ? 'boss' : g.bossDown ? 'horizon' : ZONE_SCENES[Math.round(zoneAt(g.depth))];

function frame(time) {
  // Con tope: al ocultar la pestaña, la partida y la muerte siguen donde estaban.
  const elapsed = Math.max(0, Math.min(0.1, (time - lastTime) / 1000));
  lastTime = time;
  if (dying) return dyingFrame(elapsed);
  if (marking) return markingFrame(elapsed);
  pending += elapsed;
  const { depth } = game;
  const before = [...game.minerals];
  const relicsBefore = game.relics.length;
  const awake = bossAwake(game), down = game.bossDown;
  const breath = game.breath;
  const input = readInput();
  for (; pending >= STEP && !game.over; pending -= STEP) {
    watcher.before(game);
    step(game, input, viewHeight);
    for (const { name, arg } of watcher.after(game)) sfx(name, arg);
  }
  setScene(sceneOf(game));
  setDoor(doorNear(game));
  draw();
  const gained = game.minerals.map((n, i) => n - before[i]);
  const relics = game.relics.slice(relicsBefore);
  if (gained.some(Boolean) && !game.daily) live.textContent = listMinerals(game.minerals);
  if (relics.length) live.textContent = `Reliquia encontrada: ${relics.map(i => RELICS[i].name).join(', ')}`;
  if (!awake && bossAwake(game)) live.textContent = 'El Devorador despierta. Cáele encima cuando pare.';
  if (!down && game.bossDown) live.textContent = `Devorador vencido. El Horizonte se abre.${game.seal ? ' Al otro lado, la puerta: quédate quieto en ella para cruzarla.' : ''}`;
  if (breath && !game.breath) live.textContent = 'Segundo aliento: recuperas aire.';
  let sealed = false;
  if (game.daily) { // solo cuenta la profundidad
    if (game.depth !== depth) update(save => recordDaily(save, game.day, game.depth));
  } else if (gained.some(Boolean) || relics.length || game.depth !== depth || game.over) {
    sealed = update(save => recordRun(save, gained, game.minerals, game.depth, game.relics, { round: game.round, won: game.won, slain: Boolean(game.bossDown) }));
  }
  // No es una muerte: ya está guardado. Si otra pestaña ya había sellado o reiniciado, no hay final que contar.
  if (game.won) {
    if (sealed) return startEnding();
    sfx('jet', false); // sin final ni muerte, nadie más lo apaga
    return endDeath();
  }
  if (game.over) startDeath();
  raf = requestAnimationFrame(frame);
}

// ▶ EMPIEZA LA MUERTE: ya está todo guardado y la simulación no vuelve a avanzar.
function startDeath() {
  dying = { t: 0, calm: matchMedia('(prefers-reduced-motion: reduce)').matches };
  held = true;
  taps.clear();
  releaseAll();
  die(DEATH_TIME[dying.calm ? 'calm' : 'full']);
  live.textContent = 'Sin aire.';
}

// La raya del casco: la partida ya existe, pero aún no avanza.
function markingFrame(elapsed) {
  const before = marking.t;
  marking.t += elapsed;
  const cut = marking.calm ? 0 : MARK_CUT;
  if (before <= cut && marking.t > cut) sfx('mark');
  if (marking.t >= MARK_TIME[marking.calm ? 'calm' : 'full']) marking = null;
  draw();
  raf = requestAnimationFrame(frame);
}

function dyingFrame(elapsed) {
  dying.t += elapsed;
  if (dying.t >= DEATH_TIME[dying.calm ? 'calm' : 'full']) return endDeath();
  draw();
  raf = requestAnimationFrame(frame);
}

// ■ APARECE EL MENÚ: al terminar la secuencia o al saltarla.
function endDeath() {
  cancelAnimationFrame(raf);
  const daily = game?.daily;
  if (daily && game.day !== dayKey(new Date())) lateDay = game.day;
  game = dying = null;
  releaseAll();
  returnToMenu(daily ? '#daily-marks' : '#summary');
}

function returnToMenu(result = '#summary') {
  setScene('title');
  touchControls.hidden = true;
  main.classList.remove('playing');
  // Mientras aparece no responde: ni el toque que salta ni uno de jugar deben pulsar un botón.
  menu.inert = true;
  menu.classList.add('arrive');
  showMenu();
  menu.scrollTop = 0;
  if (result === '#daily-marks') $('#daily').scrollIntoView({ block: 'center' }); // la marca, a la vista
  live.textContent = $(result).textContent;
  setTimeout(() => {
    expirePresses();
    menu.inert = false;
    menu.focus({ preventScroll: true }); // Tab lleva a «Descender»; Espacio no empieza otro sin querer
  }, 400);
}

// ★ EL FINAL: una frase tras otra, y al menú.
function startEnding() {
  game = null;
  expirePresses();
  releaseAll();
  touchControls.hidden = true;
  main.classList.remove('playing');
  const save = load();
  ending = { line: -1, at: -Infinity, calm: matchMedia('(prefers-reduced-motion: reduce)').matches, marks: helmetMarks(save), slain: save.slain > 0 };
  $('#ending').hidden = false;
  $('#ending').focus({ preventScroll: true });
  advanceEnding();
  if (!ending.calm) raf = requestAnimationFrame(endingFrame);
}

// Con movimiento reducido, cada estampa se pinta una vez y ya terminada.
function drawScene() {
  const t = ending.calm ? 99 : (performance.now() - ending.at) / 1000;
  drawEnding($('#ending canvas'), ending.line, t, ending.marks, ending.slain);
}

function endingFrame() {
  if (!ending) return;
  drawScene();
  raf = requestAnimationFrame(endingFrame);
}

function advanceEnding() {
  // La pausa evita saltarse una frase con el toque que aún venía de jugar.
  if (performance.now() - ending.at < 600) return;
  ending = { ...ending, line: ending.line + 1, at: performance.now() };
  if (ending.line < ENDING.length) {
    $('#ending span').textContent = live.textContent = ENDING[ending.line];
    $('#ending').classList.toggle('dawn', ending.line === ENDING.length - 1);
    drawScene();
    endingScene(ending.line);
    return;
  }
  cancelAnimationFrame(raf);
  ending = null;
  $('#ending').hidden = true;
  returnToMenu();
}
$('#ending').onclick = advanceEnding; // toque, ratón y lector de pantalla
// Con la pestaña oculta el sonido se detiene: el reloj de la estampa también, para que sigan a la vez.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = performance.now();
  else if (ending) ending.at += performance.now() - hiddenAt;
});

function start() {
  const day = dayKey(new Date());
  if (!update(save => startRun(save, day, DAILY_LIMIT))) return showMenu();
  const save = load();
  const { levels, relics, round, seal, open, slain, runs, gifts, lift } = save;
  marking = { t: 0, calm: matchMedia('(prefers-reduced-motion: reduce)').matches, runs, marks: helmetMarks(save), slain: slain > 0 };
  game = createGame(DAILY_LIMIT ? seedFor(day) : Date.now(), levels, relics, { round, seal, open, gifts, lift });
  watcher = createWatcher(relics);
  enter(`Descenso ${runs}`);
}

// Sin raya en el casco: el reto no es un descenso de la partida.
function startChallenge() {
  const day = dayKey(new Date());
  if (!update(save => startDaily(save, day, DAILY_LIMIT))) return showMenu();
  marking = null;
  game = createDaily(dailySeed(day));
  game.day = day;
  watcher = createWatcher();
  enter('Reto diario');
}

function enter(message) {
  sfx('button');
  setScene(sceneOf(game)); // con el montacargas, directa a su zona
  menu.hidden = true;
  menu.classList.remove('arrive');
  touchControls.hidden = false;
  main.classList.add('playing');
  live.textContent = message;
  pending = 0;
  lastTime = performance.now();
  raf = requestAnimationFrame(frame);
}

const oreUrls = ORE_ICONS.map(icon => icon.toDataURL());
const oreImage = (i, alt) => Object.assign(new Image(), { src: oreUrls[i], alt, title: alt, className: 'ore' });
const span = (className, content) => Object.assign(document.createElement('span'), { className, textContent: content });
// Lo que solo se ve: los lectores de pantalla ya tienen su propio texto.
const visual = (className, content) => {
  const node = span(className, content);
  node.ariaHidden = 'true';
  return node;
};

// Una línea del precio: mineral, cuánto pide y cuánto falta o cuánto pone la materia oscura.
function priceLine({ mineral, amount, wild, missing }) {
  const { name } = STOCK[mineral];
  const state = span('state', '');
  if (missing > 0) state.append(span('sr', ', falta '), visual('', 'faltan '), String(missing));
  else if (wild) state.append(span('sr', `, ${wild} con `), oreImage(WILD, STOCK[WILD].name), visual('', ` ${wild}`));
  else state.append(visual('', 'listo'));
  const line = span(missing > 0 ? 'missing' : 'enough', '');
  line.append(oreImage(mineral, name), visual('name', name), span('amount', amount), state);
  return line;
}

const stockCounts = STOCK.map(({ name }, i) => {
  const item = document.createElement('li');
  const amount = document.createElement('b');
  item.append(oreImage(i, ''), span('', name), amount);
  $('#inventory').append(item);
  return amount;
});

const shopButtons = Object.keys(UPGRADES).map(id => {
  const button = document.createElement('button');
  button.innerHTML = '<span class="slot"><img class="icon" alt=""></span><span class="what"><b></b><small></small></span><span class="price"></span>';
  button.querySelector('.icon').src = UPGRADE_ICONS[id].toDataURL();
  button.onclick = () => {
    if (update(save => buy(save, id))) sfx('buy');
    showMenu();
  };
  $('#shop').append(button);
  return [id, button];
});

const relicUrls = RELIC_ICONS.map(icon => icon.toDataURL());
const shadowUrls = RELIC_SHADOWS.map(icon => icon.toDataURL());

// Una ficha del Diario: la pieza y su historia, o su silueta y dónde buscarla.
function relicCard({ zone, name, text }, i, found) {
  const item = document.createElement('li');
  item.className = `zone${zone}${found ? '' : ' unknown'}`;
  const art = new Image();
  art.src = (found ? relicUrls : shadowUrls)[i];
  art.alt = '';
  const slot = span('slot', '');
  slot.append(art);
  item.append(slot, span('name', found ? name : 'Sin encontrar'), span('zone', ZONE_NAMES[zone]));
  if (found) item.append(span('text', text));
  return item;
}

function showJournal(found) {
  const perks = activePerks(found);
  $('#perks').replaceChildren(...PERKS.map((perk, zone) => {
    const got = RELICS.filter((relic, i) => relic.zone === zone && found.includes(i)).length;
    const item = document.createElement('li');
    item.className = `zone${zone}${perks[zone] ? ' on' : ''}`;
    item.append(
      span('name', ZONE_NAMES[zone]), span('badge', perks[zone] ? 'Activa' : 'Pendiente'),
      span('text', perk), span('count', `${got} de 3 reliquias`),
    );
    return item;
  }));
  // Una casilla por reliquia, a la vista aunque el Diario esté cerrado.
  const progress = visual('progress', '');
  progress.append(...RELICS.map((_, i) => span(found.includes(i) ? 'got' : '', '')));
  $('#journal summary').replaceChildren(`Diario: ${found.length} de ${RELICS.length} reliquias`, progress);
  $('#journal ol').replaceChildren(...RELICS.map((relic, i) => relicCard(relic, i, found.includes(i))));
}

const waitUntil = (date, now) => {
  const minutes = Math.ceil((date - now) / 60000);
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

function refreshStart(save) {
  const now = new Date();
  const today = dayKey(now);
  const ready = !DAILY_LIMIT || canPlay(save, today);
  $('#start').disabled = !ready;
  $('#start').textContent = ready ? 'Descender' : `Próximo descenso en ${waitUntil(nextRunAt(save), now)}`;

  const { day, best } = save.daily;
  const { label, depth } = shownMark(save, today, { limited: DAILY_LIMIT, late: lateDay });
  const open = !DAILY_LIMIT || canPlayDaily(save, today);
  $('#challenge').disabled = !open;
  $('#challenge span').textContent = open ? 'Reto diario' : `Próximo reto en ${waitUntil(nextRunAt({ lastDay: day }), now)}`;
  const icon = challengeIcons[open ? 0 : 1];
  if ($('#challenge img').src !== icon) $('#challenge img').src = icon;
  $('#daily-marks span').firstChild.data = label;
  const marks = [depth === null ? 'sin jugar' : `${depth} m`, best ? `${best} m` : 'ninguno'];
  document.querySelectorAll('#daily-marks b').forEach((node, i) => {
    node.textContent = marks[i];
    node.classList.toggle('none', !marks[i].endsWith(' m'));
  });
}
const challengeIcons = [ICON_CHALLENGE, ICON_WAIT].map(icon => icon.toDataURL());

// El sello: no se enseña nada hasta tener todas las reliquias.
function showGoal(save) {
  const rounds = completedRounds(save);
  $('#rounds').hidden = !rounds && !save.slain;
  if (!$('#rounds').hidden) {
    drawHelmet($('#rounds canvas'), helmetMarks(save), save.slain > 0);
    $('#rounds p').textContent = [
      rounds && `Vueltas completadas: ${rounds}.`, save.slain && `Devorador vencido: ${save.slain}.`, `Rayas en el casco: ${helmetMarks(save)}.`,
    ].filter(Boolean).join(' ');
  }
  $('#goal').hidden = save.relics.length < RELICS.length;
  if ($('#goal').hidden) return;
  const pending = !save.seal && !save.sealed;
  const parts = priceParts(save, SEAL_PRICE);
  const ready = parts.map(part => !pending || !part.missing);
  drawSeal($('#seal'), ready, !pending);
  $('#goal').classList.toggle('forged', !pending);
  $('#goal .badge').textContent = save.sealed ? 'Puerta sellada' : save.seal ? 'Sello forjado'
    : `Sin forjar: ${ready.filter(Boolean).length} de ${ready.length} minerales`;
  $('#goal p').textContent = save.sealed ? 'La puerta está sellada. Puedes seguir bajando.'
    : save.seal ? `Llevas el sello. La puerta está a ${DOOR}\u00a0m.`
      : `Forja el sello y llévalo a la puerta, a ${DOOR}\u00a0m.`;
  $('#goal .price').hidden = $('#forge').hidden = !pending;
  $('#goal .price').replaceChildren(...parts.map(priceLine));
  $('#forge').disabled = !affordable(save, SEAL_PRICE);
  $('#restart').hidden = !save.sealed;
  $('#gain').replaceChildren(
    span('', `Otra vuelta: ${nextRound(save.round)}${giftOffer(save).length ? ' Además, eliges un don para siempre.' : ''}`),
    ' ', span('lose', 'Pierdes niveles y minerales, y el pozo será más duro.'),
  );
}

function giftSlot(id) {
  const slot = span('slot gift', '');
  slot.append(Object.assign(new Image(), { src: giftUrls[id], alt: '' }));
  return slot;
}

function showGifts(save) {
  $('#owned').hidden = !save.gifts.length;
  $('#owned ul').replaceChildren(...save.gifts.map(id => {
    const item = document.createElement('li');
    item.append(giftSlot(id), span('name', GIFTS[id].name), span('', GIFTS[id].text));
    return item;
  }));
  $('#lift').hidden = !save.gifts.includes('lift');
  $('#lift').setAttribute('aria-pressed', save.lift);
  $('#lift b').textContent = save.lift ? 'Sí' : 'No';
}

// Qué da la vuelta siguiente. Los niveles, como los numera la tienda (el 0 es el 1).
function nextRound(round) {
  const next = round + 1;
  return `empiezas con el equipo en el nivel ${startLevel(next) + 1}, el tope sube al ${levelCap(next) + 1} y el mineral extra pasa a +${Math.round(100 * (roundYield(next) - 1))} %.`;
}

// El botón pulsado desaparece: el foco pasa al sello y se anuncia lo que ha pasado.
function goalDone(sound, message, arg) {
  sfx(sound, arg);
  showMenu();
  $('#goal').focus({ preventScroll: true });
  live.textContent = message;
}

$('#forge').onclick = () => {
  if (update(forgeSeal)) goalDone('forge', `Sello forjado. Llévalo a la puerta, a ${DOOR}\u00a0m.`);
  else showMenu();
};

let asked = null; // la partida que se veía al preguntar
let armed = false;
let arming = 0;
const yes = $('#again [value="yes"]');
$('#again p').textContent = NEW_ROUND;
$('#heir div').append(...Object.entries(UPGRADES).map(([id, { name }]) => {
  const label = document.createElement('label');
  const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'heir', value: id });
  label.append(radio, Object.assign(new Image(), { src: UPGRADE_ICONS[id].toDataURL(), alt: '' }), span('', name));
  return label;
}));
const chosenGift = () => $('#gifts input:checked')?.value;
const chosenHeir = () => $('#heir input:checked')?.value ?? '';

// Sin don (si se ofrece alguno) y sin pieza (con Herencia) no se puede confirmar.
function refreshChoice() {
  const gift = chosenGift();
  const inherits = asked.gifts.includes('heir') || gift === 'heir';
  const heir = inherits ? chosenHeir() : '';
  $('#heir').hidden = !inherits;
  $('#heir p').hidden = Boolean(heir);
  $('#lost-levels').textContent = lostLevels(asked, heir);
  yes.disabled = !armed || (giftOffer(asked).length > 0 && !gift) || (inherits && !heir);
}
$('#gifts').onchange = () => { sfx('pickGift'); refreshChoice(); };
$('#heir').onchange = () => { sfx('button'); refreshChoice(); };

$('#restart').onclick = () => {
  asked = load();
  const sum = values => values.reduce((total, n) => total + n, 0);
  $('#lost-minerals').textContent = sum(asked.minerals);
  $('#won').replaceChildren(span('title', 'Ganas:'), ' ', span('', nextRound(asked.round)));
  const offer = giftOffer(asked);
  $('#gifts').hidden = !offer.length;
  $('#gifts div').replaceChildren(...offer.map(id => {
    const label = document.createElement('label');
    const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'gift', value: id });
    label.append(radio, giftSlot(id), span('name', GIFTS[id].name), visual('check', ''), span('text', GIFTS[id].text));
    return label;
  }));
  for (const radio of document.querySelectorAll('#heir input')) radio.checked = radio.value === asked.heir;
  // Un doble toque sobre «Empezar otra vuelta» no llega a confirmar: el «sí» tarda un momento en activarse.
  armed = false;
  refreshChoice();
  clearTimeout(arming);
  arming = setTimeout(() => { expirePresses(); armed = true; refreshChoice(); }, 900);
  $('#again').returnValue = '';
  $('#again').showModal();
  // El foco empieza arriba, en lo que hay que elegir, y no en «Cancelar».
  $('#gifts input')?.focus({ preventScroll: true });
  $('#again').scrollTop = 0;
};
$('#again').onclose = () => {
  if ($('#again').returnValue !== 'yes') return;
  const gift = chosenGift();
  const heir = chosenHeir();
  if (update(save => newRound(save, asked.round, gift, heir))) {
    goalDone('round', `Empieza otra vuelta.${gift ? ` Don: ${GIFTS[gift].name}.` : ''}`, gift);
  } else showMenu();
};

$('#lift').onclick = () => {
  const on = $('#lift').getAttribute('aria-pressed') !== 'true';
  update(save => { save.lift = on; });
  sfx('button');
  showMenu();
};

function showMenu() {
  const save = load();
  const bonus = statBonus(save.relics);
  menu.hidden = false;
  const found = listMinerals(save.last.minerals);
  const relics = save.last.relics.map(i => ` Reliquia: ${RELICS[i].name}.`).join('');
  $('#summary').textContent = save.lastDay
    ? `Último descenso: ${save.last.depth} m, ${found || 'sin minerales'}.${relics} Récord: ${save.best} m.`
    : 'Un descenso al día. Aprovéchalo.';
  stockCounts.forEach((amount, i) => {
    amount.textContent = save.minerals[i];
    amount.parentElement.classList.toggle('none', !save.minerals[i]);
  });
  // La materia oscura no se enseña hasta haber pasado el Devorador; él se insinúa desde The Void.
  stockCounts[WILD].parentElement.hidden = !save.slain && !save.minerals[WILD];
  $('#omen').hidden = save.best < VOID;
  $('#omen').textContent = save.open ? `El paso a ${HORIZON} m está abierto. Cuanto más hondo, más da cada veta.`
    : save.slain ? `El Devorador ha vuelto a cerrar el paso a ${HORIZON} m.`
      : `Algo enorme respira a ${HORIZON} m y no deja pasar a nadie.`;
  $('#warning').textContent = storageOk ? '' : 'El navegador no permite guardar: perderás el progreso al cerrar.';
  for (const [id, button] of shopButtons) {
    const { name, value, label } = UPGRADES[id];
    const level = save.levels[id];
    button.querySelector('b').textContent = `${name} ${level + 1}`;
    // Dos trozos: si no caben, parten por la flecha.
    const show = l => label(value(l) + (bonus[id] ?? 0));
    const capped = level >= levelCap(save.round);
    button.querySelector('small').replaceChildren(...(capped ? [span('', show(level))]
      : [span('', `${show(level)} →`), ' ', span('', show(level + 1))]));
    const price = cost(id, level);
    button.classList.toggle('capped', capped);
    button.querySelector('.price').classList.toggle('capped', capped);
    button.querySelector('.price').replaceChildren(...(capped
      ? ['Tope de esta vuelta. Cerrar la vuelta lo sube.']
      : priceParts(save, price).map(priceLine)));
    button.disabled = capped || !affordable(save, price);
  }
  showJournal(save.relics);
  showGoal(save);
  showGifts(save);
  refreshStart(save);
}

$('#start').onclick = start;
$('#challenge').onclick = startChallenge;
$('#journal summary').onclick = () => sfx('button'); // al abrirlo y al cerrarlo
setInterval(() => { if (!game) refreshStart(load()); }, 1000);
addEventListener('storage', () => { if (!game && !ending) showMenu(); });
showMenu();
