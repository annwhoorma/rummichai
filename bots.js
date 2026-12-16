import { scoreSet } from './rules.js';

function rackSets(rack, tiles) {
  const candidates = [];
  for (let first = 0; first < rack.length - 2; first++) {
    for (let second = first + 1; second < rack.length - 1; second++) {
      for (let third = second + 1; third < rack.length; third++) {
        const ids = [rack[first], rack[second], rack[third]];
        const points = scoreSet(ids, tiles);
        if (points !== null) candidates.push({ ids, points });
      }
    }
  }
  return candidates.sort((a, b) => b.points - a.points);
}

export function planBotTurn(room, player) {
  const { board, tiles } = room;
  const rack = [...player.rack];
  const candidates = rackSets(rack, tiles);
  if (!player.opened) {
    // Take a high-scoring set first, then try compatible sets for the opening.
    const distinct = new Set();
    for (const first of candidates) {
      const signature = first.ids.map(id => {
        const { color, value } = tiles.get(id);
        return color + value;
      }).sort().join();
      if (distinct.has(signature)) continue;
      distinct.add(signature);
      const used = new Set(first.ids);
      const moves = [{ ids: first.ids }];
      let points = first.points;
      for (const next of candidates) {
        if (points >= 30) break;
        if (next.ids.some(id => used.has(id))) continue;
        moves.push({ ids: next.ids });
        next.ids.forEach(id => used.add(id));
        points += next.points;
      }
      if (points >= 30) return moves;
    }
    return [];
  }
  const moves = [];
  const available = new Set(rack);
  for (const candidate of candidates) {
    if (candidate.ids.some(id => !available.has(id))) continue;
    moves.push({ ids: candidate.ids });
    candidate.ids.forEach(id => available.delete(id));
    if (moves.length === 2) return moves;
  }
  for (const set of board) {
    const ids = [...set.ids];
    const added = [];
    for (const id of available) {
      if (scoreSet([...ids, id], tiles) === null) continue;
      ids.push(id);
      added.push(id);
      available.delete(id);
    }
    if (added.length) moves.push({ target: set.key, ids: added });
    if (moves.length === 3) break;
  }
  return moves;
}
