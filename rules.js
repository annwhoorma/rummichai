import { randomInt } from 'node:crypto';

export function dealTiles() {
  const tiles = ['ink', 'red', 'blue', 'gold'].flatMap(color =>
    Array.from({ length: 26 }, (_, index) => ({ id: color + index, color, value: index % 13 + 1 }))
  );
  for (let index = 0; index < 2; index++) tiles.push({ id: 'joker' + index, color: 'joker', value: 0 });
  for (let index = tiles.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [tiles[index], tiles[other]] = [tiles[other], tiles[index]];
  }
  return tiles;
}

export function scoreSet(ids, tiles) {
  if (ids.length < 3 || ids.length > 13) return null;
  const natural = ids.map(id => tiles.get(id)).filter(tile => tile.value);
  const number = natural[0].value;
  if (ids.length <= 4 && natural.every(tile => tile.value === number) &&
      new Set(natural.map(tile => tile.color)).size === natural.length) {
    return number * ids.length;
  }
  if (!natural.every(tile => tile.color === natural[0].color)) return null;
  const values = natural.map(tile => tile.value);
  if (new Set(values).size !== values.length) return null;
  const start = Math.min(Math.min(...values), 14 - ids.length);
  const end = start + ids.length - 1;
  return Math.max(...values) <= end ? (start + end) * ids.length / 2 : null;
}

export function orderSet(ids, tiles) {
  const natural = ids.filter(id => tiles.get(id).value).sort((a, b) => tiles.get(a).value - tiles.get(b).value);
  if (scoreSet(ids, tiles) === null || natural.every(id => tiles.get(id).value === tiles.get(natural[0]).value) &&
      new Set(natural.map(id => tiles.get(id).color)).size === natural.length && ids.length <= 4) return ids;
  const jokers = ids.filter(id => !tiles.get(id).value);
  const start = Math.min(tiles.get(natural[0]).value, 14 - ids.length);
  return Array.from({ length: ids.length }, (_, index) =>
    natural.find(id => tiles.get(id).value === start + index) ?? jokers.shift()
  );
}

// Keep the existing matching tile on the left and start the right run with the new copy.
export function splitRun(run, incoming, tiles) {
  if (run.length < 3 || run.includes(incoming)) return null;
  const tile = tiles.get(incoming);
  if (!tile?.value) return null;
  const values = run.map(id => tiles.get(id));
  const first = values.findIndex(value => value.value);
  const start = values[first].value - first;
  if (start < 1 || start + run.length > 14 ||
      !values.every((value, index) => !value.value || (value.color === tile.color && value.value === start + index))) return null;
  const pivot = values.findIndex(value => value.color === tile.color && value.value === tile.value);
  if (pivot < 0) return null;
  return [run.slice(0, pivot + 1), [incoming, ...run.slice(pivot + 1)]];
}

export function turnStatus(room) {
  const scores = room.board.map(set => scoreSet(set.ids, room.tiles));
  const opening = !room.players[room.active].opened;
  const points = room.board.reduce((sum, set, index) =>
    sum + (room.base.board.some(old => old.key === set.key) ? 0 : scores[index] ?? 0), 0);
  const signature = board => board.map(set => [...set.ids].sort().join(',')).sort().join('|');
  const changed = signature(room.board) !== signature(room.base.board);
  const invalid = scores.filter(score => score === null).length;
  return { opening, points, invalid, ready: changed && !invalid && (!opening || points >= 30) };
}
