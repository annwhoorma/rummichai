import { styleSelects } from './fields.js';

const $ = id => document.getElementById(id);
const root = $('cay-table');
styleSelects(root);
const colorOrder = ['ink', 'red', 'blue', 'gold', 'joker'];
const marks = ['●', '▲', '◆', '■', '✦'];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let state, seat, events;
let selection = [];
let sorting = 'color';
let targeting = false;
let busy = null;
let gesture;
let pendingDrop;
let queuedDrop;
let landing = new Map();
let displayedTea;
let teaInitialized = false;
let audioContext;
const invited = new URLSearchParams(location.search).get('room');
if (invited) $('join').elements.code.value = invited.toUpperCase();

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

async function post(path, data, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function error(message = '') {
  $('error').textContent = message;
  $('error').hidden = !message;
}

function connect(session) {
  seat = session;
  sessionStorage.setItem('cay-seat', JSON.stringify(session));
  const link = new URL('/', location.origin);
  link.searchParams.set('room', seat.code);
  history.replaceState(null, '', link);
  $('invite').value = link.href;
  events?.close();
  events = new EventSource('/events?' + new URLSearchParams(seat));
  events.onmessage = event => {
    error();
    receive(JSON.parse(event.data));
  };
  events.onerror = () => {
    if (events.readyState === EventSource.CLOSED) {
      sessionStorage.removeItem('cay-seat');
      state = null;
      $('entry').hidden = false;
      $('room').hidden = true;
      document.querySelector('.room-meta').hidden = true;
      $('pot').hidden = true;
      $('tea-note').textContent = '';
      error('This room is unavailable. Create a room or join with a new code.');
    } else error('Connection interrupted. Reconnecting…');
  };
}

for (const form of [$('create'), $('join')]) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const result = await post('/' + form.id, Object.fromEntries(new FormData(form)));
      receive(result.state);
      connect({ code: result.code, token: result.token });
    } catch (problem) {
      error(problem.message);
    } finally { button.disabled = false; }
  });
}

async function action(type, extras = {}) {
  const passive = type === 'lift';
  if (!state || (!passive && busy)) return;
  const request = { type };
  if (!passive) busy = request;
  try {
    const result = await post('/action?code=' + seat.code, { type, revision: state.revision, turn: state.turn, ...extras }, seat.token);
    if (!passive && result.state.revision > state.revision) receive(result.state);
  } catch (problem) {
    if (!passive) {
      if (busy === request) {
        if (pendingDrop) {
          finishPendingDrop();
          discardQueuedDrop();
          render();
        }
        error(problem.message);
      }
    }
  } finally {
    if (!passive && busy === request) {
      busy = null;
      flushQueuedDrop();
    }
  }
}

function receive(next) {
  if (state && next.revision < state.revision) return;
  const changedTurn = next.turn !== state?.turn || next.phase !== state?.phase;
  const rebuild = !state || changedTurn || next.revision !== state.revision;
  if (changedTurn) {
    cancelGesture(false);
    selection = [];
    targeting = false;
  }
  if (pendingDrop && rebuild) {
    finishPendingDrop();
    // The server has acknowledged the move. A late HTTP reply must not block a new drag.
    if (busy?.type === 'place' || busy?.type === 'return') busy = null;
  }
  const playersChanged = !state || changedTurn ||
    JSON.stringify(next.players) !== JSON.stringify(state.players) || next.teaNote?.id !== state.teaNote?.id;
  state = next;
  const available = new Set([...state.rack, ...state.board.flatMap(set => set.tiles)].map(tile => tile.id));
  selection = selection.filter(id => available.has(id));
  render({ rebuild, playersChanged });
  if (rebuild) flushQueuedDrop();
}

function tileNode(tile, interactive) {
  const node = element(interactive ? 'button' : 'span', 'cay-tile');
  if (interactive) {
    node.type = 'button';
    node.dataset.tile = tile.id;
    node.setAttribute('aria-pressed', selection.includes(tile.id));
  }
  node.dataset.piece = tile.id;
  node.dataset.color = tile.color;
  node.setAttribute('aria-label', tile.value ? tile.color + ' ' + tile.value : 'Joker');
  const value = element('span', '', tile.value ? String(tile.value) : 'J');
  const mark = element('small', '', marks[colorOrder.indexOf(tile.color)]);
  value.setAttribute('aria-hidden', 'true');
  mark.setAttribute('aria-hidden', 'true');
  node.append(value, mark);
  if (state.active !== state.you && state.held.includes(tile.id)) node.classList.add('is-remote-held');
  if ((gesture?.started && selection.includes(tile.id)) || pendingDrop?.ids.includes(tile.id) ||
      queuedDrop?.ids.includes(tile.id)) node.classList.add('is-drag-source');
  return node;
}

function sortedRack() {
  const category = tile => colorOrder.indexOf(tile.color);
  return [...state.rack].sort((a, b) => sorting === 'color' || !a.value || !b.value
    ? category(a) - category(b) || a.value - b.value
    : a.value - b.value || category(a) - category(b));
}

function renderPlayers() {
  $('players').replaceChildren(...state.players.map(player => {
    const mine = player.id === state.you;
    const active = player.id === state.active && state.phase === 'playing';
    const node = element('div', 'cay-player' + (active ? ' is-active' : ''));
    node.dataset.seat = player.id;
    const info = element('div');
    info.append(element('strong', '', mine ? 'You' : player.name), element('small', '', !player.connected
      ? 'Reconnecting' : state.phase === 'lobby' ? (player.bot ? 'Bot' : 'Seated') : player.count + ' tiles' + (player.bot ? ' · Bot' : '')));
    const glass = element('span', 'cay-glass');
    glass.dataset.cup = player.id;
    glass.style.setProperty('--fill', player.tea + '%');
    const label = (mine ? 'Your tea' : player.name + '’s tea') + ' · ' + player.tea + '% full';
    if (state.teaNote?.id !== displayedTea && state.teaNote?.recipient === player.id) glass.classList.add('is-sipping');
    if (mine) {
      const button = element('button', 'cay-sip');
      button.type = 'button';
      button.dataset.cup = player.id;
      button.setAttribute('aria-label', 'Sip your tea. ' + label);
      button.addEventListener('click', () => action('sip'));
      button.append(glass);
      node.append(info, button);
    } else {
      glass.setAttribute('role', 'img');
      glass.setAttribute('aria-label', label);
      node.append(info, glass);
    }
    return node;
  }));
  const note = state.teaNote;
  const ownPour = note?.type === 'pour' && note.actorId === state.you;
  $('tea-note').textContent = ownPour ? '' : note?.text ?? '';
  const freshPour = teaInitialized && note?.type === 'pour' && note.id !== displayedTea && Date.now() - note.at < 4000;
  displayedTea = note?.id;
  teaInitialized = true;
  if (freshPour) showPour(note);
}

function render({ sortingRack = false, rebuild = true, playersChanged = true } = {}) {
  const board = $('board');
  const hand = $('hand');
  const focused = document.activeElement?.dataset.piece;
  const playing = state.phase === 'playing';
  const mine = Boolean(state.status);
  const old = new Map();
  if (rebuild) {
    for (const node of [...board.querySelectorAll('[data-piece]'), ...hand.querySelectorAll('[data-piece]')]) {
      old.set(node.dataset.piece, node.getBoundingClientRect());
    }
    for (const [id, rect] of landing) old.set(id, rect);
    landing.clear();
  }
  $('entry').hidden = true;
  $('room').hidden = false;
  $('lobby').hidden = state.phase !== 'lobby';
  $('match').hidden = state.phase === 'lobby';
  const roomMeta = document.querySelector('.room-meta');
  roomMeta.hidden = false;
  $('pot').hidden = false;
  roomMeta.textContent = 'Room ' + state.code;
  if (playersChanged) renderPlayers();
  if (state.phase === 'lobby') {
    $('lobby-status').textContent = state.players.length + ' of ' + state.capacity + ' seats filled · ' +
      (state.limit ? state.limit + ' seconds per turn' : 'No timer');
    const privatePractice = state.capacity === 1 || state.players.some(player => player.bot);
    $('invite').parentElement.hidden = privatePractice;
    $('invite-note').hidden = privatePractice;
    $('invite-note').textContent = ['localhost', '127.0.0.1'].includes(location.hostname)
      ? 'Friends on your Wi-Fi can use the LAN address printed by the server and enter the room code.'
      : 'Share this link with friends on your Wi-Fi.';
    $('start').hidden = state.host !== state.you;
    $('start').disabled = state.players.length < (state.capacity === 1 ? 1 : 2);
    return;
  }
  board.classList.toggle('is-targeting', targeting);
  if (rebuild) {
    board.replaceChildren(...state.board.map(set => {
      const node = element('div', 'cay-set');
      node.dataset.key = set.key;
      node.classList.toggle('is-last', state.last?.keys.includes(set.key) ?? false);
      node.classList.toggle('is-draft', set.draft);
      node.classList.toggle('is-incomplete', set.invalid);
      const editable = mine && (!state.status.opening || set.draft);
      node.setAttribute('role', 'group');
      node.setAttribute('aria-label', set.invalid ? 'Incomplete set' : 'Set of ' + set.tiles.length + ' tiles');
      node.append(...set.tiles.map(tile => tileNode(tile, editable)));
      return node;
    }));
    hand.replaceChildren(...sortedRack().map(tile => tileNode(tile, mine)));
    if (!reducedMotion.matches && !gesture?.started) {
      const shifts = [...board.querySelectorAll('[data-piece]'), ...hand.querySelectorAll('[data-piece]')].map(node => {
        const previous = old.get(node.dataset.piece);
        const next = node.getBoundingClientRect();
        return [node, previous ? previous.left - next.left : 0, previous ? previous.top - next.top : 0];
      });
      for (const [node, x, y] of shifts) {
        if (sortingRack && hand.contains(node)) glide(node, x, y);
        else settle(node, x, y);
      }
    }
    if (focused && document.activeElement === document.body) {
      root.querySelector('button[data-piece="' + focused + '"]')?.focus({ preventScroll: true });
    }
  } else {
    // Lift and tea updates share the revision with the current table. Keep the existing
    // interactive tiles in place so a remote event cannot interrupt a drag animation.
    for (const node of board.querySelectorAll('[data-piece]')) {
      node.classList.toggle('is-remote-held', !mine && state.held.includes(node.dataset.piece));
    }
  }
  const actor = state.players.find(player => player.id === state.active);
  $('turn').textContent = playing ? (mine ? 'Your turn' : actor.name + '’s turn') : 'Round complete';
  $('last').hidden = !state.last;
  $('last').textContent = state.last ? state.last.name + ' · last move' : '';
  $('pool').textContent = state.pool + ' left';
  $('draw').disabled = !mine;
  $('draw-label').textContent = state.pool ? 'Draw tile' : 'Pass';
  $('draw').setAttribute('aria-label', state.pool ? 'Draw one tile and end your turn' : 'Pass your turn');
  $('table-note').textContent = targeting ? 'Choose a destination set.' : state.held.length && !mine
    ? actor.name + ' lifted ' + state.held.length + (state.held.length === 1 ? ' tile.' : ' tiles.')
    : !mine && state.board.some(set => set.draft) ? actor.name + ' is rearranging the table.'
    : state.status?.invalid ? 'Complete all sets before ending your turn.' : state.message;
  $('opening').hidden = !state.status?.opening;
  $('opening').textContent = state.status?.opening ? 'Opening · ' + state.status.points + ' / 30' : '';
  $('target').hidden = !mine || !selection.length || !state.board.some(set => !state.status.opening || set.draft);
  $('target').textContent = targeting ? 'Cancel destination' : 'Add to a set';
  $('undo').disabled = !state.canUndo;
  $('commit').disabled = !state.status?.ready;
  $('results').hidden = state.phase !== 'finished';
  if (state.results) {
    $('winner').textContent = state.message;
    $('scores').replaceChildren(...state.results.map(result => {
      const total = state.players.find(player => player.id === result.id).total;
      return element('li', '', result.name + ' · ' + (result.points > 0 ? '+' : '') + result.points + ' · Total ' + total);
    }));
    $('rematch').hidden = state.host !== state.you;
  }
  updateClock();
  if (gesture?.started) markGestureTarget(gesture);
}

function unlockAudio() {
  if (!window.AudioContext) return;
  audioContext ??= new AudioContext();
  if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
}

function pourSound() {
  const audio = audioContext;
  if (audio?.state !== 'running') return;
  const length = Math.floor(audio.sampleRate * 0.96);
  const buffer = audio.createBuffer(1, length, audio.sampleRate);
  const samples = buffer.getChannelData(0);
  let stream = 0;
  for (let index = 0; index < length; index++) {
    const t = index / audio.sampleRate;
    stream = 0.44 * stream + 0.56 * (Math.random() * 2 - 1);
    const ripples = 0.67 + 0.2 * Math.sin(t * 85 + Math.sin(t * 37)) + 0.13 * Math.sin(t * 153);
    samples[index] = stream * ripples;
  }
  const source = audio.createBufferSource();
  const filter = audio.createBiquadFilter();
  const volume = audio.createGain();
  const now = audio.currentTime;
  source.buffer = buffer;
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(1750, now);
  filter.frequency.linearRampToValueAtTime(2700, now + 0.85);
  filter.Q.value = 0.62;
  volume.gain.setValueAtTime(0.001, now);
  volume.gain.exponentialRampToValueAtTime(0.18, now + 0.08);
  volume.gain.exponentialRampToValueAtTime(0.12, now + 0.67);
  volume.gain.exponentialRampToValueAtTime(0.001, now + 0.95);
  source.connect(filter).connect(volume).connect(audio.destination);
  source.start();
}

function showPour(note) {
  const cup = $('players').querySelector('.cay-glass[data-cup="' + note.recipient + '"]');
  if (!cup) return;
  root.querySelector('.pour-animation')?.remove();
  const from = $('pot').querySelector('.cay-pot').getBoundingClientRect();
  const to = cup.getBoundingClientRect();
  const animation = element('div', 'pour-animation');
  animation.style.left = (to.left + to.width / 2) + 'px';
  animation.style.top = to.top + 'px';
  const pot = $('pot').querySelector('.cay-pot').cloneNode(true);
  const stream = element('i', 'pour-stream');
  animation.append(pot, stream);
  if (note.actorId !== state.you) animation.append(element('span', 'pour-name', note.actor));
  animation.setAttribute('aria-hidden', 'true');
  root.append(animation);
  if (!reducedMotion.matches) {
    animation.animate([
      { translate: (from.left - to.left) + 'px ' + (from.top - to.top) + 'px' },
      { translate: '0px 0px' }
    ], { duration: 230, easing: 'ease-out' });
  }
  pourSound();
  setTimeout(() => animation.remove(), 1190);
}

root.addEventListener('pointerdown', unlockAudio);
root.addEventListener('keydown', unlockAudio);

function updateClock() {
  const seconds = state?.deadline ? Math.max(0, Math.ceil((state.deadline - Date.now()) / 1000)) : 0;
  $('clock').textContent = state?.deadline ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') : '';
  $('clock').classList.toggle('urgent', seconds > 0 && seconds <= 10);
}
setInterval(updateClock, 200);

function glide(node, x, y) {
  if (Math.hypot(x, y) < 1) return;
  node.animate([{ translate: x + 'px ' + y + 'px' }, { translate: '0px 0px' }],
    { duration: 460, easing: 'cubic-bezier(.25,.75,.22,1)' });
}

function settle(node, x, y) {
  if (Math.hypot(x, y) < 1) return;
  node.animate([{ translate: x + 'px ' + y + 'px' }, { translate: '0px 0px' }],
    { duration: 190, easing: 'cubic-bezier(.2,.8,.25,1)' });
}

function isSet(tiles) {
  if (tiles.length < 3 || tiles.length > 13) return false;
  const natural = tiles.filter(tile => tile.value);
  const first = natural[0];
  if (!first) return false;
  if (tiles.length <= 4 && natural.every(tile => tile.value === first.value) &&
      new Set(natural.map(tile => tile.color)).size === natural.length) return true;
  const start = first.value - tiles.indexOf(first);
  return start >= 1 && start + tiles.length <= 14 &&
    tiles.every((tile, index) => !tile.value || (tile.color === first.color && tile.value === start + index));
}

function hold(drag) {
  const source = state.board.find(set => set.tiles.some(tile => tile.id === drag.id))?.tiles ?? sortedRack();
  const index = source.findIndex(tile => tile.id === drag.id);
  if (index < 0) return;
  let best = [source[index]];
  const following = source.slice(index, index + 13);
  for (let length = 3; length <= following.length; length++) {
    const candidate = following.slice(0, length);
    if (isSet(candidate)) best = candidate;
  }
  drag.held = true;
  selection = [];
  function lightNext(index) {
    if (gesture !== drag || drag.started) return;
    selection.push(best[index].id);
    syncSelection();
    if (index < best.length - 1) drag.timer = setTimeout(() => lightNext(index + 1), 105);
    else action('lift', { ids: selection });
  }
  lightNext(0);
}

function syncSelection() {
  root.querySelectorAll('[data-tile]').forEach(node => node.setAttribute('aria-pressed', selection.includes(node.dataset.tile)));
  $('target').hidden = !selection.length || !state.board.some(set => !state.status?.opening || set.draft);
}

function choose(id) {
  if (!state?.status || busy) return;
  const set = state.board.find(item => item.tiles.some(tile => tile.id === id));
  if (targeting && set) return place(set.key);
  selection = selection.includes(id) ? selection.filter(item => item !== id) : [...selection, id];
  syncSelection();
}

async function place(target, before) {
  if (!selection.length || busy) return;
  const ids = [...selection];
  selection = [];
  targeting = false;
  syncSelection();
  await action('place', { ids, target, before });
}

function dropTarget(x, y) {
  const node = document.elementFromPoint(x, y);
  if (node?.closest('.cay-rack')) {
    const onBoard = new Set(state.board.flatMap(set => set.tiles.map(tile => tile.id)));
    const returning = selection.filter(id => onBoard.has(id));
    const valid = returning.length && returning.every(id => state.returnable?.includes(id));
    return valid ? { rack: returning } : null;
  }
  if (!node?.closest('.field') || node.closest('#draw')) return null;
  const board = $('board');
  const bounds = board.getBoundingClientRect();
  if (x < bounds.left - 10 || x > bounds.right + 10 || y < bounds.top - 10 || y > bounds.bottom + 10) return null;

  // Use set geometry, not an individual tile's animated position or the thin border.
  // A small margin lets a tile snap to a sequence even if released just beside it.
  const candidates = [...board.children].map(element => {
    const rect = element.getBoundingClientRect();
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    return { element, rect, distance: Math.hypot(dx, dy) };
  }).filter(candidate => candidate.distance <= 12).sort((a, b) => a.distance - b.distance);
  const nearest = candidates[0];
  if (!nearest) return {};
  const { element, rect } = nearest;
  const data = state.board.find(item => item.key === element.dataset.key);
  if (!data) return {};
  const locked = state.status.opening && !data.draft;
  const sameSet = selection.every(id => data.tiles.some(tile => tile.id === id));
  const between = nearest.distance > 0 && candidates[1] && Math.abs(candidates[1].distance - nearest.distance) < 3;
  if (locked || sameSet || between) {
    return { before: x < rect.left + rect.width / 2 ? data.key : element.nextElementSibling?.dataset.key };
  }
  return { target: data.key };
}

function markDrop(drop) {
  $('board').classList.toggle('is-drop-zone', Boolean(drop && !drop.target && !drop.before && !drop.rack));
  root.querySelector('.cay-rack').classList.toggle('is-return-target', Boolean(drop?.rack));
  for (const set of $('board').children) {
    set.classList.toggle('is-drop-target', set.dataset.key === drop?.target);
    set.classList.toggle('is-inserting', set.dataset.key === drop?.before);
  }
}

function cupAt(x, y) {
  return document.elementFromPoint(x, y)?.closest('[data-cup]')?.dataset.cup;
}

function markCup(recipient) {
  for (const seat of $('players').children) {
    seat.classList.toggle('is-pour-target', seat.dataset.seat === recipient);
  }
}

function markGestureTarget(drag) {
  if (drag.tea) markCup(cupAt(drag.pointerX, drag.pointerY));
  else markDrop(dropTarget(drag.pointerX, drag.pointerY));
}

function moveGhost(drag) {
  if (!drag.ghost) return;
  const x = drag.pointerX - drag.offsetX;
  const y = drag.pointerY - drag.offsetY;
  drag.ghost.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)' +
    (drag.tea ? ' rotate(13deg)' : '');
}

function finishPendingDrop() {
  pendingDrop?.ghost.remove();
  pendingDrop = null;
  markDrop(null);
  root.querySelectorAll('.is-drag-source').forEach(node => {
    const id = node.dataset.piece;
    if (!(gesture?.started && selection.includes(id)) && !queuedDrop?.ids.includes(id)) {
      node.classList.remove('is-drag-source');
    }
  });
}

function discardQueuedDrop() {
  queuedDrop?.ghost.remove();
  queuedDrop = null;
}

function submitDrop(drop, ids, ghost, rects, turn) {
  const request = { drop, ids, ghost, rects, turn };
  if (busy) {
    queuedDrop = request;
    return;
  }
  pendingDrop = request;
  landing = new Map(rects);
  if (drop.rack) action('return', { ids: drop.rack });
  else action('place', { ids, target: drop.target, before: drop.before });
}

function flushQueuedDrop() {
  if (!queuedDrop || busy) return;
  const { drop, ids, ghost, rects, turn } = queuedDrop;
  queuedDrop = null;
  if (state?.turn !== turn || !state.status) {
    ghost.remove();
    render();
    return;
  }
  submitDrop(drop, ids, ghost, rects, turn);
}

function tileUnderPointer(event) {
  const visible = event.target.closest('button[data-tile]');
  if (visible && !visible.classList.contains('is-drag-source')) return visible;
  if (!event.target.closest('.cay-rack, #board')) return null;
  // A settling tile's visible face may briefly be outside its final hit area.
  // Allow the vacant final slot to be grabbed too, so quick consecutive drags work.
  for (const node of root.querySelectorAll('button[data-tile]:not(.is-drag-source)')) {
    if (!node.getAnimations().length) continue;
    const rect = node.getBoundingClientRect();
    const [dx = 0, dy = 0] = getComputedStyle(node).translate.split(' ').map(value => parseFloat(value) || 0);
    if (event.clientX >= rect.left - dx && event.clientX <= rect.right - dx &&
        event.clientY >= rect.top - dy && event.clientY <= rect.bottom - dy) return node;
  }
  return null;
}

function cancelGesture(clearLift = true, keepGhost = false) {
  if (!gesture) return;
  const started = !gesture.tea && (gesture.started || gesture.held);
  clearTimeout(gesture.timer);
  if (!keepGhost) gesture.ghost?.remove();
  gesture = null;
  if (!keepGhost) {
    markDrop(null);
    root.querySelectorAll('.is-drag-source').forEach(node => {
      if (!pendingDrop?.ids.includes(node.dataset.piece) && !queuedDrop?.ids.includes(node.dataset.piece)) {
        node.classList.remove('is-drag-source');
      }
    });
  }
  markCup();
  if (clearLift && started) action('lift', { ids: [] });
}

root.addEventListener('pointerdown', event => {
  const tea = event.target.closest('#pot');
  const node = tea ?? tileUnderPointer(event);
  const placing = busy?.type === 'place' || busy?.type === 'return';
  if (!node || (!tea && !state?.status) || gesture || event.button !== 0 ||
      queuedDrop || (busy && (!placing || tea))) return;
  node.focus({ preventScroll: true });
  const rect = node.getBoundingClientRect();
  gesture = { tea: Boolean(tea), id: node.dataset.tile, pointer: event.pointerId, x: event.clientX, y: event.clientY,
    pointerX: event.clientX, pointerY: event.clientY,
    offsetX: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
    offsetY: Math.max(0, Math.min(rect.height, event.clientY - rect.top)) };
  // Capture on the stable root so incoming room events cannot interrupt the gesture.
  root.setPointerCapture(event.pointerId);
  if (tea) return;
  const drag = gesture;
  drag.timer = setTimeout(() => {
    if (gesture === drag && !targeting) hold(drag);
  }, 360);
});
function trackGesture(event) {
  if (!gesture || gesture.pointer !== event.pointerId) return;
  const drag = gesture;
  drag.pointerX = event.clientX;
  drag.pointerY = event.clientY;
  if (!drag.started && (drag.tea || !targeting) && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 8) {
    clearTimeout(drag.timer);
    drag.started = true;
    if (drag.tea) {
      drag.ghost = element('div', 'drag-ghost tea-ghost');
      drag.ghost.setAttribute('aria-hidden', 'true');
      drag.ghost.append($('pot').querySelector('.cay-pot').cloneNode(true));
      root.append(drag.ghost);
      drag.offsetX = 22;
      drag.offsetY = 27;
      moveGhost(drag);
      markGestureTarget(drag);
      return;
    }
    if (!selection.includes(drag.id)) selection = [drag.id];
    const tiles = [...state.rack, ...state.board.flatMap(set => set.tiles)];
    drag.ghost = element('div', 'drag-ghost');
    drag.ghost.setAttribute('aria-hidden', 'true');
    const originalTiles = selection.map(id => root.querySelector('[data-tile="' + id + '"]'));
    const grabbedIndex = selection.indexOf(drag.id);
    // Match the source tiles' actual width and keep the grabbed tile under the pointer.
    const gap = 4;
    const sizes = originalTiles.map(node => node.getBoundingClientRect());
    drag.offsetX += sizes.slice(0, grabbedIndex).reduce((sum, size) => sum + size.width + gap, 0);
    selection.forEach((id, index) => {
      const tile = tileNode(tiles.find(tile => tile.id === id), false);
      tile.style.width = sizes[index].width + 'px';
      tile.style.height = sizes[index].height + 'px';
      tile.style.minHeight = '0';
      drag.ghost.append(tile);
    });
    drag.ghost.querySelectorAll('.is-drag-source').forEach(node => node.classList.remove('is-drag-source'));
    root.append(drag.ghost);
    root.querySelectorAll('button[data-tile]').forEach(node => {
      const id = node.dataset.tile;
      node.classList.toggle('is-drag-source', selection.includes(id) || Boolean(pendingDrop?.ids.includes(id)));
    });
    syncSelection();
    if (event.type === 'pointermove') action('lift', { ids: selection });
  }
  if (drag.started) {
    moveGhost(drag);
    markGestureTarget(drag);
  }
}
root.addEventListener('pointermove', trackGesture);
root.addEventListener('pointerup', event => {
  if (!gesture || gesture.pointer !== event.pointerId) return;
  trackGesture(event);
  const { id, started, held, ghost, tea } = gesture;
  if (tea) {
    const recipient = started ? cupAt(event.clientX, event.clientY) : null;
    cancelGesture(false);
    if (recipient) action('pour', { recipient });
    return;
  }
  const drop = started ? dropTarget(event.clientX, event.clientY) : null;
  if (drop) {
    const rects = [...ghost.children].map(node => [node.dataset.piece, node.getBoundingClientRect()]);
    // Keep the lifted tiles at the release point until the authoritative update arrives.
    const ids = [...selection];
    const turn = state.turn;
    cancelGesture(false, true);
    selection = [];
    targeting = false;
    syncSelection();
    submitDrop(drop, ids, ghost, rects, turn);
  } else {
    const rects = started ? [...ghost.children].map(node => [node.dataset.piece, node.getBoundingClientRect()]) : [];
    cancelGesture();
    if (!started && !held) choose(id);
    if (started && !reducedMotion.matches) {
      for (const [piece, from] of rects) {
        const node = root.querySelector('button[data-piece="' + piece + '"]');
        if (node) {
          const to = node.getBoundingClientRect();
          settle(node, from.left - to.left, from.top - to.top);
        }
      }
    }
  }
});
root.addEventListener('pointercancel', () => cancelGesture());
root.addEventListener('lostpointercapture', () => cancelGesture());
root.addEventListener('contextmenu', event => { if (event.target.closest('[data-tile]')) event.preventDefault(); });
root.addEventListener('click', event => {
  const tile = event.target.closest('button[data-tile]');
  if (tile && event.detail === 0) choose(tile.dataset.tile);
  const sort = event.target.closest('[data-sort]');
  if (sort && !busy && !gesture && sorting !== sort.dataset.sort) {
    sorting = sort.dataset.sort;
    root.querySelectorAll('[data-sort]').forEach(button => button.setAttribute('aria-pressed', button === sort));
    render({ sortingRack: true, playersChanged: false });
  }
});
function clearSelection() {
  selection = [];
  targeting = false;
  action('lift', { ids: [] });
  render();
}
root.addEventListener('keydown', event => { if (event.key === 'Escape' && selection.length) clearSelection(); });
$('board').addEventListener('keydown', event => {
  if (event.target === $('board') && event.key === 'Enter' && state?.status && selection.length) {
    event.preventDefault();
    place();
  }
});
$('target').onclick = () => {
  targeting = !targeting;
  render();
  if (targeting) $('board').querySelector('button')?.focus();
};
$('start').onclick = $('rematch').onclick = () => action('start');
$('commit').onclick = () => action('commit');
$('undo').onclick = () => action('undo');
$('draw').onclick = () => {
  if (!state.canUndo || confirm('Return the tiles you moved, then ' + (state.pool ? 'draw and end your turn?' : 'pass?'))) action('draw');
};
$('invite').onclick = () => $('invite').select();

try {
  const saved = JSON.parse(sessionStorage.getItem('cay-seat'));
  if (saved && (!invited || saved.code === invited.toUpperCase())) connect(saved);
} catch { sessionStorage.removeItem('cay-seat'); }
