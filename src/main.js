import { createGame, createDaily, restoreRankedGame, restoreSegmentedRankedGame, step, stepRanked, STEP, DOOR, PERKS, activePerks, statBonus, doorNear, bossAwake, roundYield, UPGRADES, GIFTS, STOCK, WILD, VOID, HORIZON, cost, RANKED_BLOCK_FRAMES, dailyUnlocked } from './game.js';
import {
  load, update, storageOk, dayKey, seedFor, canPlay, nextRunAt, startRun, recordRun, buy, levelCap, startLevel, lostLevels, parseSave, snapshot,
  forgeSeal, newRound, giftOffer, completedRounds, helmetMarks, priceParts, affordable, SEAL_PRICE,
  dailySeed, canPlayDaily, canStartDaily, rankedReplayPending, rankedVerificationNotice, rankedSessionMatches, rankedNoticeShouldClear, startDaily, recordDaily, shownMark, campaignStartPolicy, campaignRunUsed, mergeCampaignRunStatus, reconcileCampaignTicket, utcDayKey,
  localCampaignRemaining, rankedCampaignRemaining, matchesConfirmedCampaignStatus, campaignRemainingText, shouldPollCampaignCounter,
  firstCampaignDescent, claimRankedTutorial,
  savePendingRanked, loadPendingRanked, clearPendingRanked, preparePendingRanked, appendSegmentedInput, syncRankedSegment, matchesRankedCheckpoint, rankedRecoveryReadInterrupted, readRankedRecovery,
  PROGRESS_RESET_KEY, readProgressReset, progressResetFence, localProgressFence, recoverProgressReset, chooseCampaignSnapshot,
  acquireProgressLease, suspendProgressLease, progressLeaseReady, invalidatedByGeneration,
  mergeDailyRunStatus, canStartRankedDaily, loadRankedDailyMarks, recordRankedDailyMark,
} from './save.js';
import { API_URL } from './cloud-config.js';
import { CloudClient, CloudError, CREDENTIAL_KEY, MAX_REPLAY_FRAMES } from './cloud.js';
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
const tutorialDialog = $('#first-descent-tutorial');
const tutorialPlay = $('#first-descent-tutorial-play');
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
let runGeneration = 0; // invalida respuestas de inicio anteriores a otra partida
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
let tutorialPaused = false;
const taps = new Set(); // punteros que bajaron ya durante la secuencia
let rankedRun = null; // replay local de una partida online; nunca se envía dentro del bucle de pasos

let credentialStorage = null;
let credentialStorageError = null;
try { credentialStorage = localStorage; } catch (error) { credentialStorageError = error; }
const cloud = new CloudClient({ storage: credentialStorage });
cloud.progressFence = localProgressFence();
let cloudConflict = null;
let cloudResolving = false;
let cloudAccount = null;
let cloudAccountToken = null; // credencial cuya identidad se ha confirmado para cloudAccount
let volatileCloudToken = false;
let volatilePreviousToken = null;
let cloudSession = 0;
let accountOperation = 0;
let campaignRestore = 0;
let revealedKey = '';
let cloudCampaign = null;
let cloudCampaignMode = false;
let cloudCampaignPending = false;
let campaignRunStatus = null;
let campaignStatusCheckedDay = '';
let campaignStatusRetry = null;
cloud.acceptCampaign = (current, candidate) => chooseCampaignSnapshot(current, candidate, credentialStorage, cloudAccount?.id);
cloud.confirmCampaignStatus = (status, session, token, version) => {
  if (!currentCloudSession(session, token) || version !== runGeneration) return;
  cloud.campaignStatusConfirmed = null;
  const current = campaignRunStatus;
  if (!matchesConfirmedCampaignStatus(status, current, utcDayKey(), cloudCampaign?.generation)) return;
  cloud.campaignStatusConfirmed = { status: { ...status }, snapshot: current, session, token, runGeneration: version };
  let poll = cloud.campaignStatusPoll;
  if (!poll || poll.session !== session || poll.token !== token) {
    poll = cloud.campaignStatusPoll = { session, token, pending: false };
  }
  poll.day = status.day;
  poll.version = version;
  poll.next = Date.now() + 120_000;
};

function currentCloudSession(session, token) {
  if (!token || session !== cloudSession || token !== cloudAccountToken) return false;
  if (cloud.progressFence === null && typeof credentialStorage !== 'undefined' && credentialStorage) return false;
  if (typeof cloud.progressFence === 'string') {
    try {
      if (cloud.progressFence.endsWith(':pending') || progressResetFence(credentialStorage) !== cloud.progressFence) return false;
    } catch { return false; }
  }
  try {
    const stored = cloud.credentials.get();
    return stored === token || (volatileCloudToken && (stored === null || stored === volatilePreviousToken));
  } catch { return volatileCloudToken; }
}

const setOnlineStatus = message => {
  setOnlineStatus.revision = (setOnlineStatus.revision ?? 0) + 1;
  setOnlineStatus.lastMessage = message;
  const node = $('#online-status');
  if (node) node.textContent = message;
};
const setRankedRetry = visible => {
  cloud.rankedRetryVisible = Boolean(visible);
  const button = $('#ranked-retry'), backup = $('#ranked-export');
  if (button) button.hidden = !visible;
  if (backup) backup.hidden = !visible;
};
const errorText = error => {
  if (error?.message === 'ranked_in_other_tab') return 'El descenso está abierto en otra pestaña. Ciérrala y vuelve a intentarlo.';
  const code = error instanceof CloudError ? error.code : 'error_inesperado';
  if (code === 'url_not_configured' || code === 'invalid_api_url' || code === 'insecure_api_url') return 'El servicio online no está disponible.';
  if (code === 'credential_missing') return 'Enlaza una cuenta para usar la nube.';
  if (code === 'require_account') return 'Para descender online, crea una cuenta o enlaza tu llave. No se ha iniciado ningún descenso.';
  if (code === 'credential_storage_unavailable') return 'No se pudo acceder a la llave guardada en este navegador.';
  if (code === 'credential_lock_unavailable') return 'Este navegador no permite coordinar la llave entre pestañas; la partida local sigue disponible.';
  if (code === 'local_storage_unavailable') return 'No se pudo leer o guardar la partida local.';
  if (code === 'network_error') return 'No se pudo conectar. Comprueba tu conexión e inténtalo de nuevo.';
  if (code === 'revision_conflict') return 'La copia de la nube cambió. Vuelve a comparar antes de elegir.';
  if (code === 'state_revision_conflict') return 'Cambió la progresión clasificada en el servidor. Se actualizará antes de otra acción.';
  if (code === 'action_rejected') return 'El servidor rechazó la acción: revisa los minerales, reliquias o requisitos.';
  if (code === 'ranked_disabled') return 'La clasificación no está disponible por ahora.';
  if (code === 'daily_locked') return 'El reto se desbloquea al sellar la puerta o empezar otra vuelta.';
  if (code === 'run_invalidated') return 'El descenso pertenece a una partida reiniciada y ya no puede recuperarse.';
  if (code === 'replay_protocol_unavailable' || code === 'replay_version_unavailable') return 'El descenso pendiente usa una versión no disponible; sus datos permanecen guardados.';
  if (code === 'credential_rotated') return 'La llave cambió en otra sesión. Enlaza la llave nueva.';
  if (error?.status === 401) return 'No se pudo acceder a la cuenta. Revisa la llave privada y vuelve a enlazarla.';
  if (code === 'invalid_api_key') return 'Revisa la llave privada e inténtalo de nuevo.';
  if (code === 'invalid_alias') return 'Revisa el nombre público e inténtalo de nuevo.';
  if (code === 'clipboard_unavailable') return 'El navegador no permite copiarla. Prueba a descargarla.';
  return 'No se pudo completar la operación. Inténtalo de nuevo.';
};
const showOnlineError = error => setOnlineStatus(errorText(error));
const campaignAttemptMessage = 'Ya usaste los tres descensos de campaña de hoy. Podrás volver a jugar cuando cambie el día UTC.';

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
  if (tutorialPaused) return;
  if ((onSound(e) || e.target.closest?.('#ranked-pause')) && (e.code === 'Space' || e.code === 'Enter')) return;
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
function openFirstDescentTutorial() {
  if (!tutorialDialog || !tutorialPlay || typeof tutorialDialog.showModal !== 'function') return false;
  releaseAll();
  tutorialPaused = true;
  try {
    tutorialDialog.showModal();
    document.querySelector('#first-descent-tutorial-title')?.focus({ preventScroll: true });
    return true;
  } catch {
    tutorialPaused = false;
    return false;
  }
}
tutorialDialog?.addEventListener('close', () => {
  if (!tutorialPaused) return;
  tutorialPaused = false;
  releaseAll();
  pending = 0;
  lastTime = performance.now();
});
tutorialPlay?.addEventListener('click', () => tutorialDialog?.close());
addEventListener('blur', releaseAll);
// Se salta al soltar un toque nuevo; el que ya estaba apoyado al morir no cuenta.
addEventListener('pointerdown', e => {
  if (tutorialPaused || onSound(e)) return;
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
canvas.addEventListener('pointerdown', e => { if (!tutorialPaused) { trackPointer(e); canvas.setPointerCapture(e.pointerId); } });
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
    if (tutorialPaused) return;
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
    if (tutorialPaused) return;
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
    if (tutorialPaused) return;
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
  if (game?.localResetFence !== undefined && typeof localProgressFence === 'function') {
    const fence = localProgressFence();
    if (fence !== game.localResetFence || fence?.endsWith(':pending')) {
      cancelAnimationFrame(raf);
      game = dying = marking = null;
      releaseAll();
      returnToMenu();
      setOnlineStatus('El progreso cambió por un reinicio en otra pestaña. Este descenso se ha detenido.');
      return;
    }
  }
  if (tutorialPaused) {
    pending = 0;
    lastTime = time;
    raf = requestAnimationFrame(frame);
    return;
  }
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
  const mask = Number(Boolean(input.left)) | (Number(Boolean(input.right)) << 1) | (Number(Boolean(input.jet)) << 2);
  const activeRankedRun = game.daily && rankedRun?.mode !== 'daily' ? null : rankedRun;
  for (; pending >= STEP && !game.over; pending -= STEP) {
    if (activeRankedRun?.protocol === 2) {
      if (activeRankedRun.conflict || activeRankedRun.awaitingCredential
        || activeRankedRun.accountId !== cloudAccount?.id || activeRankedRun.session !== cloudSession
        || !currentCloudSession(cloudSession, cloudAccountToken)) {
        if (!activeRankedRun.conflict) {
          rankedLiveNotice('Descenso en pausa. Confirma la misma cuenta para continuar.');
        }
        pending = 0;
        break;
      }
      try {
        activeRankedRun.record = appendSegmentedInput(credentialStorage, activeRankedRun.record, mask);
        if (activeRankedRun.storageBlocked) {
          activeRankedRun.storageBlocked = false;
          rankedLiveNotice('');
          setOnlineStatus('Descenso reanudado. Las entradas siguen guardándose en este navegador.');
        }
      } catch {
        if (!activeRankedRun.storageBlocked) {
          rankedLiveNotice('Descenso en pausa: no hay espacio para guardar. Libera espacio; se reintentará sin perder entradas.');
        }
        activeRankedRun.storageBlocked = true;
        pending = 0;
        break;
      }
      watcher.before(game);
      stepRanked(game, input);
      activeRankedRun.ended = game.over;
      void syncSegmentedRun(activeRankedRun);
    } else if (activeRankedRun) {
      if (activeRankedRun.eligible && activeRankedRun.replay.length < activeRankedRun.maxFrames) {
        const replay = activeRankedRun.replay + mask;
        if (activeRankedRun.persisted) {
          // Legacy también guarda cada paso antes de simular: el replay entero
          // crece y su serialización síncrona puede afectar al rendimiento.
          try {
            savePendingRanked(credentialStorage, { ...activeRankedRun, replay });
            activeRankedRun.storageBlocked = false;
          } catch {
            if (!activeRankedRun.storageBlocked) setOnlineStatus('No se puede guardar el descenso. Está en pausa hasta que el navegador permita guardar.');
            activeRankedRun.storageBlocked = true;
            pending = 0;
            break;
          }
        }
        activeRankedRun.replay = replay;
      }
      else if (activeRankedRun.eligible) {
        activeRankedRun.eligible = false;
        setOnlineStatus('Esta partida ha durado demasiado para comprobar el resultado. Puedes seguir jugando, pero no aparecerá en la clasificación.');
      }
      watcher.before(game);
      stepRanked(game, input);
    } else {
      watcher.before(game);
      step(game, input, viewHeight);
    }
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
  if (!activeRankedRun) {
    if (game.daily) { // solo cuenta la profundidad
      if (game.depth !== depth) update(save => recordDaily(save, game.day, game.depth), game.localResetFence);
    } else if (gained.some(Boolean) || relics.length || game.depth !== depth || game.over) {
      sealed = update(save => recordRun(save, gained, game.minerals, game.depth, game.relics, { round: game.round, won: game.won, slain: Boolean(game.bossDown) }), game.localResetFence);
    }
  }
  if (game.over && activeRankedRun && !activeRankedRun.submitted) void finishRankedRun(activeRankedRun);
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
  if (tutorialPaused) {
    tutorialPaused = false;
    tutorialDialog?.close();
  }
  setScene('title');
  touchControls.hidden = true;
  main.classList.remove('playing');
  // Mientras aparece no responde: ni el toque que salta ni uno de jugar deben pulsar un botón.
  menu.inert = true;
  menu.classList.add('arrive');
  showMenu();
  if (rankedRun && !rankedRun.submitted && !rankedRun.awaitingCredential) void finishRankedRun(rankedRun);
  else if (!rankedRun && cloudAccount) resumeRankedForAccount(cloudAccount);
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
  if (cloudCampaignPending || game || rankedRun || onlineStartPending) return;
  const day = dayKey(new Date());
  let first = false, trusted = false;
  try {
    const local = snapshot();
    const raw = credentialStorage?.getItem('pozo');
    const data = raw === null ? {} : JSON.parse(raw);
    trusted = local.persistent && Boolean(credentialStorage) && Boolean(data) && typeof data === 'object' && !Array.isArray(data);
  } catch { /* sin almacenamiento fiable no se puede reconocer una partida nueva */ }
  if (!update(save => {
    first = trusted && firstCampaignDescent(save);
    return startRun(save, day, DAILY_LIMIT);
  })) {
    showMenu();
    if (API_URL && DAILY_LIMIT && !canPlay(load(), day)) {
      const message = 'No se pudo conectar y el límite del descenso local está alcanzado. Reintenta la conexión para jugar online.';
      setOnlineStatus(message);
      live.textContent = message;
    }
    return;
  }
  const save = load();
  const { levels, relics, round, seal, open, slain, runs, gifts, lift } = save;
  marking = { t: 0, calm: matchMedia('(prefers-reduced-motion: reduce)').matches, runs, marks: helmetMarks(save), slain: slain > 0 };
  game = createGame(DAILY_LIMIT ? seedFor(day) : Date.now(), levels, relics, { round, seal, open, gifts, lift });
  if (typeof localProgressFence === 'function') game.localResetFence = localProgressFence() ?? undefined;
  watcher = createWatcher(relics);
  enter(`Descenso ${runs}`, first && storageOk);
}

// Sin raya en el casco: el reto no es un descenso de la partida.
function startChallenge() {
  if (API_URL && cloudAccount && cloudCampaignMode) {
    void startOnline(false, 'daily');
    return;
  }
  const day = dayKey(new Date());
  if (!canStartDaily(load(), day, {
    limited: DAILY_LIMIT, gameActive: Boolean(game), onlineStartPending, rankedRun: Boolean(rankedRun),
    rankedRunPending: rankedReplayPending(rankedRun),
  })) return;
  if (!update(save => startDaily(save, day, DAILY_LIMIT))) return showMenu();
  marking = null;
  game = createDaily(dailySeed(day));
  if (typeof localProgressFence === 'function') game.localResetFence = localProgressFence() ?? undefined;
  game.day = day;
  watcher = createWatcher();
  enter('Reto diario');
}

function enter(message, tutorial = false) {
  runGeneration++;
  sfx('button');
  setScene(sceneOf(game)); // con el montacargas, directa a su zona
  menu.hidden = true;
  menu.classList.remove('arrive');
  touchControls.hidden = false;
  main.classList.add('playing');
  live.textContent = message;
  pending = 0;
  lastTime = performance.now();
  if (tutorial) openFirstDescentTutorial();
  raf = requestAnimationFrame(frame);
}

function downloadText(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function rankedLiveNotice(message) {
  const notice = $('#ranked-pause');
  const previous = notice?.querySelector('p').textContent;
  if (notice) {
    if (game && Boolean(message) !== !notice.hidden) releaseAll();
    notice.hidden = !message || !game;
    notice.querySelector('p').textContent = message;
  }
  if (message) {
    setOnlineStatus(message);
    live.textContent = message;
  } else {
    if (rankedNoticeShouldClear(previous, setOnlineStatus.lastMessage)) setOnlineStatus('');
    if (rankedNoticeShouldClear(previous, live.textContent)) live.textContent = '';
  }
}

function discardInvalidatedRun(run) {
  if (rankedRun !== run) return;
  run.conflict = true;
  let discarded = false;
  try { discarded = clearPendingRanked(credentialStorage, run.accountId, run.runId); } catch {}
  if (discarded || !run.persisted) {
    run.release?.();
    rankedRun = null;
  }
  if (game && (!game.daily || run.mode === 'daily')) {
    cancelAnimationFrame(raf);
    game = dying = marking = null;
    releaseAll();
    returnToMenu();
  }
  setRankedRetry(false);
  setOnlineStatus(discarded || !run.persisted
    ? 'El descenso pertenece a una partida reiniciada y se ha descartado.'
    : 'El descenso pertenece a una partida reiniciada. No se pudo borrar su cola; revisa el almacenamiento.');
  if (cloudAccount) void restoreCampaignState(cloudAccountToken);
}

async function discardRunFromOldGeneration(run, token, current) {
  if (typeof invalidatedByGeneration !== 'function' || !Number.isSafeInteger(run.record?.generation)) return false;
  try {
    const state = await cloud.getCampaignState(token);
    if (!current() || !invalidatedByGeneration(run.record, state)) return false;
    discardInvalidatedRun(run);
    return true;
  } catch { return false; }
}

async function syncSegmentedRun(run) {
  if (rankedRun !== run || run.syncing || run.conflict || run.awaitingCredential
    || (run.retryAt && Date.now() < run.retryAt)) return;
  const session = cloudSession, token = cloudAccountToken;
  const current = () => rankedRun === run && run.session === session && run.accountId === cloudAccount?.id
    && currentCloudSession(session, token);
  if (!current()) return;
  if (run.record.result) return finishSegmentedRun(run);
  if (!run.record.inflight && run.record.inputs.length < RANKED_BLOCK_FRAMES && !run.ended) return;
  run.syncing = true;
  let advanced = false;
  try {
    advanced = await syncRankedSegment({
      storage: credentialStorage, owner: run, current,
      post: segment => cloud.postRankedSegment(run.runId, segment, token),
      get: () => cloud.getRankedSegments(run.runId, token),
    });
    if (!current()) return;
    run.retryAt = 0;
    if (!run.storageBlocked) rankedLiveNotice('');
  } catch (error) {
    if (!current()) return;
    const code = error?.code ?? error?.message;
    if (code === 'run_invalidated' && error?.status === 409) {
      discardInvalidatedRun(run);
    } else if (code === 'run_not_found' && error?.status === 404
      && await discardRunFromOldGeneration(run, token, current)) {
      return;
    } else if (code === 'ranked_storage_unavailable') {
      run.retryAt = Date.now() + 5000;
      if (run.ended) {
        run.confirmationStoragePending = true;
        run.retryPending = true;
        setRankedRetry(true);
      }
      if (!run.storageBlocked) {
        setOnlineStatus(run.ended
          ? 'No se pudo guardar la confirmación. El descenso sigue guardado; se reintentará.'
          : 'No se pudo guardar la confirmación. El descenso continúa mientras haya espacio; se reintentará.');
      }
    } else if (code === 'state_revision_conflict' && error?.status === 409) {
      run.retryAt = Date.now() + 5000;
      setOnlineStatus(run.ended
        ? 'La progresión está cambiando. El descenso sigue guardado; se reintentará.'
        : 'La progresión está cambiando. El descenso continúa; se reintentará.');
    } else if (error?.status === 401) {
      run.rejectedSession = session;
      run.credentialRejection = {};
      run.awaitingCredential = true;
      run.retryPending = true;
      run.retryNotice = 'Llave rechazada. El descenso sigue guardado; confirma la misma cuenta para volver a enviar.';
      setRankedRetry(true);
      rankedLiveNotice(run.retryNotice);
    } else if (['segment_conflict', 'segment_offset_conflict', 'replay_protocol_unavailable', 'replay_version_unavailable', 'invalid_response'].includes(code)
      || (code !== 'network_error' && error?.status >= 400 && error.status < 500 && ![408, 429].includes(error.status))) {
      run.conflict = true;
      setRankedRetry(true);
      rankedLiveNotice('Descenso en pausa: otra sesión ha avanzado. Las entradas siguen guardadas; confirma la cuenta y resuelve el conflicto antes de continuar.');
    } else {
      run.retryAt = Date.now() + 5000;
      if (run.ended) {
        run.retryPending = true;
        setRankedRetry(true);
      }
      setOnlineStatus('Sin conexión con la clasificación. El descenso continúa mientras haya espacio para guardarlo.');
    }
  } finally {
    run.syncing = false;
    if (advanced && current()) {
      if (run.record.result) void finishSegmentedRun(run);
      else if (run.record.inflight || run.record.inputs.length >= RANKED_BLOCK_FRAMES || run.ended) {
        queueMicrotask(() => void syncSegmentedRun(run));
      }
    }
  }
  return advanced;
}

async function finishSegmentedRun(run) {
  if (rankedRun !== run || run.finishing || run.syncing || run.awaitingCredential || run.conflict) return;
  if (!run.record.result) return syncSegmentedRun(run);
  const session = cloudSession, token = cloudAccountToken;
  const current = () => rankedRun === run && run.session === session && run.accountId === cloudAccount?.id
    && currentCloudSession(session, token);
  if (!current()) return;
  run.finishing = true;
  try {
    const status = await cloud.getRankedSegments(run.runId, token);
    if (!current()) return;
    if (status.mode !== run.mode || status.day !== run.day || status.offset !== run.record.cursor
      || status.checkpoint !== null || !status.outcome
      || JSON.stringify(status.outcome) !== JSON.stringify(run.record.result.outcome)) {
      run.conflict = true;
      setRankedRetry(true);
      rankedLiveNotice('La cuenta o el resultado no coinciden. El descenso sigue guardado; confirma la cuenta y resuelve el conflicto.');
      return;
    }
    run.confirmedResult = { mode: status.mode, day: status.day, classification: 'server-replayed', outcome: status.outcome };
    await finishRankedRun(run, true);
  } catch (error) {
    if (!current()) return;
    if (error?.code === 'run_invalidated' && error.status === 409) {
      discardInvalidatedRun(run);
      return;
    }
    if (error?.code === 'run_not_found' && error.status === 404) {
      if (await discardRunFromOldGeneration(run, token, current)) return;
      run.conflict = true;
      run.retryPending = true;
      setRankedRetry(true);
      setOnlineStatus('No se encuentra el descenso. No se volverá a enviar automáticamente; conserva la copia y confirma la cuenta.');
      return;
    }
    run.retryAt = Date.now() + 5000;
    if (error?.status === 401) {
      run.awaitingCredential = true;
      run.rejectedSession = session;
      run.credentialRejection = {};
      run.retryNotice = 'Llave rechazada. El descenso sigue guardado; confirma la misma cuenta para volver a enviar.';
    }
    run.retryPending = true;
    setRankedRetry(true);
    setOnlineStatus('El descenso sigue guardado. Confirma la misma cuenta y reintenta la verificación.');
  } finally {
    run.finishing = false;
  }
}

async function finishRankedRun(run, segmentedVerified = false) {
  if (run.protocol === 2 && !segmentedVerified) return finishSegmentedRun(run);
  if (run.submitted || run.awaitingCredential) return;
  const session = cloudSession, token = cloudAccountToken;
  const sameSession = () => run.session === session && run.accountId === cloudAccount?.id
    && session === cloudSession && token === cloudAccountToken && rankedSessionMatches(run, {
      session, token, activeSession: cloudSession, activeToken: cloudAccountToken, accountId: cloudAccount?.id,
    });
  const showSessionProblem = (detail = '', reason = 'session') => {
    run.retryPending = true;
    run.awaitingCredential = true;
    run.retryNotice = rankedVerificationNotice(run, reason, detail);
    setRankedRetry(true);
    setOnlineStatus(run.retryNotice);
  };
  const sessionStillCurrent = (error = null, reason = 'session') => {
    if (currentCloudSession(session, token)) return true;
    if (rankedRun === run && sameSession()) showSessionProblem(error ? errorText(error) : '', reason);
    return false;
  };
  if (run.session !== session || run.accountId !== cloudAccount?.id || !currentCloudSession(session, token)) {
    run.awaitingCredential = true;
    if (sameSession()) showSessionProblem();
    else setOnlineStatus(run.persisted ? 'El resultado queda pendiente hasta confirmar la cuenta del descenso.'
      : rankedVerificationNotice(run, 'credential'));
    if (rankedRun === run && !game) refreshStart(load());
    return;
  }
  run.submitted = true;
  if (!run.eligible) {
    setOnlineStatus('No se pudo verificar el descenso porque duró demasiado. El resultado no se ha guardado en la campaña.');
    if (run.persisted) {
      try { clearPendingRanked(credentialStorage, run.accountId, run.runId); } catch {}
      run.release?.();
    }
    rankedRun = null;
    return;
  }
  setOnlineStatus(run.confirmedResult ? `Descenso verificado (${run.confirmedResult.outcome.depth} m). Actualizando progresión…`
    : 'Partida terminada. Comprobando el resultado…');
  let finished = false, updatingCampaign = false;
  try {
    if (run.deferredError) {
      const error = run.deferredError;
      delete run.deferredError;
      throw error;
    }
    const result = run.confirmedResult ?? await cloud.submitReplay(run.runId, run.replay, token, frames => {
      if (!currentCloudSession(session, token)) throw new CloudError('session_changed');
      const total = run.replay.length;
      setOnlineStatus(`Comprobando descenso: ${frames} de ${total} pasos.`);
    });
    if (result.classification !== 'server-replayed' || result.mode !== run.mode || result.day !== run.day) {
      throw new CloudError('invalid_response');
    }
    run.confirmedResult = result;
    if (!sessionStillCurrent()) return;
    // El servidor es la única fuente de depth clasificado o badge online.
    setOnlineStatus(`Descenso verificado: ${result.outcome.depth} m.`);
    if (run.mode === 'campaign') {
      updatingCampaign = true;
      try {
        const campaign = await cloud.getCampaignState(token);
        if (!sessionStillCurrent()) return;
        cloudCampaign = cloud.acceptCampaign ? cloud.acceptCampaign(cloudCampaign, campaign) : campaign;
        cloudCampaignMode = true;
        if (!game) showMenu();
      } catch (stateError) {
        if (stateError?.status === 401) throw stateError;
        if (!currentCloudSession(session, token) && !sameSession()) throw stateError;
        if (!sessionStillCurrent(stateError, 'campaign-session')) return;
        setOnlineStatus(`Descenso verificado (${result.outcome.depth} m), pero no se pudo actualizar la progresión: ${errorText(stateError)}`);
      }
      updatingCampaign = false;
    } else if (run.mode === 'daily') {
      if (!Number.isSafeInteger(run.record?.generation)) throw new CloudError('invalid_response');
      const campaign = await cloud.getCampaignState(token);
      if (!sessionStillCurrent()) return;
      if (campaign.generation > run.record.generation) {
        discardInvalidatedRun(run);
        return;
      }
      if (campaign.generation !== run.record.generation) throw new CloudError('invalid_response');
      recordRankedDailyMark(credentialStorage, {
        accountId: run.accountId, generation: run.record.generation, day: run.day,
        depth: result.outcome.depth, fence: cloud.progressFence,
      });
      cloudCampaign = cloud.acceptCampaign ? cloud.acceptCampaign(cloudCampaign, campaign) : campaign;
    }
    await refreshLeaderboard();
    if (!sessionStillCurrent()) return;
    if (run.persisted && !clearPendingRanked(credentialStorage, run.accountId, run.runId)) throw new Error('pending_replay_changed');
    finished = true;
  } catch (error) {
    if (error?.code === 'run_invalidated' && error.status === 409 && currentCloudSession(session, token)) {
      discardInvalidatedRun(run);
      return;
    }
    if (error.status === 401) {
      if (rankedRun !== run) return;
      run.rejectedSession = session;
      run.credentialRejection = {};
      run.awaitingCredential = true;
      run.retryPending = true;
      run.retryNotice = rankedVerificationNotice(run, updatingCampaign ? 'campaign-credential' : 'credential', errorText(error));
      if (run.accountId === cloudAccount?.id && run.session === cloudSession) {
        setRankedRetry(true);
        setOnlineStatus(run.retryNotice);
      }
      return;
    }
    if (!currentCloudSession(session, token)) {
      if (rankedRun === run) {
        if (sameSession()) showSessionProblem(errorText(error));
        else {
          run.retryPending = true;
          run.awaitingCredential = true;
          run.retryNotice = updatingCampaign ? rankedVerificationNotice(run, 'campaign', errorText(error))
            : run.persisted
            ? `El descenso sigue guardado y pendiente: ${errorText(error)} Pulsa «Reintentar descenso pendiente».`
            : rankedVerificationNotice(run, 'verification', errorText(error));
          if (run.accountId === cloudAccount?.id && run.session === cloudSession
            && currentCloudSession(cloudSession, cloudAccountToken)) {
            setRankedRetry(true);
            setOnlineStatus(run.retryNotice);
          }
        }
      }
      return;
    }
    if (game?.daily && run.mode !== 'daily') {
      run.deferredError = error;
      return;
    }
    run.retryPending = true;
    run.awaitingCredential = true;
    setRankedRetry(true);
    run.retryNotice = run.persisted
      ? `El descenso sigue guardado y pendiente: ${errorText(error)} Pulsa «Reintentar descenso pendiente».`
      : rankedVerificationNotice(run, 'verification', errorText(error));
    setOnlineStatus(run.retryNotice);
    return;
  } finally {
    if (rankedRun === run) {
      if (finished) {
        if (run.retryPending) setRankedRetry(false);
        run.release?.();
        rankedRun = null;
      }
      else {
        run.submitted = false;
        const confirmed = run.session === cloudSession && run.accountId === cloudAccount?.id
          && currentCloudSession(cloudSession, cloudAccountToken);
        if (!confirmed) {
          run.awaitingCredential = true;
          if (!run.retryPending && sameSession()) showSessionProblem();
          else if (!run.persisted && !run.retryPending) setOnlineStatus(rankedVerificationNotice(run, 'credential'));
        }
        if (run.awaitingCredential && !game) refreshStart(load());
        if (!run.awaitingCredential && confirmed && (!game || (game.over && (!game.daily || run.mode === 'daily')))) {
          void finishRankedRun(run);
        }
      }
    }
  }
}

function claimRankedFirstDescent(run) {
  if (!tutorialDialog || !tutorialPlay || typeof tutorialDialog.showModal !== 'function'
    || !run || run.mode !== 'campaign' || run.conflict || run.awaitingCredential
    || run.record?.generation !== cloudCampaign?.generation
    || !firstCampaignDescent(cloudCampaign?.state)
    || !firstCampaignDescent(parseSave(JSON.stringify({ ...run.config, runs: 0 })))
    || !currentCloudSession(run.session, cloudAccountToken)) return false;
  const record = claimRankedTutorial(credentialStorage, run.record, cloud.progressFence);
  if (!record) return false;
  run.record = record;
  return true;
}

let onlineStartPending = false;
function deferLocalFallback() {
  cloud.campaignCounterRankedDisplayed = false;
  cloud.campaignStatusConfirmed = null;
  cloudCampaignMode = false;
  cloud.campaignLocalFallback = true;
  setOnlineStatus('Sin conexión. No se ha iniciado ningún descenso. Pulsa de nuevo para reintentar online o jugar localmente.');
  refreshStart(load());
}

async function startOnline() {
  const recovering = arguments[0] === true;
  const mode = arguments[1] === 'daily' ? 'daily' : 'campaign';
  if (onlineStartPending || cloudCampaignPending || game || rankedRun) return;
  if (!recovering && mode === 'campaign' && campaignRunUsed(campaignRunStatus, utcDayKey(), cloudCampaign?.generation)) {
    setOnlineStatus(campaignAttemptMessage);
    return;
  }
  if (!API_URL) {
    if (mode === 'daily') startChallenge(); else start();
    return;
  }
  runGeneration++; // invalida sondeos anteriores, incluso si este inicio termina fallando
  const session = cloudSession;
  const token = cloudAccountToken;
  const rankedCounterDisplayed = mode === 'campaign' && cloud.campaignCounterRankedDisplayed === true;
  if (!currentCloudSession(session, token)) return;
  onlineStartPending = true;
  if (recovering) setRankedRetry(true);
  let release = null;
  let startRequested = false;
  try {
    {
      const campaign = await cloud.getCampaignState(token);
      if (!currentCloudSession(session, token)) return;
      cloudCampaign = cloud.acceptCampaign ? cloud.acceptCampaign(cloudCampaign, campaign) : campaign;
      cloud.campaignLocalFallback = false;
    }
    if (mode === 'daily' && !recovering) {
      if (!dailyUnlocked(cloudCampaign?.state)) {
        setOnlineStatus(errorText(new CloudError('daily_locked')));
        return;
      }
      if (!canStartRankedDaily(cloudCampaign.state, cloud.dailyStatus, utcDayKey())
        || cloud.dailyStatusGeneration !== cloudCampaign.generation) {
        setOnlineStatus('No se puede iniciar el reto hasta comprobar su intento de hoy.');
        return;
      }
    }
    // El ticket se consume en el Worker antes de crear o avanzar la simulación.
    if (!currentCloudSession(session, token)) return;
    const statusBeforeStart = campaignRunStatus && { ...campaignRunStatus };
    const prepared = await preparePendingRanked({
      storage: credentialStorage, locks: globalThis.navigator?.locks, accountId: cloudAccount.id, mode,
      newId: () => crypto.randomUUID(), recoveryOnly: recovering, segmented: true,
      tutorialFirst: mode === 'campaign' && typeof firstCampaignDescent === 'function'
        && firstCampaignDescent(cloudCampaign?.state)
        && !(statusBeforeStart?.generation === cloudCampaign?.generation
          && statusBeforeStart?.day === utcDayKey() && statusBeforeStart.attempts > 0),
      current: () => currentCloudSession(session, token),
      start: (id, options) => { startRequested = true; return cloud.startRun(mode, token, id, { ...options, protocol: 2 }); },
    });
    if (!prepared) return;
    release = prepared.release;
    let saved = prepared.record;
    // El ticket ya lleva su generación; esta lectura solo detecta reinicios posteriores.
    if (prepared.fresh && saved.protocol === 2) {
      try {
        const afterStart = await cloud.getCampaignState(token);
        if (!currentCloudSession(session, token)) return;
        cloudCampaign = cloud.acceptCampaign ? cloud.acceptCampaign(cloudCampaign, afterStart) : afterStart;
      } catch {
        if (!currentCloudSession(session, token)) return;
      }
    }
    if (typeof invalidatedByGeneration === 'function' && invalidatedByGeneration(saved, cloudCampaign)) {
      if (!clearPendingRanked(credentialStorage, saved.accountId, saved.runId)) throw new Error('pending_replay_changed');
      setRankedRetry(false);
      setOnlineStatus('El descenso pertenece a una partida reiniciada y se ha descartado.');
      return;
    }
    const run = { ...saved, replay: { maxFrames: MAX_REPLAY_FRAMES } };
    if (!currentCloudSession(session, token)) return;
    const today = utcDayKey();
    if (!recovering && run.day !== today) {
      setRankedRetry(true);
      setOnlineStatus(`El intento ${mode === 'daily' ? 'de reto' : 'de campaña'} del ${run.day} UTC se guardó. Pulsa «Reintentar descenso pendiente» para recuperarlo.`);
      return;
    }
    if (mode === 'campaign' && run.day === today && !recovering) {
      campaignRunStatus = reconcileCampaignTicket(statusBeforeStart, campaignRunStatus, run, prepared.fresh);
      campaignStatusCheckedDay = ''; // Confirma el cupo real, también ante consultas concurrentes.
      if (campaignRunStatus.used) setOnlineStatus(campaignAttemptMessage);
      refreshStart(load());
    }
    if (mode === 'daily' && run.day === today) {
      cloud.dailyStatus = { mode, day: run.day, used: true, attempts: 1, limit: 1 };
      cloud.dailyStatusGeneration = run.generation;
      refreshStart(load());
    }
    const config = run.config;
    if (mode === 'campaign' && (!Object.keys(UPGRADES).every(id => Number.isSafeInteger(config.levels[id]) && config.levels[id] >= 0)
      || !Array.isArray(config.relics) || !Array.isArray(config.gifts))) {
      throw new CloudError('invalid_response');
    }
    const serverSave = mode === 'daily' ? parseSave(null) : parseSave(JSON.stringify({
      levels: config.levels, relics: config.relics, round: config.round,
      seal: config.seal, open: config.open, gifts: config.gifts, lift: config.lift,
    }));
    if (mode === 'campaign' && (serverSave.round !== config.round || serverSave.seal !== config.seal || serverSave.open !== config.open
      || serverSave.lift !== config.lift || serverSave.relics.length !== config.relics.length
      || serverSave.gifts.length !== config.gifts.length
      || Object.keys(UPGRADES).some(id => serverSave.levels[id] !== config.levels[id]))) {
      throw new CloudError('invalid_response');
    }
    game = saved.protocol === 2
      ? (saved.result ? null : restoreSegmentedRankedGame(mode, config, saved.checkpoint, saved.inputs))
      : restoreRankedGame(mode, config, saved.replay);
    if (game && mode === 'daily') game.day = run.day;
    cloudCampaignMode = true;
    watcher = createWatcher(serverSave.relics);
    rankedRun = saved.protocol === 2 ? {
      protocol: 2, record: saved, ended: !game || game.over, runId: run.runId,
      session, accountId: cloudAccount.id, mode, day: run.day, config,
      eligible: true, submitted: false, persisted: true, release,
    } : {
      runId: run.runId,
      session,
      accountId: cloudAccount.id,
      mode,
      day: run.day,
      config,
      replay: saved.replay,
      maxFrames: Math.min(MAX_REPLAY_FRAMES, run.replay.maxFrames),
      eligible: true,
      submitted: false,
      persisted: true,
      release,
    };
    marking = null;
    if (!game || game.over) {
      game = null;
      release = null;
      if (rankedRun.protocol === 2) {
        rankedRun.retryPending = true;
        setRankedRetry(true);
      }
      void finishRankedRun(rankedRun);
      return;
    }
    if (rankedRun.protocol === 2) {
      const active = rankedRun;
      if (active.record.inflight) {
        await syncSegmentedRun(active);
        if (rankedRun !== active || active.conflict && !game) return;
      } else {
        try {
          const readStatus = () => cloud.getRankedSegments(active.runId, token);
          const status = recovering
            ? await readRankedRecovery(readStatus, () => currentCloudSession(session, token))
            : await readStatus();
          if (!currentCloudSession(session, token)) {
            game = null;
            if (rankedRun === active) rankedRun = null;
            return;
          }
          if (!matchesRankedCheckpoint(active.record, status)) {
            if (status.mode === active.mode && status.day === active.day
              && status.offset > active.record.cursor
              && status.offset <= active.record.cursor + active.record.inputs.length
              && active.record.inputs.length >= RANKED_BLOCK_FRAMES) {
              await syncSegmentedRun(active);
            } else active.conflict = true;
          }
        } catch (error) {
          if (error?.code === 'run_invalidated' && error.status === 409) {
            discardInvalidatedRun(active);
            return;
          } else if (error?.code === 'run_not_found' && error.status === 404
            && await discardRunFromOldGeneration(active, token, () => rankedRun === active && currentCloudSession(session, token))) {
            return;
          } else if (error?.status === 401) {
            active.awaitingCredential = true;
            active.rejectedSession = session;
            active.credentialRejection = {};
          } else if (rankedRecoveryReadInterrupted(error)) {
            throw error;
          } else if (error?.code === 'invalid_response'
            || (error?.status >= 400 && error.status < 500 && ![408, 429].includes(error.status))) {
            active.conflict = true;
          }
        }
      }
      if (!currentCloudSession(session, token)) {
        game = null;
        if (rankedRun === active) rankedRun = null;
        return;
      }
    }
    setRankedRetry(false);
    const pastDay = run.day !== today;
    const tutorial = typeof claimRankedFirstDescent === 'function' && claimRankedFirstDescent(rankedRun);
    enter(pastDay
      ? `Descenso del ${run.day} UTC recuperado. El resultado contará para ese día.`
      : 'Descenso en marcha. El resultado se comprobará al terminar.', tutorial);
    release = null;
    if (rankedRun.conflict) {
      setRankedRetry(true);
      rankedLiveNotice('Descenso en pausa: otra sesión ha avanzado. Las entradas siguen guardadas; confirma la cuenta y resuelve el conflicto.');
    } else if (rankedRun.awaitingCredential) {
      setRankedRetry(true);
      rankedLiveNotice('Descenso en pausa. Confirma la misma cuenta para continuar.');
    } else {
      setOnlineStatus(pastDay
        ? `Descenso del ${run.day} UTC recuperado. El resultado contará para ese día.`
        : 'Partida online iniciada. El resultado contará si se verifica el descenso.');
    }
    if (rankedRun.protocol === 2) void syncSegmentedRun(rankedRun);
  } catch (error) {
    if (!currentCloudSession(session, token)) return;
    game = null;
    rankedRun = null;
    if (error.code === 'run_invalidated' && error.status === 409) {
      setRankedRetry(false);
      setOnlineStatus(errorText(error));
      void restoreCampaignState(token);
      return;
    }
    if (mode === 'daily' && error.code === 'daily_locked' && error.status === 409) {
      setRankedRetry(false);
      setOnlineStatus(errorText(error));
      void restoreCampaignState(token);
      return;
    }
    if (mode === 'daily' && error.code === 'daily_attempt_used' && error.status === 409) {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(error.details?.day) ? error.details.day : utcDayKey();
      setRankedRetry(false);
      if (Number.isSafeInteger(error.details?.generation) && error.details.generation >= 0
        && error.details.generation === cloudCampaign?.generation) {
        cloud.dailyStatus = { mode, day, used: true, attempts: 1, limit: 1 };
        cloud.dailyStatusGeneration = error.details.generation;
        setOnlineStatus('Ya usaste el intento de reto de hoy (UTC).');
      } else {
        setOnlineStatus('El estado del reto ha cambiado. Consultando la partida actual.');
        void restoreCampaignState(token);
      }
      refreshStart(load());
      return;
    }
    if (mode === 'campaign' && error.code === 'daily_attempt_used' && error.status === 409) {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(error.details?.day) ? error.details.day : utcDayKey();
      if (error.details?.generation === cloudCampaign?.generation && Number.isSafeInteger(error.details?.generation)) {
        campaignRunStatus = { mode, day, used: true, generation: error.details.generation };
        campaignStatusCheckedDay = day;
        setOnlineStatus(campaignAttemptMessage);
      } else {
        campaignRunStatus = null;
        campaignStatusCheckedDay = '';
        void restoreCampaignState(token);
      }
      refreshStart(load());
      return;
    }
    const policy = campaignStartPolicy({
      apiConfigured: Boolean(API_URL), linkedAccount: Boolean(cloudAccount), error,
    });
    if (mode === 'campaign' && policy === 'local' && !startRequested && !recovering) {
      if (rankedCounterDisplayed) {
        onlineStartPending = false;
        deferLocalFallback();
        return;
      }
      cloudCampaignMode = false;
      cloud.campaignLocalFallback = true;
      setOnlineStatus('No se pudo conectar; el descenso se jugará y guardará localmente.');
      onlineStartPending = false;
      start();
    } else if (startRequested || recovering) {
      setRankedRetry(true);
      setOnlineStatus(`El intento pendiente se conserva en este navegador. Pulsa «Reintentar descenso pendiente»: ${errorText(error)}`);
    } else showOnlineError(error);
  } finally {
    release?.();
    if (session === cloudSession) onlineStartPending = false;
  }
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
function priceLine({ mineral, amount, wild, missing }, discoveries) {
  const known = discoveries.minerals.includes(mineral);
  const name = known ? STOCK[mineral].name : 'Mineral sin descubrir';
  const state = span('state', '');
  if (missing > 0) state.append(span('sr', ', falta '), visual('', 'faltan '), String(missing));
  else if (wild) state.append(span('sr', `, ${wild} con `), oreImage(WILD, STOCK[WILD].name), visual('', ` ${wild}`));
  else state.append(visual('', 'listo'));
  const line = span(missing > 0 ? 'missing' : 'enough', '');
  line.append(known ? oreImage(mineral, name) : span('', '?'), visual('name', name), span('amount', amount), state);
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
  button.onclick = async () => {
    if (cloudCampaignMode) {
      if (await campaignAction('buy', { id })) sfx('buy');
      return;
    }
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
  const localSave = load();
  const resetPending = (typeof localProgressFence === 'function' && localProgressFence()?.endsWith(':pending'))
    || (typeof progressLeaseReady === 'function' && !progressLeaseReady());
  if (Number.isSafeInteger(cloudCampaign?.generation) && campaignRunStatus
    && (!Number.isSafeInteger(campaignRunStatus.generation) || campaignRunStatus.generation < cloudCampaign.generation)) {
    campaignRunStatus = null;
    campaignStatusCheckedDay = '';
  }
  const campaignUsedToday = Boolean(API_URL && cloudAccount && campaignRunUsed(campaignRunStatus, utcDayKey(now), cloudCampaign?.generation));
  const ready = !resetPending && (API_URL
    ? !onlineStartPending && !rankedRun && !cloudCampaignPending && !campaignUsedToday
    : !cloudCampaignPending && (!DAILY_LIMIT || canPlay(localSave, today)));
  $('#start').disabled = !ready;
  $('#start').textContent = resetPending ? 'Reinicio pendiente de confirmación'
    : cloudCampaignPending
    ? 'Cargando progresión clasificada'
    : campaignUsedToday
      ? 'Descensos de campaña agotados hoy (UTC)'
    : cloudCampaignMode
      ? ready ? 'Campaña clasificada' : 'Partida online ocupada'
    : ready && API_URL && DAILY_LIMIT && !canPlay(localSave, today)
      ? 'Reintentar online (límite local alcanzado)'
    : ready ? 'Descender' : `Próximo descenso en ${waitUntil(nextRunAt(localSave), now)}`;
  cloud.campaignCounterRankedDisplayed = false;
  if (!resetPending && !cloudCampaignPending && !onlineStartPending && !rankedRun && !cloud.rankedRetryVisible && !game) {
    const confirmed = cloud.campaignStatusConfirmed;
    const ranked = Boolean(API_URL && cloudAccount && cloudCampaignMode && cloudCampaign);
    let remaining = null;
    if (ranked && confirmed && confirmed.snapshot === campaignRunStatus
      && confirmed.session === cloudSession && confirmed.token === cloudAccountToken
      && confirmed.runGeneration === runGeneration && currentCloudSession(confirmed.session, confirmed.token)) {
      remaining = rankedCampaignRemaining(confirmed.status, utcDayKey(now), cloudCampaign.generation);
    } else if (!ranked && DAILY_LIMIT && !API_URL) {
      remaining = localCampaignRemaining(localSave, today);
    }
    if (remaining !== null) {
      $('#start').textContent += ` (${ranked ? '' : 'local: '}${campaignRemainingText(remaining, ranked && confirmed?.stale === true)})`;
      cloud.campaignCounterRankedDisplayed = ranked;
    }
  }

  const onlineDaily = Boolean(API_URL && cloudAccount && cloudCampaignMode && cloudCampaign);
  const dailyToday = onlineDaily ? utcDayKey(now) : today;
  const rankedSave = onlineDaily ? parseSave(JSON.stringify(cloudCampaign.state)) : null;
  const dailySave = onlineDaily
    ? { daily: loadRankedDailyMarks(credentialStorage, cloudAccount.id, cloudCampaign.generation) }
    : localSave;
  const { day, best } = dailySave.daily;
  const { label, depth } = shownMark(dailySave, dailyToday, { limited: DAILY_LIMIT, late: lateDay });
  const unlocked = onlineDaily ? dailyUnlocked(rankedSave) : canStartDaily(localSave, today, { limited: false });
  const statusReady = onlineDaily && cloud.dailyStatusGeneration === cloudCampaign.generation
    && cloud.dailyStatus?.mode === 'daily' && cloud.dailyStatus.day === dailyToday;
  const open = onlineDaily ? unlocked && statusReady && !cloud.dailyStatus.used
    : unlocked && (!DAILY_LIMIT || canPlayDaily(localSave, today));
  $('#challenge').disabled = !canStartDaily(localSave, today, {
    limited: DAILY_LIMIT, gameActive: Boolean(game), onlineStartPending, rankedRun: Boolean(rankedRun),
    rankedRunPending: rankedReplayPending(rankedRun),
  }) || resetPending;
  if (onlineDaily) {
    $('#challenge').disabled = resetPending || !canStartRankedDaily(rankedSave, statusReady ? cloud.dailyStatus : null, dailyToday,
      Boolean(game || onlineStartPending || rankedRun || cloudCampaignPending));
  }
  $('#challenge span').textContent = !unlocked ? 'Reto bloqueado: sella la puerta'
    : onlineDaily && !statusReady ? 'Consultando intento del reto (UTC)'
      : open ? (onlineDaily ? 'Reto clasificado' : 'Reto diario')
        : onlineDaily ? 'Reto agotado hoy (UTC)' : `Próximo reto en ${waitUntil(nextRunAt({ lastDay: day }), now)}`;
  const icon = challengeIcons[open ? 0 : 1];
  if ($('#challenge img').src !== icon) $('#challenge img').src = icon;
  $('#daily-marks span').firstChild.data = onlineDaily ? `${label} clasificado` : label;
  const help = $('#daily > p:last-child');
  if (help) help.textContent = onlineDaily
    ? 'El resultado se verifica en el servidor y puede aparecer en la clasificación. Las marcas mostradas son de este navegador.'
    : 'Todos juegan el mismo pozo con el mismo equipo. Solo cuenta la profundidad. El reto local no aparece en la clasificación.';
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
  $('#goal .price').replaceChildren(...parts.map(part => priceLine(part, save.discoveries)));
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

function activeMenuSave() {
  return cloudCampaignMode && cloudCampaign ? parseSave(JSON.stringify(cloudCampaign.state)) : load();
}

async function campaignAction(action, params = {}) {
  if (!cloudAccount || !API_URL) {
    setOnlineStatus('Conecta una cuenta para modificar la campaña online.');
    return false;
  }
  if (rankedRun || onlineStartPending) {
    setOnlineStatus('Espera a que termine la verificación antes de cambiar la campaña online.');
    return false;
  }
  const session = cloudSession, token = cloudAccountToken;
  if (!currentCloudSession(session, token)) return false;
  try {
    if (!cloudCampaign) {
      const campaign = await cloud.getCampaignState(token);
      if (!currentCloudSession(session, token)) return false;
      cloudCampaign = cloud.acceptCampaign ? cloud.acceptCampaign(cloudCampaign, campaign) : campaign;
    }
    if (!cloudCampaign) return false;
    if (!currentCloudSession(session, token)) return false;
    const actionGeneration = cloudCampaign.generation;
    const result = await cloud.campaignAction(action, { ...params, revision: cloudCampaign.revision }, token);
    if (!currentCloudSession(session, token)) return false;
    const candidate = Number.isSafeInteger(actionGeneration) ? { ...result, generation: actionGeneration } : result;
    cloudCampaign = cloud.acceptCampaign ? cloud.acceptCampaign(cloudCampaign, candidate) : candidate;
    cloudCampaignMode = true;
    showMenu();
    setOnlineStatus('Progreso de la campaña online actualizado.');
    return true;
  } catch (error) {
    if (!currentCloudSession(session, token)) return false;
    if (error.code === 'state_revision_conflict') {
      try {
        const campaign = await cloud.getCampaignState(token);
        if (!currentCloudSession(session, token)) return false;
        cloudCampaign = cloud.acceptCampaign ? cloud.acceptCampaign(cloudCampaign, campaign) : campaign;
        cloudCampaignMode = true;
        showMenu();
        setOnlineStatus('La progresión cambió en otra sesión; se actualizó el estado sin repetir la acción.');
      } catch (refreshError) {
        if (!currentCloudSession(session, token)) return false;
        setOnlineStatus(`Conflicto de progresión; tampoco se pudo actualizar: ${errorText(refreshError)}`);
      }
    } else showOnlineError(error);
    return false;
  }
}

$('#forge').onclick = async () => {
  if (cloudCampaignMode) {
    if (await campaignAction('forge')) goalDone('forge', `Sello forjado en la campaña clasificada. Llévalo a la puerta, a ${DOOR}\u00a0m.`);
    return;
  }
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
  asked = activeMenuSave();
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
$('#again').onclose = async () => {
  if ($('#again').returnValue !== 'yes') return;
  const gift = chosenGift();
  const heir = chosenHeir();
  if (cloudCampaignMode) {
    if (await campaignAction('newRound', { round: asked.round, gift, heir })) {
      goalDone('round', `Empieza otra vuelta clasificada.${gift ? ` Don: ${GIFTS[gift].name}.` : ''}`, gift);
    }
    return;
  }
  if (update(save => newRound(save, asked.round, gift, heir))) {
    goalDone('round', `Empieza otra vuelta.${gift ? ` Don: ${GIFTS[gift].name}.` : ''}`, gift);
  } else showMenu();
};

$('#lift').onclick = () => {
  const on = $('#lift').getAttribute('aria-pressed') !== 'true';
  if (cloudCampaignMode) {
    void campaignAction('lift', { enabled: on }).then(changed => { if (changed) sfx('button'); });
    return;
  }
  update(save => { save.lift = on; });
  sfx('button');
  showMenu();
};

function showMenu() {
  const save = activeMenuSave();
  drawTitle($('#title'), helmetMarks(save));
  const bonus = statBonus(save.relics);
  menu.hidden = false;
  const found = listMinerals(save.last.minerals);
  const relics = save.last.relics.map(i => ` Reliquia: ${RELICS[i].name}.`).join('');
  $('#summary').textContent = save.lastDay
    ? `Último descenso: ${save.last.depth} m, ${found || 'sin minerales'}.${relics} Récord: ${save.best} m.`
    : 'Tres descensos al día (UTC). Aprovéchalos.';
  stockCounts.forEach((amount, i) => {
    amount.textContent = save.minerals[i];
    amount.parentElement.classList.toggle('none', !save.minerals[i]);
    amount.parentElement.hidden = i === WILD ? !save.discoveries.wild : !save.discoveries.minerals.includes(i);
  });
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
      : priceParts(save, price).map(part => priceLine(part, save.discoveries))));
    button.disabled = capped || !affordable(save, price);
  }
  showJournal(save.relics);
  showGoal(save);
  showGifts(save);
  refreshStart(save);
}

function invalidateCloudSession() {
  cloudSession++;
  cloudCampaignPending = false;
  onlineStartPending = false;
  campaignStatusCheckedDay = '';
  if (typeof cloud !== 'undefined') {
    cloud.campaignStatusConfirmed = null;
    cloud.campaignLocalFallback = false;
    cloud.dailyStatus = null;
    cloud.dailyStatusGeneration = null;
    cloud.dailyStatusPending = false;
    cloud.dailyStatusRequest = (cloud.dailyStatusRequest ?? 0) + 1;
    cloud.dailyStatusRetryAt = 0;
  }
}

function showAccount(account = null, secret = account ? revealedKey : '') {
  if (account?.id !== cloudAccount?.id) {
    campaignRunStatus = null;
    cloudCampaign = null;
    cloudCampaignMode = false;
    invalidateCloudSession();
  }
  cloudAccount = account;
  const connected = Boolean(account);
  const create = $('#account-create');
  const keyField = $('#account-key');
  const link = $('#account-link');
  const alias = $('#account-alias');
  const aliasSave = $('#account-alias-save');
  const sync = $('#account-sync');
  const disconnect = $('#account-disconnect');
  const copy = $('#account-copy');
  const download = $('#account-download');
  const rotate = $('#account-rotate');
  if (create) create.hidden = connected;
  if (keyField) {
    keyField.readOnly = connected;
    keyField.value = secret;
    keyField.type = secret ? 'text' : 'password';
    keyField.placeholder = connected ? 'Llave guardada en este navegador' : 'Pega aquí tu llave privada';
  }
  if (link) {
    link.hidden = connected;
    link.textContent = 'Enlazar cuenta';
    link.href = '#';
  }
  if (alias) {
    alias.hidden = false;
    if (connected) alias.value = account.alias;
  }
  if (aliasSave) aliasSave.hidden = !connected;
  if (sync) sync.hidden = !connected;
  if (disconnect) disconnect.hidden = !connected;
  if (copy) copy.hidden = !connected;
  if (download) download.hidden = !connected;
  if (rotate) rotate.hidden = !connected;
  const countryVisibility = $('#country-visibility');
  const countryToggle = $('#country-visibility-toggle');
  if (countryVisibility) countryVisibility.hidden = !connected || typeof account?.showCountry !== 'boolean';
  if (countryToggle) {
    countryToggle.disabled = !connected || typeof account?.showCountry !== 'boolean';
    countryToggle.setAttribute('aria-pressed', String(account?.showCountry === true));
  }
  if (disconnect) disconnect.disabled = cloudCampaignPending;
  const help = $('#account-key-help');
  if (help) {
    help.textContent = connected
      ? 'Copia o descarga tu llave y guárdala en un lugar privado. Cambiarla invalida la anterior. Desconectar no elimina la cuenta ni invalida la llave.'
      : 'Para enlazar una cuenta, pega su llave. Al crear una, podrás copiar o descargar la nueva llave.';
  }
  const status = $('#online-status');
  if (status) status.dataset.connected = String(connected);
}

function localSaveSnapshot() {
  const local = snapshot();
  if (!local.persistent && !local.exists) throw new CloudError('local_storage_unavailable');
  return local;
}

function clearCloudConflict() {
  cloudConflict = null;
  const panel = $('#cloud-conflict');
  if (panel) panel.hidden = true;
}

async function syncLegacySave(duringResolution = false) {
  const session = cloudSession, token = cloudAccountToken;
  if (!currentCloudSession(session, token)) return false;
  if (cloudResolving && !duringResolution) {
    setOnlineStatus('Espera a que termine la resolución actual antes de volver a sincronizar.');
    return false;
  }
  try {
    const remote = await cloud.getSave(token);
    if (!currentCloudSession(session, token)) return false;
    if (cloudResolving && !duringResolution) {
      setOnlineStatus('La sincronización quedó en pausa porque hay una resolución en curso.');
      return false;
    }
    const local = localSaveSnapshot();
    const localJson = JSON.stringify(local.save);
    const remoteSave = remote.value === null ? parseSave(null) : parseSave(JSON.stringify(remote.value));
    const remoteJson = JSON.stringify(remoteSave);
    clearCloudConflict();
    if (localJson === remoteJson) {
      setOnlineStatus('La partida local coincide con la copia de la nube. Estas copias no cuentan para la clasificación.');
      return true;
    }
    cloudConflict = {
      session,
      token,
      localJson,
      localExists: local.exists,
      remoteJson,
      revision: remote.revision,
      localDate: new Date().toISOString(),
    };
    const localDate = $('#cloud-local-date');
    const remoteDate = $('#cloud-remote-date');
    if (localDate) {
      localDate.dateTime = cloudConflict.localDate;
      localDate.textContent = `${new Date(cloudConflict.localDate).toLocaleString()} (comparación local)`;
    }
    if (remoteDate) {
      remoteDate.removeAttribute('datetime');
      remoteDate.textContent = 'Sin fecha remota';
    }
    if ($('#cloud-conflict')) $('#cloud-conflict').hidden = false;
    setOnlineStatus('Las copias son distintas. Elige cuál conservar.');
    return true;
  } catch (error) {
    if (currentCloudSession(session, token)) showOnlineError(error);
    return false;
  }
}

async function chooseLocalSave() {
  if (!cloudConflict || cloudResolving) return;
  const selected = cloudConflict;
  if (!currentCloudSession(selected.session, selected.token)) return;
  cloudResolving = true;
  try {
    const current = localSaveSnapshot();
    if (JSON.stringify(current.save) !== selected.localJson || current.exists !== selected.localExists) {
      setOnlineStatus('La partida local cambió desde la comparación. Vuelve a sincronizar para revisar el conflicto.');
      return;
    }
    const localValue = selected.localExists ? JSON.parse(selected.localJson) : null;
    if (!currentCloudSession(selected.session, selected.token)) return;
    await cloud.putSave(localValue, selected.revision, selected.token);
    if (!currentCloudSession(selected.session, selected.token)) return;
    if (cloudConflict !== selected) {
      setOnlineStatus('La comparación cambió durante la operación. Vuelve a sincronizar para revisar el estado remoto.');
      return;
    }
    clearCloudConflict();
    setOnlineStatus('Copia local guardada en la nube. No cuenta para la clasificación.');
  } catch (error) {
    if (currentCloudSession(selected.session, selected.token)) showOnlineError(error);
  } finally {
    cloudResolving = false;
  }
}

async function chooseRemoteSave() {
  if (!cloudConflict || cloudResolving) return;
  const selected = cloudConflict;
  if (!currentCloudSession(selected.session, selected.token)) return;
  cloudResolving = true;
  try {
    const current = localSaveSnapshot();
    if (JSON.stringify(current.save) !== selected.localJson || current.exists !== selected.localExists) {
      setOnlineStatus('La partida local cambió desde la comparación. Vuelve a sincronizar para revisar el conflicto.');
      return;
    }
    if (!current.persistent) {
      setOnlineStatus('El guardado local solo está en memoria y no se puede restaurar con seguridad hasta que el almacenamiento vuelva a estar disponible.');
      return;
    }
    if (!currentCloudSession(selected.session, selected.token)) return;
    const latest = await cloud.getSave(selected.token);
    if (!currentCloudSession(selected.session, selected.token)) return;
    const latestSave = latest.value === null ? parseSave(null) : parseSave(JSON.stringify(latest.value));
    if (cloudConflict !== selected) {
      setOnlineStatus('La comparación cambió mientras se comprobaba el servidor. Vuelve a elegir la resolución.');
      return;
    }
    if (latest.revision !== selected.revision || JSON.stringify(latestSave) !== selected.remoteJson) {
      if (await syncLegacySave(true)) {
        if (!currentCloudSession(selected.session, selected.token)) return;
        setOnlineStatus('La copia de la nube cambió. Se ha vuelto a comparar; elige de nuevo si siguen siendo distintas.');
      }
      return;
    }
    const beforeApply = localSaveSnapshot();
    if (JSON.stringify(beforeApply.save) !== selected.localJson || beforeApply.exists !== selected.localExists) {
      setOnlineStatus('La partida local cambió desde la comparación. Vuelve a sincronizar para revisar el conflicto.');
      return;
    }
    if (!beforeApply.persistent) {
      setOnlineStatus('El almacenamiento local dejó de estar disponible; no se aplicó la copia remota.');
      return;
    }
    if (!currentCloudSession(selected.session, selected.token) || cloudConflict !== selected) return;
    if (selected.localExists) {
      downloadText(`pozo-copia-local-${dayKey(new Date())}.json`, selected.localJson);
    }
    const remoteSave = latestSave;
    let applied = false;
    update(save => {
      if (JSON.stringify(save) !== selected.localJson || cloudConflict !== selected
        || !currentCloudSession(selected.session, selected.token)) return false;
      Object.assign(save, remoteSave);
      applied = true;
      return true;
    });
    if (!applied) {
      setOnlineStatus('La partida local cambió en otra pestaña. Vuelve a sincronizar para revisar el conflicto.');
      return;
    }
    if (!storageOk) throw new CloudError('local_storage_unavailable');
    clearCloudConflict();
    setOnlineStatus('Copia de la nube aplicada en este navegador. No cuenta para la clasificación.');
  } catch (error) {
    if (currentCloudSession(selected.session, selected.token)) showOnlineError(error);
  } finally {
    cloudResolving = false;
  }
}

function visibleKey() {
  if (revealedKey) return revealedKey;
  return cloud.credentials.get();
}

async function refreshLeaderboard() {
  const status = $('#leaderboard-status');
  const list = $('#leaderboard-list');
  if (!API_URL) {
    if (status) status.textContent = 'La clasificación online no está disponible.';
    return;
  }
  const mode = $('#leaderboard-mode button[aria-pressed="true"]')?.dataset.mode || 'daily';
  if (!['daily', 'campaign'].includes(mode)) {
    if (status) status.textContent = 'No se reconoce esta tabla de resultados.';
    return;
  }
  try {
    const day = utcDayKey();
    const data = await cloud.getLeaderboard(mode, day);
    if ($('#leaderboard-day')) $('#leaderboard-day').textContent = `Día (hora del servidor): ${data.day}`;
    if (list) {
      list.replaceChildren(...data.entries.map(entry => {
        const row = document.createElement('tr');
        const name = document.createElement('td');
        const depth = document.createElement('td');
        name.textContent = entry.alias;
        if (entry.country) {
          const flag = document.createElement('span');
          flag.textContent = [...entry.country].map(char => String.fromCodePoint(127397 + char.charCodeAt(0))).join('');
          flag.setAttribute('role', 'img');
          flag.setAttribute('aria-label', `País aproximado: ${entry.country}`);
          name.append(' ', flag);
        }
        depth.textContent = `${entry.depth} m`;
        row.append(name, depth);
        return row;
      }));
      if (!data.entries.length) {
        const row = document.createElement('tr');
        row.className = 'empty';
        const cell = document.createElement('td');
        cell.colSpan = 2;
        cell.textContent = 'Todavía no hay resultados verificados.';
        row.append(cell);
        list.append(row);
      }
    }
    if (status) status.textContent = `${data.entries.length} ${data.entries.length === 1 ? 'resultado verificado' : 'resultados verificados'} en ${mode === 'daily' ? 'reto diario' : 'campaña'}.`;
  } catch (error) {
    if (status) status.textContent = errorText(error);
  }
}

async function refreshDailyRunStatus(force = false) {
  if (!API_URL || !cloudAccount || !cloudCampaignMode || !cloudCampaign
    || cloudCampaignPending || !Number.isSafeInteger(cloudCampaign.generation)) return;
  const session = cloudSession, token = cloudAccountToken, accountId = cloudAccount.id;
  const generation = cloudCampaign.generation, today = utcDayKey();
  if (!currentCloudSession(session, token) || cloud.dailyStatusPending) return;
  if (!force && cloud.dailyStatus?.day === today && cloud.dailyStatusGeneration === generation) return;
  if (!force && Date.now() < (cloud.dailyStatusRetryAt ?? 0)) return;
  const request = (cloud.dailyStatusRequest ?? 0) + 1;
  cloud.dailyStatusRequest = request;
  cloud.dailyStatusPending = true;
  try {
    const status = await cloud.getRunStatus('daily', token);
    if (!currentCloudSession(session, token) || cloudAccount?.id !== accountId
      || cloud.dailyStatusRequest !== request || cloudCampaign?.generation !== generation || today !== utcDayKey()) return;
    if (status.day !== today || (Number.isSafeInteger(status.generation) && status.generation !== generation)) {
      throw new CloudError('invalid_response');
    }
    const previous = cloud.dailyStatusGeneration === generation ? cloud.dailyStatus : null;
    cloud.dailyStatus = mergeDailyRunStatus(previous, status);
    cloud.dailyStatusGeneration = generation;
    cloud.dailyStatusRetryAt = 0;
  } catch {
    if (currentCloudSession(session, token) && cloud.dailyStatusRequest === request) {
      cloud.dailyStatusRetryAt = Date.now() + 10_000;
    }
  } finally {
    if (cloud.dailyStatusRequest === request) {
      cloud.dailyStatusPending = false;
      if (!game) refreshStart(load());
    }
  }
}

async function restoreCampaignState(token) {
  const session = cloudSession;
  const credential = token ?? cloudAccountToken;
  const statusVersion = typeof runGeneration === 'number' ? runGeneration : null;
  if (!currentCloudSession(session, credential)) return;
  const request = ++campaignRestore;
  const day = utcDayKey();
  cloudCampaignPending = true;
  if (!game) showMenu();
  try {
    campaignStatusCheckedDay = day;
    const [campaignResult, statusResult] = await Promise.allSettled([
      cloud.getCampaignState(credential),
      cloud.getRunStatus('campaign', credential),
    ]);
    if (!currentCloudSession(session, credential) || request !== campaignRestore) return;
    if (campaignResult.status === 'fulfilled') {
      const previousGeneration = cloudCampaign?.generation;
      cloudCampaign = cloud.acceptCampaign ? cloud.acceptCampaign(cloudCampaign, campaignResult.value) : campaignResult.value;
      if (cloudCampaign?.generation !== previousGeneration) {
        cloud.dailyStatus = null;
        cloud.dailyStatusGeneration = null;
        cloud.dailyStatusRequest = (cloud.dailyStatusRequest ?? 0) + 1;
        cloud.dailyStatusPending = false;
        if (campaignRunStatus?.generation !== cloudCampaign?.generation) campaignRunStatus = null;
      }
      cloudCampaignMode = true;
      cloud.campaignLocalFallback = false;
      setOnlineStatus('Campaña online cargada. La partida local sigue separada.');
    } else {
      if (!cloudCampaign) cloudCampaignMode = false;
      showOnlineError(campaignResult.reason);
    }
    if (statusResult.status === 'fulfilled' && day === utcDayKey() && campaignStatusCheckedDay === day
      && statusResult.value.day === day
      && (cloudCampaign?.generation === undefined || statusResult.value.generation === cloudCampaign.generation)) {
      const previous = campaignRunStatus;
      campaignRunStatus = { ...mergeCampaignRunStatus(campaignRunStatus, statusResult.value) };
      campaignStatusCheckedDay = statusResult.value.day;
      cloud.confirmCampaignStatus?.(statusResult.value, session, credential, statusVersion);
      if (campaignRunUsed(campaignRunStatus)) setOnlineStatus(campaignAttemptMessage);
      else if (previous?.used && previous.day !== campaignRunStatus.day) {
        setOnlineStatus('Ha cambiado el día: ya puedes iniciar otro descenso de campaña.');
      }
    } else if (statusResult.status === 'rejected' && day === utcDayKey() && campaignStatusCheckedDay === day) {
      if (campaignResult.status === 'fulfilled') showOnlineError(statusResult.reason);
    } else if (day === utcDayKey() && campaignStatusCheckedDay === day) {
      campaignStatusCheckedDay = '';
    }
  } finally {
    if (currentCloudSession(session, credential) && request === campaignRestore) {
      cloudCampaignPending = false;
      showAccount(cloudAccount);
      if (!game) showMenu();
      if (typeof refreshDailyRunStatus === 'function') void refreshDailyRunStatus();
    }
  }
}

async function refreshCampaignStatusAtUtcChange(manual = false) {
  const today = utcDayKey();
  if (!API_URL || !cloudAccount) return;
  const session = cloudSession;
  const token = cloudAccountToken;
  const statusVersion = typeof runGeneration === 'number' ? runGeneration : null;
  if (!currentCloudSession(session, token)) return;
  let poll = null;
  if (manual) {
    if (!campaignStatusRetry || campaignStatusRetry.day !== today || campaignStatusRetry.session !== session
      || campaignStatusRetry.token !== token || campaignStatusCheckedDay !== today) return;
    if (campaignStatusRetry.status !== campaignRunStatus && campaignRunStatus?.day === today) {
      campaignStatusRetry = null;
      return;
    }
  } else {
    poll = cloud.campaignStatusPoll;
    if (!poll || poll.session !== session || poll.token !== token) {
      poll = cloud.campaignStatusPoll = { session, token, next: 0, pending: false };
    }
    if (poll.pending || (poll.day === today && poll.version === statusVersion && Date.now() < poll.next)) return;
    poll.pending = true;
    poll.day = today;
    poll.version = statusVersion;
    poll.next = Date.now() + 120_000;
  }
  if (!manual && today === campaignStatusCheckedDay) {
    // También se detectan intentos y reinicios realizados en otro dispositivo.
    if (typeof cloudCampaign === 'undefined' || !Number.isSafeInteger(cloudCampaign?.generation)
      || cloudCampaignPending) { poll.pending = false; return; }
    const generation = cloudCampaign.generation;
    const confirmation = cloud.campaignStatusConfirmed;
    const markStale = () => {
      if (confirmation && cloud.campaignStatusConfirmed === confirmation && confirmation.snapshot === campaignRunStatus
        && currentCloudSession(session, token) && today === utcDayKey()
        && statusVersion === (typeof runGeneration === 'number' ? runGeneration : null)
        && cloudCampaign?.generation === generation) {
        confirmation.stale = true;
        if (typeof game !== 'undefined' && !game) refreshStart(load());
      }
    };
    try {
      const status = await cloud.getRunStatus('campaign', token);
      if ((typeof document !== 'undefined' && document.hidden)
        || (typeof menu !== 'undefined' && menu.hidden)
        || (typeof campaignCounterIsVisible === 'function' && !campaignCounterIsVisible())) { poll.next = 0; return; }
      if (currentCloudSession(session, token) && today === utcDayKey()
        && statusVersion === (typeof runGeneration === 'number' ? runGeneration : null)
        && cloudCampaign?.generation === generation && status.day === today
        && Number.isSafeInteger(status.generation) && status.generation > generation
        && !cloudCampaignPending) {
        markStale();
        await restoreCampaignState(token);
      }
      else if (currentCloudSession(session, token) && today === utcDayKey()
        && statusVersion === (typeof runGeneration === 'number' ? runGeneration : null)
        && cloudCampaign?.generation === generation && status.generation === generation
        && status.day === today && !cloudCampaignPending) {
        const previous = campaignRunStatus;
        campaignRunStatus = mergeCampaignRunStatus(previous, status);
        cloud.confirmCampaignStatus?.(status, session, token, statusVersion);
        if (!previous?.used && campaignRunUsed(campaignRunStatus, today, generation)) setOnlineStatus(campaignAttemptMessage);
        if (typeof game !== 'undefined' && !game) refreshStart(load());
      } else markStale();
    } catch { markStale(); /* Se conserva la última cifra, señalada como desactualizada. */ }
    finally { poll.pending = false; }
    return;
  }
  const failedStatusRevision = campaignStatusRetry?.statusRevision;
  campaignStatusRetry = null;
  campaignStatusCheckedDay = today;
  let firstFailed = false;
  const previous = campaignRunStatus;
  const hasNewStatus = () => campaignRunStatus !== previous && campaignRunStatus?.day === today;
  try {
    let status;
    try {
      status = await cloud.getRunStatus('campaign', token);
    } catch (error) {
      if (manual) throw error;
      firstFailed = true;
      // Se comparte un único reintento con las respuestas de otro día.
    }
    if (!currentCloudSession(session, token) || today !== utcDayKey() || campaignStatusCheckedDay !== today) return;
    if (!manual && ((typeof document !== 'undefined' && document.hidden)
      || (typeof menu !== 'undefined' && menu.hidden)
      || (typeof campaignCounterIsVisible === 'function' && !campaignCounterIsVisible()))) { poll.next = 0; return; }
    if (!manual && status?.day !== today) {
      if (hasNewStatus()) return;
      await new Promise(resolve => setTimeout(resolve, 5000));
      if (!currentCloudSession(session, token) || today !== utcDayKey() || campaignStatusCheckedDay !== today || hasNewStatus()) return;
      if ((typeof document !== 'undefined' && document.hidden)
        || (typeof menu !== 'undefined' && menu.hidden)
        || (typeof campaignCounterIsVisible === 'function' && !campaignCounterIsVisible())
        || statusVersion !== (typeof runGeneration === 'number' ? runGeneration : null)) {
        if (poll) poll.next = 0;
        return;
      }
      status = await cloud.getRunStatus('campaign', token);
    }
    if (!currentCloudSession(session, token) || today !== utcDayKey() || campaignStatusCheckedDay !== today
      || statusVersion !== (typeof runGeneration === 'number' ? runGeneration : null)) return;
    if (status.day !== today) return;
    if (typeof cloudCampaign !== 'undefined' && Number.isSafeInteger(cloudCampaign?.generation)
      && status.generation !== cloudCampaign.generation) {
      campaignStatusCheckedDay = '';
      if (Number.isSafeInteger(status.generation) && status.generation > cloudCampaign.generation
        && !cloudCampaignPending) void restoreCampaignState(token);
      return;
    }
    campaignRunStatus = mergeCampaignRunStatus(campaignRunStatus, status);
    campaignStatusCheckedDay = campaignRunStatus.day;
    cloud.confirmCampaignStatus?.(status, session, token, statusVersion);
    if (campaignRunUsed(campaignRunStatus)) setOnlineStatus(campaignAttemptMessage);
    else if (previous?.used && previous.day !== campaignRunStatus.day
      && (!manual || setOnlineStatus.revision === failedStatusRevision)) {
      setOnlineStatus('Ha cambiado el día: ya puedes iniciar otro descenso de campaña.');
    } else if (manual && setOnlineStatus.revision === failedStatusRevision) {
      setOnlineStatus('Estado de campaña actualizado.');
    }
    refreshStart(load());
  } catch (error) {
    if (currentCloudSession(session, token) && today === utcDayKey() && campaignStatusCheckedDay === today && !hasNewStatus()) {
      showOnlineError(error);
      if (manual || firstFailed) campaignStatusRetry = {
        day: today, session, token, status: campaignRunStatus, statusRevision: setOnlineStatus.revision,
      };
    }
  } finally {
    if (poll) poll.pending = false;
  }
}

function resumeRankedForAccount(account, accountConfirmed = false, confirmedRejection = null) {
  if (!rankedRun && account && currentCloudSession(cloudSession, cloudAccountToken)) {
    try {
      const saved = loadPendingRanked(credentialStorage, account.id);
      if (saved) {
        setRankedRetry(true);
        if (!game && !onlineStartPending) void startOnline(true, saved.mode);
      }
    } catch {
      setOnlineStatus('No se puede leer el descenso pendiente. No se ha borrado; revisa el almacenamiento del navegador.');
    }
    return;
  }
  if (rankedRun?.accountId !== account?.id) return;
  if (!currentCloudSession(cloudSession, cloudAccountToken)) {
    if (rankedRun.retryNotice) setOnlineStatus(rankedRun.retryNotice);
    return;
  }
  rankedRun.session = cloudSession;
  if (rankedRun.rejectedSession === cloudSession
    && (!accountConfirmed || confirmedRejection !== rankedRun.credentialRejection)) {
    if (rankedRun.retryNotice) setOnlineStatus(rankedRun.retryNotice);
    return;
  }
  if (accountConfirmed && rankedRun.retryPending && rankedRun.rejectedSession === undefined && rankedRun.retryNotice) {
    setRankedRetry(true);
    setOnlineStatus(rankedRun.retryNotice);
    return;
  }
  delete rankedRun.rejectedSession;
  delete rankedRun.credentialRejection;
  rankedRun.awaitingCredential = false;
  if (!rankedRun.confirmationStoragePending) {
    if (!(rankedRun.protocol === 2 && (rankedRun.ended || onlineStartPending))) {
      if ((rankedRun.persisted || rankedRun.retryPending) && !rankedRun.conflict) setRankedRetry(false);
      rankedRun.retryPending = false;
    }
  }
  delete rankedRun.retryNotice;
  if (rankedRun.protocol === 2 && game && !game.over) {
    rankedLiveNotice(rankedRun.conflict
      ? 'Descenso en pausa: otra sesión ha avanzado. Las entradas siguen guardadas; confirma la cuenta y resuelve el conflicto.'
      : rankedRun.storageBlocked
        ? 'Descenso en pausa: no hay espacio para guardar. Libera espacio; se reintentará sin perder entradas.'
        : '');
  }
  if ((!game || (game.over && (!game.daily || rankedRun.mode === 'daily'))) && !rankedRun.submitted) void finishRankedRun(rankedRun);
}

async function retryRankedForAccount(account) {
  const run = rankedRun, session = cloudSession, token = cloudAccountToken;
  if (!run || run.accountId !== account?.id || run.rejectedSession !== session) {
    resumeRankedForAccount(account);
    return;
  }
  if (!currentCloudSession(session, token)) {
    if (run.retryNotice) setOnlineStatus(run.retryNotice);
    return;
  }
  const rejection = run.credentialRejection;
  try {
    const confirmed = await cloud.getAccount(token);
    if (rankedRun !== run || run.credentialRejection !== rejection || !currentCloudSession(session, token)) return;
    if (confirmed.id !== run.accountId) {
      setOnlineStatus(`${run.retryNotice} La llave no corresponde a la cuenta del descenso.`);
      return;
    }
    resumeRankedForAccount(confirmed, true, rejection);
  } catch (error) {
    if (rankedRun === run && run.credentialRejection === rejection
      && run.accountId === cloudAccount?.id && session === cloudSession && token === cloudAccountToken) {
      setOnlineStatus(`${run.retryNotice} ${errorText(error)}`);
    }
  }
}

async function restoreCloudAccount() {
  if (!API_URL) {
    setOnlineStatus(credentialStorageError
      ? 'El servicio online no está disponible y no se pudo acceder a la llave guardada. La partida local sigue disponible.'
      : 'El servicio online no está disponible. La partida local funciona sin conexión.');
    const leaderboard = $('#leaderboard-status');
    if (leaderboard) leaderboard.textContent = 'La clasificación online no está disponible.';
    return;
  }
  let session = cloudSession;
  const rejection = rankedRun?.credentialRejection;
  try {
    const token = cloud.credentials.get();
    if (!token) {
      showAccount();
      setOnlineStatus('Desconectado. Puedes crear una cuenta o enlazar una llave; la partida local sigue disponible.');
      await refreshLeaderboard();
      return;
    }
    const account = await cloud.getAccount(token);
    if (session !== cloudSession || cloud.credentials.get() !== token) return;
    showAccount(account);
    session = cloudSession;
    cloudAccountToken = token;
    volatileCloudToken = false;
    volatilePreviousToken = null;
    if (typeof recoverPendingProgressReset === 'function' && !await recoverPendingProgressReset(account)) return;
    resumeRankedForAccount(account, true, rejection);
    if (!rankedRun?.retryNotice || rankedRun.accountId !== account.id) setOnlineStatus(`Cuenta conectada: ${account.alias}.`);
    await restoreCampaignState();
    await refreshLeaderboard();
    if (rankedRun?.retryNotice && rankedRun.accountId === account.id && currentCloudSession(session, token)) {
      const other = setOnlineStatus.lastMessage;
      setOnlineStatus(`${rankedRun.retryNotice}${other && !other.startsWith(rankedRun.retryNotice) ? ` ${other}` : ''}`);
    }
  } catch (error) {
    if (session !== cloudSession) return;
    showAccount();
    showOnlineError(error);
  }
}

const recoveryKeys = [];
let rotationConfirmation = null;
function warnRecoveryUnload(event) {
  event.preventDefault();
  event.returnValue = '';
}

function offerRecoveryKey(key, accountId, note = '') {
  if (!recoveryKeys.length) addEventListener('beforeunload', warnRecoveryUnload);
  if (!recoveryKeys.some(entry => entry.key === key)) recoveryKeys.push({ key, accountId, note });
  const section = $('#account-recovery'), field = $('#account-recovery-keys');
  if (section) section.hidden = false;
  if (field) field.value = recoveryKeys.map(entry => `Cuenta: ${entry.accountId}${entry.note ? ` (${entry.note})` : ''}\nLlave: ${entry.key}`).join('\n\n');
  const notice = $('#recovery-notice');
  if (notice) notice.textContent = `${recoveryKeys.length} ${recoveryKeys.length === 1 ? 'llave sin guardar' : 'llaves sin guardar'}. Revisa Cuenta.`;
}

$('#account-recovery-saved')?.addEventListener('click', () => {
  if (rotationConfirmation) return;
  recoveryKeys.length = 0;
  removeEventListener('beforeunload', warnRecoveryUnload);
  const section = $('#account-recovery'), field = $('#account-recovery-keys'), notice = $('#recovery-notice');
  if (section) section.hidden = true;
  if (field) field.value = '';
  if (notice) notice.textContent = '';
});

function confirmRotationCandidate(key, previous, accountId) {
  if (rotationConfirmation) return Promise.resolve(false);
  offerRecoveryKey(previous, accountId, 'llave anterior: conserva ambas hasta confirmar cuál funciona');
  offerRecoveryKey(key, accountId, 'posible llave nueva');
  const controls = $('#account-rotation-confirmation'), saved = $('#account-recovery-saved');
  if (controls) controls.hidden = false;
  if (saved) saved.disabled = true;
  return new Promise(resolve => { rotationConfirmation = resolve; });
}

function finishRotationConfirmation(confirmed) {
  if (!rotationConfirmation) return;
  const resolve = rotationConfirmation;
  rotationConfirmation = null;
  const controls = $('#account-rotation-confirmation'), saved = $('#account-recovery-saved');
  if (controls) controls.hidden = true;
  if (saved) saved.disabled = false;
  resolve(confirmed);
}
$('#account-rotation-proceed')?.addEventListener('click', () => finishRotationConfirmation(true));
$('#account-rotation-cancel')?.addEventListener('click', () => finishRotationConfirmation(false));

$('#account-create')?.addEventListener('click', async () => {
  const session = cloudSession;
  const operation = ++accountOperation;
  const isCurrent = () => session === cloudSession && operation === accountOperation;
  try {
    const alias = $('#account-alias')?.value;
    const result = await cloud.createAccount(alias, { isCurrent });
    if (!isCurrent() || result.recoveryRequired) {
      offerRecoveryKey(result.apiKey, result.account.id);
      return;
    }
    if (result.credentialStored) {
      try {
        if (cloud.credentials.get() !== result.apiKey) {
          offerRecoveryKey(result.apiKey, result.account.id);
          return;
        }
      } catch {
        offerRecoveryKey(result.apiKey, result.account.id);
        return;
      }
    }
    revealedKey = result.apiKey;
    showAccount(result.account, result.apiKey);
    cloudAccountToken = result.apiKey;
    volatileCloudToken = !result.credentialStored;
    volatilePreviousToken = null;
    if (typeof recoverPendingProgressReset === 'function' && !await recoverPendingProgressReset(result.account)) return;
    setOnlineStatus(result.credentialStored
      ? 'Cuenta creada. La llave se muestra ahora; cópiala o descárgala. El servidor no puede recuperarla.'
      : 'Cuenta creada, pero el navegador no pudo guardar la llave. Cópiala o descárgala ahora; el servidor no puede recuperarla.');
    if (result.credentialError) $('#account-key-help').textContent = errorText(result.credentialError);
    await restoreCampaignState(result.apiKey);
  } catch (error) {
    if (isCurrent()) showOnlineError(error);
  }
});

$('#account-link')?.addEventListener('click', async event => {
  event.preventDefault();
  const session = cloudSession;
  const operation = ++accountOperation;
  const rejection = rankedRun?.credentialRejection;
  const isCurrent = () => session === cloudSession && operation === accountOperation;
  try {
    const key = ($('#account-key')?.value ?? '').trim();
    const expectedCredential = cloud.credentials.get();
    const account = await cloud.linkAccount(key, { isCurrent, expectedCredential });
    if (!isCurrent() || cloud.credentials.get() !== key) return;
    revealedKey = '';
    showAccount(account);
    cloudAccountToken = key;
    volatileCloudToken = false;
    volatilePreviousToken = null;
    if (typeof recoverPendingProgressReset === 'function' && !await recoverPendingProgressReset(account)) return;
    resumeRankedForAccount(account, true, rejection);
    const linkedSession = cloudSession;
    if (!rankedRun?.retryNotice || rankedRun.accountId !== account.id) setOnlineStatus(`Cuenta enlazada: ${account.alias}. La llave queda guardada en este navegador.`);
    await restoreCampaignState();
    if (rankedRun?.retryNotice && rankedRun.accountId === account.id && currentCloudSession(linkedSession, key)) {
      const other = setOnlineStatus.lastMessage;
      setOnlineStatus(`${rankedRun.retryNotice}${other && !other.startsWith(rankedRun.retryNotice) ? ` ${other}` : ''}`);
    }
  } catch (error) {
    if (isCurrent()) showOnlineError(error);
  }
});

$('#account-copy')?.addEventListener('click', async () => {
  try {
    const key = visibleKey();
    if (!key) throw new CloudError('credential_missing');
    if (!navigator.clipboard?.writeText) throw new CloudError('clipboard_unavailable');
    await navigator.clipboard.writeText(key);
    setOnlineStatus('Llave copiada al portapapeles.');
  } catch (error) {
    setOnlineStatus(`No se pudo copiar la llave: ${errorText(error)}`);
  }
});

$('#account-download')?.addEventListener('click', () => {
  try {
    const key = visibleKey();
    if (!key) throw new CloudError('credential_missing');
    downloadText('pozo-account-key.txt', key, 'text/plain');
    setOnlineStatus('Llave descargada. Guárdala en un lugar privado.');
  } catch (error) {
    setOnlineStatus(`No se pudo descargar la llave: ${errorText(error)}`);
  }
});

$('#account-rotate')?.addEventListener('click', async () => {
  if (!confirm('Cambiar la llave invalida la anterior de inmediato. Descarga o copia la nueva antes de cerrar esta página. ¿Continuar?')) return;
  const session = cloudSession, token = cloudAccountToken, accountId = cloudAccount?.id;
  if (!accountId || !currentCloudSession(session, token)) return;
  try {
    const result = await cloud.rotateKey({
      token,
      isCurrent: () => currentCloudSession(session, token),
      confirmCandidate: (key, previous) => confirmRotationCandidate(key, previous, accountId),
    });
    if (result.recoveryRequired || session !== cloudSession || cloudAccount?.id !== accountId) {
      if (result.outcomeUnknown) {
        offerRecoveryKey(token, accountId, 'llave anterior: conserva ambas hasta confirmar cuál funciona');
        offerRecoveryKey(result.apiKey, accountId, 'posible llave nueva');
      } else {
        offerRecoveryKey(result.apiKey, accountId);
      }
      return;
    }
    let stored;
    try { stored = cloud.credentials.get(); } catch {
      offerRecoveryKey(result.apiKey, accountId);
      return;
    }
    if (result.credentialStored ? stored !== result.apiKey : stored != null && stored !== token) {
      offerRecoveryKey(result.apiKey, accountId);
      return;
    }
    invalidateCloudSession();
    revealedKey = result.apiKey;
    showAccount(cloudAccount, result.apiKey);
    cloudAccountToken = result.apiKey;
    volatileCloudToken = !result.credentialStored;
    volatilePreviousToken = result.credentialStored ? null : token;
    if (rankedRun?.accountId === accountId && currentCloudSession(cloudSession, result.apiKey)) {
      rankedRun.session = cloudSession;
      rankedRun.awaitingCredential = false;
      if ((!game || (game.over && (!game.daily || rankedRun.mode === 'daily'))) && !rankedRun.submitted) void finishRankedRun(rankedRun);
    }
    if (result.credentialStored) {
      setOnlineStatus('Llave cambiada; la anterior ya no funciona. Copia o descarga la nueva llave ahora.');
    } else {
      setOnlineStatus(`Llave cambiada, pero no se pudo guardar en este navegador: ${errorText(result.credentialError)} Copia o descarga la nueva llave ahora.`);
    }
  } catch (error) {
    if (error.code !== 'rotation_cancelled' && currentCloudSession(session, token)) showOnlineError(error);
  }
});

$('#account-alias-save')?.addEventListener('click', async () => {
  const session = cloudSession, token = cloudAccountToken, accountId = cloudAccount?.id;
  const countryAtStart = showAccount.countryVersion ?? 0;
  if (!accountId || !currentCloudSession(session, token)) return;
  try {
    const account = await cloud.updateAlias($('#account-alias')?.value ?? '', token);
    if (!currentCloudSession(session, token) || account.id !== accountId) return;
    showAccount(countryAtStart === (showAccount.countryVersion ?? 0) ? account
      : { ...account, country: cloudAccount.country, showCountry: cloudAccount.showCountry });
    setOnlineStatus(`Nombre actualizado: ${account.alias}.`);
  } catch (error) {
    if (currentCloudSession(session, token)) showOnlineError(error);
  }
});

$('#country-visibility-toggle')?.addEventListener('click', async event => {
  const button = event.currentTarget;
  const session = cloudSession, token = cloudAccountToken, accountId = cloudAccount?.id;
  if (!accountId || !currentCloudSession(session, token) || button.disabled) return;
  button.disabled = true;
  try {
    const account = await cloud.updateCountryVisibility(!cloudAccount.showCountry, token);
    if (!currentCloudSession(session, token) || account.id !== accountId) return;
    showAccount.countryVersion = (showAccount.countryVersion ?? 0) + 1;
    showAccount({ ...cloudAccount, country: account.country, showCountry: account.showCountry });
    setOnlineStatus('Privacidad del país actualizada.');
  } catch (error) {
    if (currentCloudSession(session, token)) {
      button.disabled = false;
      showOnlineError(error);
    }
  }
});

$('#account-sync')?.addEventListener('click', () => { void syncLegacySave(); });
$('#cloud-use-local')?.addEventListener('click', () => { void chooseLocalSave(); });
$('#cloud-use-remote')?.addEventListener('click', () => { void chooseRemoteSave(); });

let progressResetBusy = false;
async function performProgressReset(account, confirmation, preserveChangedLocal = false) {
  if (progressResetBusy || game || rankedRun || onlineStartPending || cloudResolving) return false;
  const accountId = account?.id ?? null, token = accountId ? cloudAccountToken : null;
  if (accountId && !token) return false;
  invalidateCloudSession();
  campaignRestore++;
  const session = cloudSession;
  const current = () => {
    if (session !== cloudSession || (accountId && (cloudAccount?.id !== accountId || cloudAccountToken !== token))) return false;
    if (!accountId) return !cloudAccount;
    try {
      const saved = cloud.credentials.get();
      return saved === token || (volatileCloudToken && (saved === null || saved === volatilePreviousToken));
    } catch { return volatileCloudToken; }
  };
  progressResetBusy = true;
  cloudCampaignPending = true;
  cloudCampaign = null;
  cloudCampaignMode = false;
  campaignRunStatus = null;
  campaignStatusCheckedDay = '';
  clearCloudConflict();
  try {
    const result = await recoverProgressReset({
      storage: credentialStorage, locks: globalThis.navigator?.locks, accountId,
      newId: () => crypto.randomUUID(), confirmation, preserveChangedLocal, current,
      beforeExclusive: suspendProgressLease,
      readState: () => cloud.getCampaignState(token),
      reset: body => cloud.resetCampaign(body, token),
    });
    if (!current()) return false;
    cloud.progressFence = progressResetFence(credentialStorage);
    if (result.state) {
      cloudCampaign = result.state;
      cloudCampaignMode = true;
    }
    setRankedRetry(false);
    setOnlineStatus(result.cancelled
      ? 'La progresión cambió antes del reinicio. No se ha borrado la partida; revisa y confirma de nuevo.'
      : preserveChangedLocal
        ? 'Reinicio confirmado. Se conservó el progreso local posterior para no sobrescribirlo.'
        : 'Partida reiniciada. La cuenta y la clasificación se conservan.');
    return true;
  } catch (error) {
    if (current()) {
      const code = error?.code ?? error?.message;
      setOnlineStatus(code === 'reset_local_changed'
        ? 'El progreso local cambió durante el reinicio. No se ha borrado; pulsa «Reiniciar partida» para revisarlo.'
        : code === 'reset_account_mismatch'
          ? 'Hay un reinicio pendiente de otra cuenta. Enlaza esa cuenta para recuperarlo.'
          : code === 'reset_confirmation_stale'
            ? 'La partida cambió después de la confirmación. Revísala y confirma de nuevo.'
            : code === 'ranked_in_other_tab' || code === 'reset_in_other_tab'
              ? 'Hay un descenso o reinicio abierto en otra pestaña. Ciérralo antes de continuar.'
              : 'No se pudo confirmar el reinicio. Si se envió, sigue pendiente: vuelve a intentarlo con la misma cuenta.');
    }
    return false;
  } finally {
    try {
      if (progressResetFence(credentialStorage).endsWith(':pending')) suspendProgressLease();
    } catch { suspendProgressLease(); }
    if (session === cloudSession) {
      try { cloud.progressFence = progressResetFence(credentialStorage); } catch { cloud.progressFence = null; }
      cloudCampaignPending = false;
      progressResetBusy = false;
      if (!cloud.progressFence?.endsWith(':pending')) {
        void acquireProgressLease(globalThis.navigator?.locks, credentialStorage).then(() => { if (!game) showMenu(); });
      }
      if (!game) showMenu();
    } else progressResetBusy = false;
  }
}

async function recoverPendingProgressReset(account) {
  try {
    const journal = readProgressReset(credentialStorage);
    if (!journal || journal.phase !== 'pending') return true;
    if (journal.accountId !== (account?.id ?? null)) {
      setOnlineStatus('Hay un reinicio pendiente de otra cuenta. Enlaza esa cuenta para recuperarlo.');
      return false;
    }
    return await performProgressReset(account);
  } catch {
    setOnlineStatus('No se puede leer el reinicio pendiente. Revisa el almacenamiento antes de continuar.');
    return false;
  }
}

const resetButton = document.createElement('button');
resetButton.type = 'button';
resetButton.textContent = 'Reiniciar partida';
$('#online')?.append(resetButton);
resetButton.addEventListener('click', async () => {
  if (progressResetBusy || game || rankedRun || onlineStartPending || cloudCampaignPending || cloudResolving) {
    setOnlineStatus('Termina el descenso y las operaciones pendientes antes de reiniciar.');
    return;
  }
  try {
    if (!credentialStorage || !globalThis.navigator?.locks) throw new Error('reset_lock_unavailable');
    const pendingReset = readProgressReset(credentialStorage);
    const account = cloudAccount;
    if (pendingReset?.phase === 'pending') {
      if (pendingReset.accountId !== (account?.id ?? null)) {
        setOnlineStatus('Enlaza la cuenta del reinicio pendiente antes de continuar.');
        return;
      }
      const local = credentialStorage.getItem('pozo');
      let alreadyReset = false;
      try { alreadyReset = JSON.parse(local)?._resetReceipt === pendingReset.requestId; } catch {}
      const changed = local !== pendingReset.localBefore && !alreadyReset;
      if (changed && !confirm('La partida local cambió después de iniciar el reinicio. ¿Conservar ese progreso nuevo y completar la recuperación sin borrarlo?')) return;
      if (await performProgressReset(account, undefined, changed) && account) await restoreCampaignState();
      return;
    }
    if (!account && cloud.credentials.get()) {
      setOnlineStatus('Confirma primero la cuenta vinculada para reiniciar también su progreso online.');
      return;
    }
    const session = cloudSession, token = cloudAccountToken;
    const localBefore = credentialStorage.getItem('pozo');
    const state = account ? await cloud.getCampaignState(token) : null;
    if (session !== cloudSession || game || rankedRun || onlineStartPending || cloudCampaignPending
      || (account && !currentCloudSession(session, token))) return;
    if (!confirm('Se borrarán la partida local, la campaña online y ambos cupos. La cuenta y la clasificación se conservarán. Esta acción no se puede deshacer. ¿Reiniciar?')) return;
    const confirmation = { localBefore, revision: state?.revision, generation: state?.generation };
    if (await performProgressReset(account, confirmation) && account) await restoreCampaignState();
  } catch {
    setOnlineStatus('No se pudo preparar el reinicio. Comprueba el almacenamiento, la conexión y el acceso entre pestañas.');
  }
});

$('#account-disconnect')?.addEventListener('click', async () => {
  const session = cloudSession, token = cloudAccountToken;
  try {
    if (cloudCampaignPending) {
      setOnlineStatus('Espera a que termine la carga de la progresión antes de desconectar.');
      return;
    }
    if (cloudResolving) {
      setOnlineStatus('Espera a que termine la resolución antes de desconectar la cuenta.');
      return;
    }
    if (!confirm('Desconectar solo borra la llave guardada en este navegador; no revoca la cuenta ni invalida la llave en el servidor. ¿Continuar?')) return;
    if (!currentCloudSession(session, token)) return;
    const expectedCredential = cloud.credentials.get();
    await cloud.credentials.clear({ expectedCredential, isCurrent: () => currentCloudSession(session, token) });
    if (session !== cloudSession || cloudAccountToken !== token || cloud.credentials.get() !== null) return;
    invalidateCloudSession();
    cloudAccountToken = null;
    volatileCloudToken = false;
    volatilePreviousToken = null;
    revealedKey = '';
    cloudCampaign = null;
    cloudCampaignMode = false;
    campaignRunStatus = null;
    campaignStatusCheckedDay = '';
    clearCloudConflict();
    showAccount();
    setOnlineStatus('Cuenta desconectada localmente. La llave sigue siendo válida en el servidor; desconectar no la revoca.');
  } catch (error) {
    if (currentCloudSession(session, token)) showOnlineError(error);
  }
});

$('#leaderboard-mode')?.addEventListener('click', event => {
  const button = event.target.closest('button[data-mode]');
  if (!button) return;
  for (const option of $('#leaderboard-mode').querySelectorAll('button[data-mode]')) {
    option.setAttribute('aria-pressed', String(option === button));
  }
  void refreshLeaderboard();
});
$('#leaderboard-refresh')?.addEventListener('click', () => {
  void refreshLeaderboard();
  void refreshCampaignStatusAtUtcChange(true);
  if (typeof refreshDailyRunStatus === 'function') void refreshDailyRunStatus(true);
});

$('#start').onclick = async () => {
  if (cloudCampaignPending || game || rankedRun || onlineStartPending) return;
  const rankedCounterDisplayed = cloud.campaignCounterRankedDisplayed === true;
  const policy = campaignStartPolicy({
    apiConfigured: Boolean(API_URL), linkedAccount: Boolean(cloudAccount),
  });
  if (policy === 'local') return start();
  if (policy === 'ranked') return void startOnline();
  if (policy === 'require_account') {
    const generation = runGeneration;
    try {
      await cloud.getLeaderboard('daily');
      if (generation !== runGeneration || game || cloudAccount) return;
      cloud.campaignLocalFallback = false;
      setOnlineStatus(errorText(new CloudError('require_account')));
    } catch (error) {
      if (generation !== runGeneration || game || cloudAccount) return;
      const afterProbe = campaignStartPolicy({
        apiConfigured: Boolean(API_URL), linkedAccount: false, error,
      });
      if (afterProbe === 'local') {
        if (rankedCounterDisplayed) {
          deferLocalFallback();
          return;
        }
        cloud.campaignLocalFallback = true;
        setOnlineStatus('No se pudo conectar; el descenso se jugará y guardará localmente.');
        start();
      } else if (afterProbe === 'require_account') {
        setOnlineStatus(errorText(new CloudError('require_account')));
      } else showOnlineError(error);
    }
  }
};
$('#challenge').onclick = startChallenge;
$('#ranked-retry')?.addEventListener('click', async () => {
  if (!cloudAccount) return;
  await retryRankedForAccount(cloudAccount);
  const run = rankedRun;
  if (!run || run.protocol !== 2 || run.accountId !== cloudAccount?.id || game
    || run.awaitingCredential || !currentCloudSession(cloudSession, cloudAccountToken)) return;
  if (run.ended) {
    run.conflict = false;
    run.retryAt = 0;
    void syncSegmentedRun(run);
    return;
  }
  if (run.conflict) {
    run.conflict = false;
    run.retryAt = 0;
    if (!await syncSegmentedRun(run)) {
      run.conflict = true;
      setOnlineStatus('El conflicto sigue pendiente. Las entradas permanecen guardadas; confirma la cuenta antes de resolverlo.');
      return;
    }
  }
  try {
    game = restoreSegmentedRankedGame(run.mode, run.config, run.record.checkpoint, run.record.inputs);
    if (run.mode === 'daily') game.day = run.day;
    if (game.over) {
      run.ended = true;
      game = null;
      void syncSegmentedRun(run);
      return;
    }
    watcher = createWatcher(run.config.relics);
    setRankedRetry(false);
    enter('Descenso recuperado.', claimRankedFirstDescent(run));
    if (run.storageBlocked) {
      rankedLiveNotice('Descenso en pausa: no hay espacio para guardar. Libera espacio; se reintentará sin perder entradas.');
    } else rankedLiveNotice('');
  } catch {
    game = null;
    setOnlineStatus('No se puede reconstruir el descenso. Las entradas siguen guardadas.');
  }
});
$('#ranked-pause-menu')?.addEventListener('click', () => {
  if (!game || rankedRun?.protocol !== 2) return;
  cancelAnimationFrame(raf);
  game = dying = marking = null;
  releaseAll();
  rankedLiveNotice('');
  rankedRun.retryPending = true;
  setRankedRetry(true);
  returnToMenu();
  setOnlineStatus('El descenso sigue guardado. Confirma la misma cuenta y pulsa «Reintentar descenso pendiente».');
});
$('#ranked-export')?.addEventListener('click', () => {
  try {
    const accountId = cloudAccount?.id;
    if (rankedRun && rankedRun.accountId !== accountId) throw new Error('account_mismatch');
    const record = accountId && loadPendingRanked(credentialStorage, accountId);
    if (!record) throw new Error('missing_pending');
    downloadText(`pozo-descenso-${record.day || 'pendiente'}.json`, JSON.stringify(record));
    setOnlineStatus('Copia del descenso guardada. No contiene tu llave privada.');
  } catch {
    setOnlineStatus('No se pudo guardar una copia. El descenso pendiente no se ha borrado.');
  }
});
$('#journal summary').onclick = () => sfx('button'); // al abrirlo y al cerrarlo
function campaignCounterIsVisible() {
  const foregroundMenu = !document.hidden && !menu.hidden;
  return shouldPollCampaignCounter({
    apiConfigured: Boolean(API_URL), linkedAccount: Boolean(cloudAccount), rankedMode: cloudCampaignMode,
    campaignAvailable: Boolean(cloudCampaign), foreground: !document.hidden, menuVisible: !menu.hidden,
    busy: Boolean(game || rankedRun || onlineStartPending || cloudCampaignPending || cloud.rankedRetryVisible),
    resetPending: localProgressFence()?.endsWith(':pending') || !progressLeaseReady(),
    counterRect: foregroundMenu ? $('#start').getBoundingClientRect() : null,
    menuRect: foregroundMenu ? menu.getBoundingClientRect() : null,
    viewport: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight },
  });
}
setInterval(() => {
  if (!game) refreshStart(load());
  if (rankedRun?.protocol === 2) void syncSegmentedRun(rankedRun);
  if (campaignCounterIsVisible()) void refreshCampaignStatusAtUtcChange();
  void refreshDailyRunStatus();
}, 1000);
addEventListener('storage', event => {
  if (typeof PROGRESS_RESET_KEY !== 'undefined' && credentialStorage && event.storageArea === credentialStorage && event.key === PROGRESS_RESET_KEY) {
    invalidateCloudSession();
    campaignRestore++;
    try { cloud.progressFence = progressResetFence(credentialStorage); } catch { cloud.progressFence = null; }
    if (typeof suspendProgressLease === 'function') suspendProgressLease();
    if (cloud.progressFence && !cloud.progressFence.endsWith(':pending')) {
      void acquireProgressLease(globalThis.navigator?.locks, credentialStorage).then(() => { if (!game) showMenu(); });
    }
    cloudCampaign = null;
    cloudCampaignMode = false;
    campaignRunStatus = null;
    clearCloudConflict();
    if (!game) void restoreCloudAccount();
  }
  if (credentialStorage && event.storageArea === credentialStorage && (event.key === CREDENTIAL_KEY || event.key === null)) {
    invalidateCloudSession();
    revealedKey = '';
    cloudAccountToken = null;
    volatileCloudToken = false;
    volatilePreviousToken = null;
    cloudCampaign = null;
    cloudCampaignMode = false;
    campaignRunStatus = null;
    clearCloudConflict();
    showAccount();
    void restoreCloudAccount();
  }
  if (!game && !ending) showMenu();
});
showMenu();
void acquireProgressLease(globalThis.navigator?.locks, credentialStorage).then(() => { if (!game) showMenu(); });
void (async () => {
  try {
    const journal = credentialStorage && readProgressReset(credentialStorage);
    if (journal?.phase === 'pending' && journal.accountId === null && !await recoverPendingProgressReset(null)) return;
  } catch {
    setOnlineStatus('No se puede leer el reinicio pendiente. Revisa el almacenamiento antes de continuar.');
    return;
  }
  await restoreCloudAccount();
})();
