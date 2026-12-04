import { describe, expect, it } from 'vitest';
import { cardFromId, createSeededRng } from '@take2/engine';
import { freshProgress, modeFor, type KhasinoState } from '@take2/khasino';
import { DEFAULT_KHASINO_TIMINGS, KhasinoTable, khasinoTimingsFromEnv, parseKhasinoMove } from '../src/khasino-table';
import type { KhasinoServerMessages } from '../src/protocol';
import { MISSED_TURNS_LIMIT, type Outbox } from '../src/table';
import { FakeClock } from './clock';

const T = DEFAULT_KHASINO_TIMINGS;
type M = KhasinoServerMessages;

function setup(seed = 1) {
  const clock = new FakeClock();
  const sent: { to: string; type: keyof M; message: unknown }[] = [];
  const outbox: Outbox<M> = { send: (to, type, message) => void sent.push({ to, type, message }) };
  const table = new KhasinoTable({ code: 'ABCDE', rng: createSeededRng(seed), scheduler: clock, outbox });
  const last = <K extends keyof M>(to: string, type: K) => sent.filter((m) => m.to === to && m.type === type).at(-1)?.message as M[K] | undefined;
  const rejected = (to: string) => last(to, 'rejected')?.code;
  const game = (to = 'a') => last(to, 'table')!.game!;
  return { clock, sent, table, last, rejected, game };
}

function seated(players = ['a', 'b', 'c']) {
  const t = setup();
  for (const id of players) t.table.join(id, id.toUpperCase());
  return t;
}

/** A position in play. `a` to move unless `turn` says otherwise. */
function position(spec: {
  hands: Record<string, string[]>;
  loose?: string[];
  builds?: { owner: string; groups: string[][] }[];
  captured?: Record<string, string[]>;
  turn?: string;
}) {
  const ids = Object.keys(spec.hands);
  const t = seated(ids);
  const val = (id: string) => (id.startsWith('A') ? 1 : Number(id.slice(0, -1)));
  const s: KhasinoState = {
    mode: modeFor(ids.length),
    players: ids.map((id) => ({ id, hand: spec.hands[id]!.map(cardFromId), captured: (spec.captured?.[id] ?? []).map(cardFromId), status: 'playing' })),
    shuffler: ids[ids.length - 1]!,
    cutter: ids[0]!,
    phase: 'play',
    round: 2,
    stock: [],
    loose: (spec.loose ?? []).map(cardFromId),
    builds: (spec.builds ?? []).map((b, i) => ({
      id: `b${i + 1}`,
      value: b.groups[0]!.reduce((n, id) => n + val(id), 0),
      groups: b.groups.map((g) => g.map(cardFromId)),
      open: [],
      owner: b.owner,
      mustCapture: false,
    })),
    nextBuildId: (spec.builds?.length ?? 0) + 1,
    turn: spec.turn ?? ids[0]!,
    progress: null,
    pending: null,
    lastTurn: null,
    lastCapturer: null,
    cut: { taken: 0, base: 0 },
    result: null,
  };
  s.progress = freshProgress(s);
  t.table.loadState(s);
  return t;
}

describe('Khasino table', () => {
  it('starts with the cut: only the cutter acts, and nobody sees anyone else\'s cards', () => {
    const t = seated();
    t.table.start('a');
    const snap = t.last('b', 'table')!;
    expect(snap.status).toBe('playing');
    const g = snap.game!;
    expect(g.phase).toBe('cut');
    expect(g.toAct).toEqual([g.cutter]);
    expect(snap.deadlineKind).toBe('turn');
    expect(snap.deadline).toBe(t.clock.now() + T.turnMs);
    const cutter = g.cutter;
    t.table.move(cutter, { type: 'cutTake' });
    const other = ['a', 'b', 'c'].find((id) => id !== cutter)!;
    expect(t.game(other).hand).toEqual([]);
    expect(t.game(cutter).hand).toHaveLength(1);
  });

  it('seats at most 4', () => {
    const t = seated(['a', 'b', 'c', 'd']);
    expect(t.table.join('e', 'E')).toMatchObject({ code: 'TABLE_FULL', reason: 'This table is full (4 players).' });
  });

  it('the turn timer counts idleness: every move by the player to act starts it again', () => {
    const t = position({ hands: { a: ['9C', '4H'], b: ['8C', '3C'], c: ['9D', '4S'] }, loose: ['2S', '3D'], builds: [{ owner: 'a', groups: [['9S']] }] });
    t.clock.advance(T.turnMs - 1_000);
    t.table.move('a', { type: 'gather', cardId: '2S', target: 'b1' });
    expect(t.last('a', 'table')!.deadline).toBe(t.clock.now() + T.turnMs);
    t.clock.advance(T.turnMs - 1_000);
    expect(t.game().turn).toBe('a'); // not timed out: they acted 39 s ago
    t.table.move('a', { type: 'play', cardId: '4H', action: { kind: 'add', target: 'b1', loose: ['3D'] } });
    expect(t.game().turn).toBe('b');
  });

  it("other players' calls do not stretch the time of the player to act", () => {
    const t = position({ hands: { a: ['9C', '4H'], b: ['8C', '3C'], c: ['9D', '4S'] }, loose: ['4D'] });
    t.clock.advance(10_000);
    t.table.move('b', { type: 'callStraight' }); // nothing to call: refused
    expect(t.rejected('b')).toBe('NO_STRAIGHT');
    t.clock.advance(T.turnMs - 10_000);
    expect(t.game().turn).toBe('b'); // the timer played for a
  });

  it('when time runs out the timer plays, and the third time in a row loses the game', () => {
    const hands = { a: ['3H', '4H', '5H', '6H'], b: ['3C', '4C', '5C', '6C', '7C'], c: ['3D', '4D', '5D', '6D', '7D'] };
    const t = position({ hands });
    t.clock.advance(T.turnMs);
    expect(t.game().hand).toHaveLength(3);
    for (let i = 1; i < MISSED_TURNS_LIMIT; i++) {
      t.clock.advance(2 * T.turnMs); // b and c time out too, but a reaches the limit first
      t.clock.advance(T.turnMs);
    }
    const snap = t.last('b', 'table')!;
    expect(snap.status).toBe('finished');
    expect(snap.game!.result).toMatchObject({ reason: 'forfeit', losers: ['a'] });
  });

  it('acting in any way resets the missed-turn count', () => {
    const hands = { a: ['3H', '4H', '5H', '6H'], b: ['3C', '4C', '5C', '6C', '7C'], c: ['3D', '4D', '5D', '6D', '7D'] };
    const t = position({ hands });
    for (let round = 0; round < 3; round++) {
      t.clock.advance(T.turnMs); // a times out
      t.table.move('b', { type: 'play', cardId: t.game('b').hand[0]!.id, action: { kind: 'freePlay' } });
      t.table.move('c', { type: 'play', cardId: t.game('c').hand[0]!.id, action: { kind: 'freePlay' } });
      if (round === 1) t.table.move('a', { type: 'undo' }); // any accepted move counts
    }
    expect(t.last('a', 'table')!.status).toBe('playing');
  });

  it('a disconnected player gets less time', () => {
    const t = position({ hands: { a: ['3H', '4H'], b: ['3C', '4C'], c: ['3D', '4D'] } });
    t.table.setConnected('a', false);
    t.clock.advance(T.disconnectedTurnMs);
    expect(t.game('b').turn).toBe('b');
  });

  it('4 hands: the owner has 5 seconds to tap "Leave it", then the capture stands', () => {
    const spec = {
      hands: { a: ['8H', '2C'], b: ['3C'], c: ['9D'], d: ['7D'] },
      builds: [{ owner: 'c', groups: [['5S', '3S']] }],
    };
    const t = position(spec);
    t.table.move('a', { type: 'play', cardId: '8H', action: { kind: 'capture', target: 'b1', loose: [] } });
    const snap = t.last('c', 'table')!;
    expect(snap.game!.phase).toBe('leaveIt');
    expect(snap.deadlineKind).toBe('leaveIt');
    expect(snap.deadline).toBe(t.clock.now() + T.leaveItMs);
    t.clock.advance(T.leaveItMs);
    expect(t.game('c').players.find((p) => p.id === 'a')!.capturedCount).toBe(3);
    expect(t.game('c').turn).toBe('b');

    const left = position(spec);
    left.table.move('a', { type: 'play', cardId: '8H', action: { kind: 'capture', target: 'b1', loose: [] } });
    left.table.move('c', { type: 'leaveIt' });
    expect(left.game('c').builds[0]!.locked).toBe(true);
  });

  it('after the last card, straights can be called for a few seconds, then the game is scored', () => {
    const t = position({ hands: { a: ['5H'], b: [], c: [] }, loose: ['5S'] });
    t.table.move('a', { type: 'play', cardId: '5H', action: { kind: 'freePlay' } });
    expect(t.last('b', 'table')!.deadlineKind).toBe('lastCall');
    t.table.move('b', { type: 'callStraight' });
    expect(t.game('b').result).toMatchObject({ reason: 'straight', losers: ['a'], straight: { kind: 'freePlayCouldCapture', calledBy: 'b' } });

    const quiet = position({ hands: { a: ['9H'], b: [], c: [] }, captured: { b: ['AS'] } });
    quiet.table.move('a', { type: 'play', cardId: '9H', action: { kind: 'freePlay' } });
    quiet.clock.advance(T.lastCallMs);
    expect(quiet.game('b').result).toMatchObject({ reason: 'points', winners: ['b'] });
  });

  it('counts wins, and the winner shuffles the next game', () => {
    const t = position({ hands: { a: ['9H'], b: [], c: [] }, captured: { b: ['AS'] } });
    t.table.move('a', { type: 'play', cardId: '9H', action: { kind: 'freePlay' } });
    t.clock.advance(T.lastCallMs);
    expect(t.last('a', 'table')!.wins).toEqual({ b: 1 });
    t.table.start('a');
    const g = t.game();
    expect(g.shuffler).toBe('b');
    expect(g.cutter).toBe('c');
  });

  it('after a game nobody wins, the same player shuffles again', () => {
    const t = position({ hands: { a: ['9H'], b: [], c: [] } });
    t.table.move('a', { type: 'play', cardId: '9H', action: { kind: 'freePlay' } });
    t.clock.advance(T.lastCallMs);
    expect(t.game().result!.winners).toEqual([]);
    t.table.start('a');
    expect(t.game().shuffler).toBe('c');
  });

  it('choosing to leave mid-game loses it, for the partner too in 4 hands', () => {
    const t = position({ hands: { a: ['3H'], b: ['4H'], c: ['5H'], d: ['6H'] } });
    t.table.leave('b', true);
    expect(t.game('a').result).toMatchObject({ reason: 'forfeit', winners: ['a', 'c'], losers: ['b', 'd'] });
  });

  it('passes on the engine\'s reasons for refusing a move', () => {
    const t = position({ hands: { a: ['3H'], b: ['4H'], c: ['5H'] } });
    t.table.move('b', { type: 'play', cardId: '4H', action: { kind: 'freePlay' } });
    expect(t.last('b', 'rejected')).toEqual({ code: 'NOT_YOUR_TURN', reason: 'It is not your turn.' });
  });

  it('only accepts well-formed moves, and never the server\'s own', () => {
    expect(parseKhasinoMove({ type: 'cutTake' })).toEqual({ type: 'cutTake' });
    expect(parseKhasinoMove({ type: 'pick', from: 'b', target: 'b1' })).toEqual({ type: 'pick', from: 'b', target: 'b1' });
    expect(parseKhasinoMove({ type: 'combine', cardIds: ['2S', '3D'] })).toEqual({ type: 'combine', cardIds: ['2S', '3D'] });
    expect(parseKhasinoMove({ type: 'play', cardId: '5H', action: { kind: 'capture', loose: ['2S', '3D'] } })).toEqual({
      type: 'play',
      cardId: '5H',
      action: { kind: 'capture', loose: ['2S', '3D'] },
    });
    expect(parseKhasinoMove({ type: 'play', cardId: '5H', action: { kind: 'build', loose: ['2S'], forPartner: true } })).toEqual({
      type: 'play',
      cardId: '5H',
      action: { kind: 'build', loose: ['2S'], forPartner: true },
    });
    expect(parseKhasinoMove({ type: 'play', cardId: '5H', action: { kind: 'add', loose: [] } })).toBeNull();
    expect(parseKhasinoMove({ type: 'play', cardId: '5H', action: { kind: 'build', loose: 'x' } })).toBeNull();
    expect(parseKhasinoMove({ type: 'combine', cardIds: Array(41).fill('2S') })).toBeNull();
    for (const type of ['timeout', 'close', 'forfeit']) expect(parseKhasinoMove({ type, player: 'a' })).toBeNull();
    const t = position({ hands: { a: ['3H'], b: ['4H'], c: ['5H'] } });
    t.table.move('a', { type: 'timeout' });
    expect(t.rejected('a')).toBe('BAD_MESSAGE');
  });

  it('takes the turn time from KHASINO_TURN_SECONDS, ignoring nonsense', () => {
    expect(khasinoTimingsFromEnv({}).turnMs).toBe(40_000);
    expect(khasinoTimingsFromEnv({ KHASINO_TURN_SECONDS: '30' }).turnMs).toBe(30_000);
    expect(khasinoTimingsFromEnv({ KHASINO_TURN_SECONDS: 'soon' }).turnMs).toBe(40_000);
    expect(khasinoTimingsFromEnv({ KHASINO_TURN_SECONDS: '0' }).turnMs).toBe(40_000);
  });
});
