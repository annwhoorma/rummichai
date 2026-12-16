import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { planBotTurn } from './bots.js';
import { dealTiles, orderSet, scoreSet, splitRun, turnStatus } from './rules.js';

const rooms = new Map();
const port = Number(process.env.PORT ?? 4173);
const botNames = ['Maya', 'Deniz', 'Jo'];
const timerChoices = [0, 30, 60, 90, 120];
const files = new Map([['/', ['index.html', 'text/html']], ['/game.js', ['game.js', 'text/javascript']],
  ['/fields.js', ['fields.js', 'text/javascript']], ['/style.css', ['style.css', 'text/css']]]);
const assets = new Map(await Promise.all([...files].map(async ([route, [file, type]]) =>
  [route, [await readFile(new URL('./public/' + file, import.meta.url)), type]])));
const assert = (condition, message) => { if (!condition) throw new Error(message); };

function snapshot(room, player) {
  const current = room.players[room.active];
  return {
    code: room.code, phase: room.phase, limit: room.limit, capacity: room.capacity, you: player.id,
    host: room.players[0].id, active: current.id, deadline: room.deadline, turn: room.turn,
    players: room.players.map(({ id, name, rack, tea, total, opened, bot }) =>
      ({ id, name, count: rack.length, connected: bot || [...room.clients.values()].includes(id), tea, total, opened, bot })),
    returnable: room.phase === "playing" && player === current ? room.base.rack : [],
    board: room.board.map(set => ({ key: set.key, tiles: set.ids.map(id => room.tiles.get(id)),
      invalid: scoreSet(set.ids, room.tiles) === null,
      draft: room.phase === 'playing' && !room.base.board.some(old => old.key === set.key && old.ids.join() === set.ids.join()) })),
    rack: player.rack.map(id => room.tiles.get(id)), pool: room.pool.length, last: room.last,
    message: room.message, teaNote: room.teaNote, held: room.held, results: room.results,
    status: room.phase === 'playing' && player === current ? turnStatus(room) : null,
    canUndo: player === current && !!room.history.length, revision: room.revision
  };
}

function publish(room) {
  for (const [response, id] of room.clients) {
    const player = room.players.find(seat => seat.id === id);
    response.write('data: ' + JSON.stringify(snapshot(room, player)) + '\n\n');
  }
}

function beginTurn(room) {
  clearTimeout(room.timer);
  clearTimeout(room.botTimer);
  room.turn++;
  room.held = [];
  room.history = [];
  room.base = structuredClone({ board: room.board, rack: room.players[room.active].rack });
  room.deadline = room.limit ? Date.now() + room.limit * 1000 : 0;
  if (room.deadline) {
    room.timer = setTimeout(() => {
      draw(room, true);
      publish(room);
    }, room.limit * 1000);
  }
  const player = room.players[room.active];
  if (player.bot) scheduleBot(room, player);
}

function scheduleBot(room, player) {
  const turn = room.turn;
  let moves;
  function playStep() {
    if (room.phase !== 'playing' || room.turn !== turn || room.players[room.active] !== player) return;
    if (room.deadline && Date.now() >= room.deadline) {
      draw(room, true);
    } else {
      moves ??= planBotTurn(room, player);
      const move = moves.shift();
      if (move) {
        place(room, player, move);
        room.botTimer = setTimeout(playStep, randomInt(450, 900));
      } else if (turnStatus(room).ready) {
        act(room, player, { type: 'commit', turn, revision: room.revision });
      } else {
        draw(room);
      }
    }
    publish(room);
  }
  room.botTimer = setTimeout(playStep, randomInt(850, 1750));
}

function startRound(room) {
  const all = dealTiles();
  room.tiles = new Map(all.map(tile => [tile.id, tile]));
  room.pool = all.map(tile => tile.id);
  room.players.forEach(player => {
    player.rack = room.pool.splice(0, 14);
    player.opened = false;
  });
  room.active = randomInt(room.players.length);
  room.board = [];
  room.last = null;
  room.results = null;
  room.emptyTurns = 0;
  room.phase = 'playing';
  room.message = '';
  room.revision++;
  beginTurn(room);
}

function finish(room, emptied) {
  clearTimeout(room.timer);
  clearTimeout(room.botTimer);
  room.deadline = 0;
  room.phase = 'finished';
  const values = room.players.map(player => player.rack.reduce((sum, id) => sum + (room.tiles.get(id).value || 30), 0));
  const lowest = Math.min(...values);
  const winners = room.players.filter((player, index) => emptied ? player === emptied : values[index] === lowest);
  const gain = values.reduce((sum, value, index) => sum + (winners.includes(room.players[index]) ? 0 : value - lowest), 0);
  room.results = room.players.map((player, index) => {
    const won = winners.includes(player);
    const points = won ? Math.floor(gain / winners.length) + Number(winners.indexOf(player) < gain % winners.length) : lowest - values[index];
    player.total += points;
    return { id: player.id, name: player.name, points, won };
  });
  room.message = winners.map(player => player.name).join(' & ') + (winners.length > 1 ? ' share the win.' : ' wins the round.');
  room.held = [];
  room.history = [];
}

function advance(room, played, poolWasEmpty) {
  room.revision++;
  room.emptyTurns = poolWasEmpty && !played ? room.emptyTurns + 1 : 0;
  if (room.emptyTurns >= room.players.length) return finish(room);
  room.active = (room.active + 1) % room.players.length;
  beginTurn(room);
}

function draw(room, timedOut = false) {
  const player = room.players[room.active];
  const empty = room.pool.length === 0;
  room.board = room.base.board;
  player.rack = room.base.rack;
  if (!empty) player.rack.push(room.pool.pop());
  room.message = player.name + (timedOut ? ' ran out of time' : '') + (empty ? (timedOut ? ' and passed.' : ' passed.') : (timedOut ? ' and drew a tile.' : ' drew a tile.'));
  advance(room, false, empty);
}

function place(room, player, action) {
  const { ids, target, before } = action;
  assert(Array.isArray(ids) && ids.length > 0 && ids.length <= 106 && new Set(ids).size === ids.length, 'Select tiles to move.');
  const editable = room.board.filter(set => player.opened || !room.base.board.some(old => old.key === set.key));
  const available = new Set([...player.rack, ...editable.flatMap(set => set.ids)]);
  assert(ids.every(id => available.has(id)), 'Those tiles are unavailable.');
  const destination = editable.find(set => set.key === target);
  assert(!target || destination, 'Choose an editable set.');
  assert(!destination || ids.some(id => !destination.ids.includes(id)), 'Choose another set for these tiles.');
  const split = destination && ids.length === 1 ? splitRun(destination.ids, ids[0], room.tiles) : null;
  room.history.push(structuredClone({ board: room.board, rack: player.rack }));
  player.rack = player.rack.filter(id => !ids.includes(id));
  room.board = room.board.flatMap(set => {
    if (set === destination && split) {
      return [{ ...set, ids: split[0] }, { key: randomUUID(), ids: split[1] }];
    }
    const remaining = set === destination
      ? orderSet([...new Set([...set.ids, ...ids])], room.tiles)
      : set.ids.filter(id => !ids.includes(id));
    return remaining.length ? [{ ...set, ids: remaining }] : [];
  });
  if (!destination) {
    const index = room.board.findIndex(set => set.key === before);
    room.board.splice(index < 0 ? room.board.length : index, 0, { key: randomUUID(), ids: orderSet(ids, room.tiles) });
  }
  room.revision++;
  room.held = [];
  room.message = '';
}

function returnToRack(room, player, ids) {
  assert(Array.isArray(ids) && ids.length && new Set(ids).size === ids.length, 'Select tiles to return.');
  const staged = new Set(room.board.flatMap(set => set.ids));
  assert(ids.every(id => room.base.rack.includes(id) && staged.has(id)), 'Only tiles from your rack this turn can go back.');
  room.history.push(structuredClone({ board: room.board, rack: player.rack }));
  const returning = new Set(ids);
  room.board = room.board.map(set => ({ ...set, ids: set.ids.filter(id => !returning.has(id)) }))
    .filter(set => set.ids.length);
  player.rack.push(...ids);
  room.held = [];
  room.message = '';
  room.revision++;
}

function act(room, player, action) {
  const type = action.type;
  if (type === 'sip' || type === 'pour') {
    const recipient = type === 'sip' ? player : room.players.find(seat => seat.id === action.recipient);
    assert(recipient, 'Choose a player.');
    const level = type === 'sip' ? Math.max(0, player.tea - 25) : 100;
    if (level !== recipient.tea) {
      recipient.tea = level;
      room.teaNote = { id: randomUUID(), recipient: recipient.id, actor: player.name, actorId: player.id, type, at: Date.now(),
        text: type === 'sip' ? player.name + ' sipped their tea.' : player.name + ' poured tea for ' + (recipient === player ? 'themself' : recipient.name) + '.' };
    }
    return;
  }
  if (type === 'start') {
    assert(player === room.players[0], 'Only the host can start the round.');
    const minimumSeats = room.capacity === 1 ? 1 : 2;
    assert(room.phase !== 'playing' && room.players.length >= minimumSeats, 'The round is already playing or needs another player.');
    return startRound(room);
  }
  assert(room.phase === 'playing' && room.players[room.active] === player &&
    room.turn === action.turn, 'This turn has ended.');
  if (room.deadline && Date.now() >= room.deadline) {
    draw(room, true);
    publish(room);
    throw new Error('Time is up.');
  }
  assert(room.revision === action.revision, 'The table changed. Try again.');
  switch (type) {
    case 'lift': {
      const publicIds = new Set(room.board.filter(set => player.opened || !room.base.board.some(old => old.key === set.key)).flatMap(set => set.ids));
      room.held = Array.isArray(action.ids) ? action.ids.filter(id => publicIds.has(id)) : [];
      break;
    }
    case 'place':
      place(room, player, action);
      break;
    case 'return':
      returnToRack(room, player, action.ids);
      break;
    case 'undo': {
      const previous = room.history.pop();
      assert(previous, 'There is nothing to undo.');
      room.board = previous.board;
      player.rack = previous.rack;
      room.held = [];
      room.revision++;
      room.message = player.name + ' undid a move.';
      break;
    }
    case 'draw':
      draw(room);
      break;
    case 'commit': {
      assert(turnStatus(room).ready, 'Finish the sets before ending the turn.');
      player.opened = true;
      const keys = room.board.filter(set => !room.base.board.some(old => old.key === set.key && old.ids.join() === set.ids.join())).map(set => set.key);
      const played = room.base.rack.length - player.rack.length;
      room.last = { name: player.name, keys };
      room.message = played ? '' : player.name + ' rearranged the table.';
      if (!player.rack.length) { room.revision++; return finish(room, player); }
      advance(room, played, !room.pool.length);
      break;
    }
    default:
      throw new Error('Unknown action.');
  }
}

function json(response, data, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));
}

async function body(request) {
  let payload = '';
  for await (const chunk of request) {
    payload += chunk;
    assert(payload.length <= 16384, 'Request is too large.');
  }
  return JSON.parse(payload || '{}');
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  try {
    const asset = assets.get(url.pathname);
    if (request.method === 'GET' && asset) {
      response.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8', 'Cache-Control': 'no-cache',
        'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }).end(asset[0]);
      return;
    }
    if (request.method === 'POST' && ['/create', '/join'].includes(url.pathname)) {
      const data = await body(request);
      const name = typeof data.name === 'string' ? data.name.trim().slice(0, 24) : '';
      assert(name, 'Enter your name.');
      let room = rooms.get(String(data.code).toUpperCase());
      if (url.pathname === '/create') {
        assert(rooms.size < 100, 'This host has reached its room limit.');
        const capacity = Number(data.capacity);
        const limit = Number(data.limit);
        assert([1, 2, 3, 4].includes(capacity) && timerChoices.includes(limit), 'Choose valid room settings.');
        let code;
        do { code = randomBytes(3).toString('hex').toUpperCase(); } while (rooms.has(code));
        room = { code, capacity, limit, phase: 'lobby', players: [], board: [], pool: [], clients: new Map(),
          active: 0, turn: 0, revision: 0, history: [], held: [], message: '', teaNote: null, deadline: 0 };
        rooms.set(code, room);
      }
      assert(room, 'Room not found.');
      assert(room.phase === 'lobby' && room.players.length < room.capacity, 'This room is full or already playing.');
      const player = { id: randomUUID(), token: randomUUID(), name, rack: [], total: 0, opened: false, tea: 75 };
      room.players.push(player);
      if (url.pathname === '/create' && data.opponents === 'bots') {
        room.players.push(...botNames.slice(0, room.capacity - 1).map(botName => ({
          id: randomUUID(), name: botName === name ? botName + ' (bot)' : botName,
          rack: [], total: 0, opened: false, tea: 75, bot: true
        })));
      }
      publish(room);
      json(response, { code: room.code, token: player.token, state: snapshot(room, player) });
      return;
    }
    const room = rooms.get(url.searchParams.get('code'));
    const token = request.headers.authorization?.replace(/^Bearer /, '') ?? url.searchParams.get('token');
    const player = room?.players.find(seat => !seat.bot && seat.token === token);
    if (!player) return json(response, { error: 'This seat is unavailable. Join or create a room.' }, 404);
    if (request.method === 'GET' && url.pathname === '/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
      room.clients.set(response, player.id);
      publish(room);
      const keepAlive = setInterval(() => response.write(': keepalive\n\n'), 15000);
      response.on('close', () => { clearInterval(keepAlive); room.clients.delete(response); publish(room); });
      return;
    }
    if (request.method === 'POST' && url.pathname === '/action') {
      act(room, player, await body(request));
      publish(room);
      return json(response, { state: snapshot(room, player) });
    }
    json(response, { error: 'Page not found.' }, 404);
  } catch (error) {
    if (!response.headersSent) json(response, { error: error.message }, 400);
    else response.end();
  }
});

server.listen(port, '0.0.0.0', () => {
  console.log('Local  http://localhost:' + port);
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (!address.internal && address.family === 'IPv4') console.log('LAN    http://' + address.address + ':' + port);
    }
  }
});
