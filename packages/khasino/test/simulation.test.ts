/** Full games played by random agents with seeded RNGs. */
import { describe, expect, it } from 'vitest';
import { createSeededRng, randomInt, type Rng } from '@take2/engine';
import { applyMove, candidatePlays, createGame, getPlayerView, playersToAct, type KhasinoState, type Move } from '../src';

const MAX_MOVES = 5_000;

/** Careful agents never build, pick or gather, and only make plays the timer would make. */
function chooseMove(s: KhasinoState, agent: Rng, careful: boolean): Move {
  const ids = s.players.map((p) => p.id);
  const anyone = () => ids[randomInt(agent, ids.length)]!;
  if (agent.next() < 0.0005) return { type: 'forfeit', player: anyone(), reason: 'left' };
  if (agent.next() < (careful ? 0.002 : 0.03)) return { type: 'callStraight', player: anyone() };
  if (s.phase === 'lastCall') return { type: 'close' };
  const [actor] = playersToAct(s);
  if (!actor) throw new Error(`Nobody to act in ${s.phase}`);
  if (s.phase === 'cut') {
    const r = agent.next();
    return { type: r < 0.3 ? 'cutTake' : r < 0.6 ? 'cutBase' : r < 0.95 ? 'cutDone' : 'timeout', player: actor };
  }
  if (s.phase === 'leaveIt') return { type: agent.next() < 0.5 ? 'leaveIt' : 'letCapture', player: actor };

  const r = careful ? 1 : agent.next();
  if (r < 0.1) {
    // Take a top card towards a build or a loose card.
    const from = s.players.filter((p) => p.id !== actor && p.captured.length > 0);
    const targets = [...s.builds.map((b) => b.id), ...s.loose.map((c) => c.id)];
    if (from.length > 0 && targets.length > 0) {
      return { type: 'pick', player: actor, from: from[randomInt(agent, from.length)]!.id, target: targets[randomInt(agent, targets.length)]! };
    }
  } else if (r < 0.15 && s.loose.length > 0) {
    const card = s.loose[randomInt(agent, s.loose.length)]!.id;
    const targets = [...s.builds.map((b) => b.id), ...s.loose.map((c) => c.id)];
    return { type: 'gather', player: actor, cardId: card, target: targets[randomInt(agent, targets.length)]! };
  } else if (r < 0.2) {
    return { type: 'timeout', player: actor };
  }
  const c = candidatePlays(s, actor, agent);
  const all = careful ? [...c.safeFreePlays, ...c.adds, ...c.captures] : [...c.freePlays, ...c.adds, ...c.captures, ...c.others];
  if (all.length === 0) return { type: 'timeout', player: actor };
  return all[randomInt(agent, all.length)]!;
}

function cardsInPlay(s: KhasinoState): string[] {
  return [
    ...s.stock,
    ...s.loose,
    ...s.builds.flatMap((b) => [...b.groups.flat(), ...b.open]),
    ...s.players.flatMap((p) => [...p.hand, ...p.captured]),
    ...(s.pending ? [s.pending.card, ...s.pending.looseGroups.flat()] : []),
  ].map((c) => c.id);
}

function simulate(players: number, seed: number) {
  const agent = createSeededRng(seed);
  const rng = createSeededRng(seed ^ 0x9e3779b9);
  let s = createGame(Array.from({ length: players }, (_, i) => `p${i + 1}`), rng);
  let moves = 0;
  while (s.phase !== 'gameOver') {
    if (moves++ > MAX_MOVES) throw new Error(`Game did not finish (players=${players}, seed=${seed})`);
    const r = applyMove(s, chooseMove(s, agent, seed % 2 === 0), rng);
    if (!r.ok) continue; // random agents try plenty of moves that are refused
    s = r.state;
    const ids = cardsInPlay(s);
    expect(ids).toHaveLength(40);
    expect(new Set(ids).size).toBe(40);
    const viewer = s.players[moves % players]!;
    expect(getPlayerView(s, viewer.id).hand).toEqual(viewer.hand);
  }
  const result = s.result!;
  const everyone = s.players.map((p) => p.id);
  expect([...result.winners, ...result.losers].every((id) => everyone.includes(id))).toBe(true);
  expect(result.winners.some((id) => result.losers.includes(id))).toBe(false);
  if (result.reason === 'points') expect(s.loose).toEqual([]);
  return { moves, result };
}

describe('Simulated games', () => {
  for (const players of [2, 3, 4]) {
    it(`always finish with every card accounted for (${players} players, 150 seeds)`, () => {
      const reasons = new Set<string>();
      for (let seed = 1; seed <= 150; seed++) reasons.add(simulate(players, seed * 7919 + players).result.reason);
      expect(reasons).toContain('points');
      expect(reasons).toContain('straight');
    }, 60_000);
  }

  it('are deterministic for a given seed', () => {
    expect(simulate(4, 42)).toEqual(simulate(4, 42));
  });
});
