/** One test (or more) per rule in the "Khasino" section of CLAUDE.md. */
import { describe, expect, it } from 'vitest';
import { createSeededRng } from '@take2/engine';
import {
  applyMove,
  cardValue,
  createGame,
  createKhasinoDeck,
  getPlayerView,
  partnerOf,
  playersToAct,
  sides,
  type KhasinoState,
  type Move,
} from '../src';
import {
  add,
  build,
  buildWith,
  call,
  capture,
  captured,
  close,
  freePlay,
  gather,
  groupIds,
  hand,
  leave,
  looseIds,
  ok,
  okWithEvents,
  pick,
  raise,
  rejects,
  run,
  table,
  timeout,
} from './helpers';

const rng = () => createSeededRng(1);
const cut = (player: string, type: 'cutTake' | 'cutBase' | 'cutDone'): Move => ({ type, player });
const atLastCall = (s: KhasinoState): KhasinoState => ({ ...s, phase: 'lastCall', turn: null, progress: null });

describe('Modes and deck', () => {
  it('uses 40 cards, Ace to 10 in four suits, with the Ace counting 1', () => {
    const deck = createKhasinoDeck();
    expect(deck).toHaveLength(40);
    expect(new Set(deck.map((c) => c.id)).size).toBe(40);
    expect(deck.every((c) => c.kind === 'suited' && !['J', 'Q', 'K'].includes(c.rank))).toBe(true);
    expect(cardValue(deck.find((c) => c.id === 'AS')!)).toBe(1);
    expect(cardValue(deck.find((c) => c.id === '10D')!)).toBe(10);
  });

  it('is 2 hands, 3 hands or 4 hands by the number of players', () => {
    expect(createGame(['a', 'b'], rng()).mode).toBe('twoHands');
    expect(createGame(['a', 'b', 'c'], rng()).mode).toBe('threeHands');
    expect(createGame(['a', 'b', 'c', 'd'], rng()).mode).toBe('fourHands');
    expect(() => createGame(['a'], rng())).toThrow(RangeError);
    expect(() => createGame(['a', 'b', 'c', 'd', 'e'], rng())).toThrow(RangeError);
  });

  it('4 hands is 2 v 2 with partners sitting opposite', () => {
    const s = createGame(['a', 'b', 'c', 'd'], rng());
    expect(sides(s)).toEqual([['a', 'c'], ['b', 'd']]);
    expect(partnerOf(s, 'a')).toBe('c');
    expect(partnerOf(s, 'b')).toBe('d');
    expect(sides(createGame(['a', 'b', 'c'], rng()))).toEqual([['a'], ['b'], ['c']]);
  });

  it("nobody sees anyone else's hand, partners included", () => {
    const s = table({ hands: { a: ['3H'], b: ['4H'], c: ['5H'], d: ['6H'] }, captured: { b: ['9C', '2D'] } });
    const v = getPlayerView(s, 'a');
    expect(v.hand.map((c) => c.id)).toEqual(['3H']);
    expect(JSON.stringify(v)).not.toContain('5H');
    expect(JSON.stringify(v)).not.toContain('9C'); // under b's top card
    expect(v.players.find((p) => p.id === 'b')!.top!.id).toBe('2D');
    expect(v).not.toHaveProperty('lastTurn');
    expect(v).not.toHaveProperty('stock');
  });
});

describe('Dealing', () => {
  it('the cutter is the next player clockwise from the shuffler, and acts first', () => {
    const s = createGame(['a', 'b', 'c'], rng(), { shuffler: 'b' });
    expect(s.cutter).toBe('c');
    expect(s.phase).toBe('cut');
    expect(playersToAct(s)).toEqual(['c']);
    rejects(s, cut('a', 'cutTake'), 'NOT_YOUR_TURN');
  });

  it('the first shuffler is random', () => {
    const shufflers = new Set(Array.from({ length: 40 }, (_, i) => createGame(['a', 'b', 'c'], createSeededRng(i)).shuffler));
    expect(shufflers.size).toBe(3);
  });

  it('the cutter takes up to 4 cards blind, and nobody else learns which', () => {
    let s = createGame(['a', 'b', 'c'], rng(), { shuffler: 'c' });
    const { state, events } = okWithEvents(s, cut('a', 'cutTake'));
    expect(events).toEqual([{ type: 'cutTook', player: 'a' }]);
    s = run(state, cut('a', 'cutTake'), cut('a', 'cutTake'), cut('a', 'cutTake'));
    expect(hand(s, 'a')).toHaveLength(4);
    rejects(s, cut('a', 'cutTake'), 'CUT_LIMIT');
    expect(getPlayerView(s, 'b').players.find((p) => p.id === 'a')!.cardCount).toBe(4);
  });

  it('the base is up to 4 cards, laid blind and face up', () => {
    const s = run(createGame(['a', 'b', 'c', 'd'], rng(), { shuffler: 'd' }), ...Array(4).fill(cut('a', 'cutBase')));
    expect(s.loose).toHaveLength(4);
    rejects(s, cut('a', 'cutBase'), 'CUT_LIMIT');
  });

  it("the cutter's cards count towards their hand; the shuffler deals the rest", () => {
    const s0 = run(createGame(['a', 'b', 'c'], rng(), { shuffler: 'c' }), cut('a', 'cutTake'), cut('a', 'cutTake'), cut('a', 'cutTake'));
    const mine = hand(s0, 'a');
    const s = run(s0, cut('a', 'cutBase'), cut('a', 'cutDone'));
    expect(s.players.map((p) => p.hand.length)).toEqual([13, 13, 13]);
    expect(hand(s, 'a').slice(0, 3)).toEqual(mine);
    expect(s.phase).toBe('play');
    expect(s.turn).toBe('a');
  });

  const dealt = (players: string[], base: number) => {
    let s = createGame(players, rng(), { shuffler: players[players.length - 1] });
    for (let i = 0; i < base; i++) s = ok(s, cut('a', 'cutBase'));
    return s;
  };

  it('3 hands: a base of 1 or 4, so the hands are 13 or 12', () => {
    rejects(dealt(['a', 'b', 'c'], 0), cut('a', 'cutDone'), 'BASE_COUNT');
    rejects(dealt(['a', 'b', 'c'], 2), cut('a', 'cutDone'), 'BASE_COUNT');
    expect(ok(dealt(['a', 'b', 'c'], 1), cut('a', 'cutDone')).players.map((p) => p.hand.length)).toEqual([13, 13, 13]);
    expect(ok(dealt(['a', 'b', 'c'], 4), cut('a', 'cutDone')).players.map((p) => p.hand.length)).toEqual([12, 12, 12]);
  });

  it('4 hands: a base of 0 or 4, so the hands are 10 or 9', () => {
    rejects(dealt(['a', 'b', 'c', 'd'], 2), cut('a', 'cutDone'), 'BASE_COUNT');
    expect(ok(dealt(['a', 'b', 'c', 'd'], 0), cut('a', 'cutDone')).players.map((p) => p.hand.length)).toEqual([10, 10, 10, 10]);
    expect(ok(dealt(['a', 'b', 'c', 'd'], 4), cut('a', 'cutDone')).players.map((p) => p.hand.length)).toEqual([9, 9, 9, 9]);
  });

  it('2 hands, round 1: base plus hands is 20 cards (base 0, 2 or 4); the other 20 wait for round 2', () => {
    rejects(dealt(['a', 'b'], 1), cut('a', 'cutDone'), 'BASE_COUNT');
    for (const [base, size] of [[0, 10], [2, 9], [4, 8]] as const) {
      const s = ok(dealt(['a', 'b'], base), cut('a', 'cutDone'));
      expect(s.players.map((p) => p.hand.length)).toEqual([size, size]);
      expect(s.stock).toHaveLength(20);
    }
  });

  it('play goes clockwise from the cutter round to the shuffler', () => {
    let s = ok(dealt(['a', 'b', 'c'], 1), cut('a', 'cutDone'));
    for (const next of ['b', 'c', 'a']) {
      s = ok(s, timeout(s.turn!));
      expect(s.turn).toBe(next);
    }
  });

  const used = ['5H', '9C', '3D', '7S'];
  const stock = createKhasinoDeck().map((c) => c.id).filter((id) => !used.includes(id)).slice(0, 20);

  it('2 hands, round 2: the other 20 cards are dealt 10 each, with no cutting; the table and captured piles carry over', () => {
    const s0 = table({ hands: { a: ['5H'], b: ['9C'] }, loose: ['3D'], captured: { a: ['7S'] }, round: 1, stock });
    const s = run(s0, freePlay('a', '5H'), freePlay('b', '9C'));
    expect(s.round).toBe(2);
    expect(s.phase).toBe('play');
    expect(s.players.map((p) => p.hand.length)).toEqual([10, 10]);
    expect(s.stock).toHaveLength(0);
    expect(looseIds(s)).toEqual(['3D', '5H', '9C']);
    expect(captured(s, 'a')).toEqual(['7S']);
    expect(s.turn).toBe('a');
  });

  it('2 hands: a build left at the end of round 1 is a straight', () => {
    const s0 = table({ hands: { a: ['5H'], b: ['9C'] }, loose: ['3D'], round: 1, stock });
    const s = run(s0, buildWith('a', '5H', ['3D']), freePlay('b', '9C'));
    expect(s.phase).toBe('gameOver');
    expect(s.result).toMatchObject({ winners: ['b'], losers: ['a'], reason: 'straight', straight: { kind: 'buildLeft', offenders: ['a'] } });
  });
});

describe('A turn', () => {
  const three = (extra: Partial<Parameters<typeof table>[0]> = {}) =>
    table({ hands: { a: ['5H', '9C', '3H', '8H', 'AH'], b: ['2C', '4C'], c: ['3D', '6C'] }, ...extra });

  it('free play: the card goes down loose and play passes clockwise', () => {
    const s = ok(three({ loose: ['7S'] }), freePlay('a', '9C'));
    expect(looseIds(s)).toEqual(['7S', '9C']);
    expect(hand(s, 'a')).not.toContain('9C');
    expect(s.turn).toBe('b');
  });

  it('build: the hand card plus loose cards make a build of their total, owned by the builder', () => {
    const s = ok(three({ loose: ['2S', '3S', '7D'] }), buildWith('a', '5H', ['2S', '3S']));
    expect(build(s, 'b1')).toMatchObject({ value: 10, owner: 'a' });
    expect(groupIds(s, 'b1')).toEqual([['2S', '3S', '5H']]);
    expect(looseIds(s)).toEqual(['7D']);
  });

  it('a build cannot go over 10', () => {
    rejects(three({ loose: ['7D'] }), buildWith('a', '5H', ['7D']), 'OVER_TEN');
  });

  it('one card on its own is a free play, unless built for your partner (4 hands)', () => {
    rejects(three(), buildWith('a', '5H', []), 'SINGLE_CARD_BUILD');
    rejects(three(), buildWith('a', '5H', [], true), 'NO_PARTNER');
    const four = table({ hands: { a: ['5H', '9C'], b: ['2C'], c: ['3D'], d: ['4D'] } });
    expect(build(ok(four, buildWith('a', '5H', [], true)), 'b1')).toMatchObject({ value: 5, owner: 'c' });
  });

  it('building is accepted even when nobody on that side holds the number', () => {
    const four = table({ hands: { a: ['3H', '9C'], b: ['2C'], c: ['4D'], d: ['6D'] }, loose: ['5S'] });
    expect(build(ok(four, buildWith('a', '3H', ['5S'])), 'b1')).toMatchObject({ value: 8, owner: 'a' });
    expect(build(ok(four, buildWith('a', '3H', ['5S'], true)), 'b1')).toMatchObject({ value: 8, owner: 'c' });
  });

  const eight = (owner: string, extra: Partial<Parameters<typeof table>[0]> = {}) =>
    three({ builds: [{ owner, groups: [['5S', '3S']] }], ...extra });

  it('add: hand card and loose cards complete another group on your own build, which locks it', () => {
    const s = ok(eight('a', { loose: ['5D', '7D'] }), add('a', '3H', 'b1', ['5D']));
    expect(groupIds(s, 'b1')).toEqual([['3S', '5S'], ['3H', '5D']]);
    expect(getPlayerView(s, 'a').builds[0]!.locked).toBe(true);
    rejects(eight('a', { loose: ['2D'] }), add('a', '9C', 'b1', ['2D']), 'WRONG_TOTAL');
  });

  it('reef: a card equal to your own build goes on it without capturing', () => {
    const s = ok(eight('a'), add('a', '8H', 'b1'));
    expect(groupIds(s, 'b1')).toEqual([['3S', '5S'], ['8H']]);
    expect(captured(s, 'a')).toEqual([]);
  });

  it("you can add to your partner's build but not an opponent's", () => {
    const four = (owner: string) =>
      table({ hands: { a: ['8H', '9C'], b: ['2C'], c: ['3D'], d: ['4D'] }, builds: [{ owner, groups: [['5S', '3S']] }] });
    expect(groupIds(ok(four('c'), add('a', '8H', 'b1')), 'b1')).toHaveLength(2);
    rejects(four('b'), add('a', '8H', 'b1'), 'NOT_YOURS');
    rejects(eight('b'), add('a', '8H', 'b1'), 'NOT_YOURS');
  });

  it('a single loose card is a pile: adding to it makes it your build', () => {
    const s = ok(three({ loose: ['5S'] }), add('a', '5H', '5S'));
    expect(build(s, 'b1')).toMatchObject({ value: 5, owner: 'a' });
    expect(groupIds(s, 'b1')).toEqual([['5S'], ['5H']]);
  });

  it('raise: anyone may raise an unlocked build to a bigger number; it becomes theirs, and an unlocked raise can be raised again', () => {
    const s = ok(three({ builds: [{ owner: 'b', groups: [['4S', '2S']] }] }), raise('a', 'AH', 'b1'));
    expect(build(s, 'b1')).toMatchObject({ value: 7, owner: 'a' });
    const again = ok(ok(s, freePlay('b', '2C')), raise('c', '3D', 'b1'));
    expect(build(again, 'b1')).toMatchObject({ value: 10, owner: 'c' });
    rejects(ok(s, freePlay('b', '2C')), raise('c', '6C', 'b1'), 'OVER_TEN');
  });

  it('nobody can raise their own build', () => {
    rejects(three({ loose: ['7D'], builds: [{ owner: 'a', groups: [['4S', '2S']] }] }), raise('a', 'AH', 'b1'), 'OWN_BUILD');
  });

  it('a locked build (holding its number twice) cannot be raised', () => {
    const s = three({ builds: [{ owner: 'b', groups: [['5S', '3S'], ['8C']] }] });
    rejects(s, raise('a', 'AH', 'b1'), 'LOCKED');
  });

  it("capture: a card equal to a build's number takes it, whoever owns it, capturing card on top", () => {
    const { state: s, events } = okWithEvents(eight('b'), capture('a', '8H', 'b1'));
    expect(s.builds).toEqual([]);
    expect(captured(s, 'a')).toEqual(['5S', '3S', '8H']);
    expect(s.lastCapturer).toBe('a');
    expect(events).toContainEqual({ type: 'captured', player: 'a', count: 3 });
    expect(captured(ok(eight('a'), capture('a', '8H', 'b1')), 'a')).toHaveLength(3);
    rejects(eight('b'), capture('a', '9C', 'b1'), 'WRONG_TOTAL');
  });

  it('capture: one loose card, or loose cards that make the number, can be captured', () => {
    expect(captured(ok(three({ loose: ['5S', '7D'] }), capture('a', '5H', '5S')), 'a')).toEqual(['5S', '5H']);
    const s = ok(three({ loose: ['2S', '3D', '7D'] }), capture('a', '5H', undefined, ['2S', '3D']));
    expect(captured(s, 'a').sort()).toEqual(['2S', '3D', '5H']);
    expect(looseIds(s)).toEqual(['7D']);
    rejects(three({ loose: ['2S', '7D'] }), capture('a', '5H', undefined, ['2S', '7D']), 'WRONG_TOTAL');
  });

  it('capture takes only that pile', () => {
    const s = ok(three({ builds: [{ owner: 'b', groups: [['5S', '3S']] }, { owner: 'c', groups: [['6S', '2S']] }] }), capture('a', '8H', 'b1'));
    expect(s.builds.map((b) => b.id)).toEqual(['b2']);
  });

  describe('2 hands, round 1', () => {
    const r1 = (extra: Partial<Parameters<typeof table>[0]> = {}) =>
      table({ hands: { a: ['5H', '9C', '2H'], b: ['8C', '4C'] }, round: 1, ...extra });

    it('a player may own only one build at a time', () => {
      const s = r1({ loose: ['3S', '7D'], builds: [{ owner: 'a', groups: [['4S', '2S']] }] });
      rejects(s, buildWith('a', '5H', ['3S']), 'ONE_BUILD');
      expect(ok(r1({ loose: ['3S'] }), buildWith('a', '5H', ['3S'])).builds).toHaveLength(1);
    });

    it("capturing the opponent's build while owning one is allowed", () => {
      const s = r1({ builds: [{ owner: 'a', groups: [['4S', '2S']] }, { owner: 'b', groups: [['6S', '3S']] }] });
      expect(ok(s, capture('a', '9C', 'b2')).builds.map((b) => b.id)).toEqual(['b1']);
    });

    it('free play is fine with no build', () => {
      const s = ok(r1({ loose: ['3S'] }), freePlay('a', '9C'));
      rejects(s, call('b'), 'NO_STRAIGHT');
    });
  });
});

describe('Picking from captured piles', () => {
  const nine = (extra: Partial<Parameters<typeof table>[0]> = {}) =>
    table({
      hands: { a: ['3H', '2C', '4H'], b: ['8C'], c: ['9D'] },
      builds: [{ owner: 'a', groups: [['5S', '4D']] }],
      captured: { a: ['7H'], b: ['9C', '6D'], c: ['AC'] },
      ...extra,
    });

  it("the top card of another player's pile can go towards your build, with your hand card", () => {
    const s = run(nine(), pick('a', 'b', 'b1'), add('a', '3H', 'b1'));
    expect(groupIds(s, 'b1')).toEqual([['4D', '5S'], ['3H', '6D']]);
    expect(captured(s, 'b')).toEqual(['9C']);
  });

  it('never your own pile, never an empty one', () => {
    rejects(nine(), pick('a', 'a', 'b1'), 'OWN_PILE');
    rejects(nine({ captured: { b: [] } }), pick('a', 'b', 'b1'), 'EMPTY_PILE');
  });

  it("your partner's pile is allowed", () => {
    const s = table({
      hands: { a: ['3H', '2C'], b: ['8C'], c: ['9D'], d: ['7D'] },
      builds: [{ owner: 'a', groups: [['5S', '4D']] }],
      captured: { c: ['6D'] },
    });
    expect(groupIds(run(s, pick('a', 'c', 'b1'), add('a', '3H', 'b1')), 'b1')).toHaveLength(2);
  });

  it('only the top card is shown', () => {
    const v = getPlayerView(nine(), 'a');
    expect(v.players.find((p) => p.id === 'b')).toMatchObject({ top: { id: '6D' }, capturedCount: 2 });
  });

  it('one number never takes two cards from the same pile', () => {
    const s = table({
      hands: { a: ['3H', '2C'], b: ['8C'], c: ['9D'] },
      builds: [{ owner: 'a', groups: [['6S', '4D']] }],
      captured: { b: ['5C', '5D'], c: ['5H'] },
    });
    const after = ok(s, pick('a', 'b', 'b1'));
    rejects(after, pick('a', 'b', 'b1'), 'SAME_PILE_TWICE');
    expect(groupIds(ok(after, pick('a', 'c', 'b1')), 'b1')).toEqual([['4D', '6S'], ['5D', '5H']]);
  });

  it('not even with another pile in between', () => {
    const s = table({
      hands: { a: ['3H', '2C'], b: ['8C'], c: ['9D'] },
      builds: [{ owner: 'a', groups: [['6S', '4D']] }],
      captured: { b: ['3C', '3D'], c: ['4H'] },
    });
    rejects(run(s, pick('a', 'b', 'b1'), pick('a', 'c', 'b1')), pick('a', 'b', 'b1'), 'SAME_PILE_TWICE');
  });

  it('once the number is complete, every pile is free again', () => {
    const s = table({
      hands: { a: ['7H', '2C'], b: ['8C'], c: ['9D'] },
      builds: [{ owner: 'a', groups: [['6S', '4D']] }],
      captured: { b: ['2D', '3C', '3D'], c: ['4H'] },
      loose: ['3S'],
    });
    const complete = run(s, pick('a', 'b', 'b1'), pick('a', 'c', 'b1'), gather('a', '3S', 'b1'));
    const again = ok(complete, pick('a', 'b', 'b1'));
    rejects(again, pick('a', 'b', 'b1'), 'SAME_PILE_TWICE');
    expect(groupIds(ok(again, add('a', '7H', 'b1')), 'b1')).toEqual([['4D', '6S'], ['3D', '3S', '4H'], ['3C', '7H']]);
  });

  it('a card that makes the number by itself completes it, so the card under it may be taken next', () => {
    const s = table({
      hands: { a: ['4H', '2C'], b: ['8C'], c: ['9D'] },
      builds: [{ owner: 'a', groups: [['5S', '2D']] }],
      captured: { b: ['3C', '7D'] },
    });
    const after = run(s, pick('a', 'b', 'b1'), pick('a', 'b', 'b1'), add('a', '4H', 'b1'));
    expect(groupIds(after, 'b1')).toEqual([['2D', '5S'], ['7D'], ['3C', '4H']]);
  });

  it('a picked card cannot start a build, but a single loose card of that number is a pile', () => {
    rejects(nine({ builds: [] }), pick('a', 'b', 'nothing'), 'NO_SUCH_PILE');
    const s = ok(nine({ builds: [], loose: ['6S'] }), pick('a', 'b', '6S'));
    expect(build(s, 'b1')).toMatchObject({ value: 6, owner: 'a' });
    expect(groupIds(s, 'b1')).toEqual([['6S'], ['6D']]);
  });

  it('a number started with a picked card must be finished before the turn ends', () => {
    rejects(ok(nine(), pick('a', 'b', 'b1')), freePlay('a', '4H'), 'INCOMPLETE');
  });

  it("building up an opponent's pile with picked cards means capturing it this turn", () => {
    const s = table({
      hands: { a: ['10H', '2C'], b: ['8C'], c: ['9D'] },
      builds: [{ owner: 'b', groups: [['6S', '4S']] }],
      captured: { c: ['6C', '4C'] },
      loose: ['6D'],
    });
    const after = run(s, pick('a', 'c', 'b1'), gather('a', '6D', 'b1'));
    rejects(after, freePlay('a', '2C'), 'MUST_CAPTURE');
    expect(captured(ok(after, capture('a', '10H', 'b1')), 'a')).toHaveLength(5);
  });

  it('loose cards can be put together for a capture, and picked cards added to them', () => {
    const s = table({ hands: { a: ['5H', '9C'], b: ['8C'], c: ['9D'] }, loose: ['2S', '3D'], captured: { b: ['5C'] } });
    const combined = ok(s, { type: 'combine', player: 'a', cardIds: ['2S', '3D'] });
    rejects(combined, freePlay('a', '9C'), 'MUST_CAPTURE');
    const done = run(combined, pick('a', 'b', 'b1'), capture('a', '5H', 'b1'));
    expect(captured(done, 'a').sort()).toEqual(['2S', '3D', '5C', '5H']);
  });

  it('the turn can be undone: loose cards and taken cards go back where they were', () => {
    const s = nine({ loose: ['2D'] });
    const undone = ok(run(s, gather('a', '2D', 'b1'), pick('a', 'b', 'b1')), { type: 'undo', player: 'a' });
    expect(looseIds(undone)).toEqual(['2D']);
    expect(groupIds(undone, 'b1')).toEqual([['4D', '5S']]);
    expect(captured(undone, 'b')).toEqual(['9C', '6D']);
    expect(getPlayerView(undone, 'a').canUndo).toBe(true);
  });

  it('the card under a taken card stays face down until that number is complete', () => {
    const s = nine({ builds: [{ owner: 'a', groups: [['5S', '4D']] }, { owner: 'a', groups: [['9S']] }] });
    const after = ok(s, pick('a', 'b', 'b1'));
    const seen = getPlayerView(after, 'c').players.find((p) => p.id === 'b')!;
    expect(seen).toMatchObject({ top: null, topHidden: true, capturedCount: 1 });
    expect(JSON.stringify(getPlayerView(after, 'a'))).not.toContain('9C');
    rejects(after, pick('a', 'b', 'b2'), 'FACE_DOWN');
    // Undo then shows nothing new: the pile is back as it was.
    expect(getPlayerView(ok(after, { type: 'undo', player: 'a' }), 'a').players.find((p) => p.id === 'b')!.top!.id).toBe('6D');
  });

  it('once a face-down card is turned up, the turn can no longer be undone', () => {
    const s = table({
      hands: { a: ['4H', '2C'], b: ['8C'], c: ['9D'] },
      builds: [{ owner: 'a', groups: [['5S', '2D']] }],
      captured: { b: ['3C', '7D'] },
    });
    const after = ok(s, pick('a', 'b', 'b1')); // the 7 makes the 7 by itself: the 3 under it is turned up
    expect(getPlayerView(after, 'a').players.find((p) => p.id === 'b')!.top!.id).toBe('3C');
    expect(getPlayerView(after, 'a').canUndo).toBe(false);
    rejects(after, { type: 'undo', player: 'a' }, 'CANNOT_UNDO');
  });
});

describe('Straights called out by players', () => {
  const tens = (extra: Partial<Parameters<typeof table>[0]> = {}) =>
    table({
      hands: { a: ['10H', '2C'], b: ['8C', '3C'], c: ['9D', '4S'] },
      builds: [{ owner: 'b', groups: [['6S', '4D']] }],
      captured: { b: ['6C'], c: ['AS', '4C'] },
      ...extra,
    });

  it('capturing without first taking the cards on top of other piles that make the number', () => {
    const s = ok(tens(), capture('a', '10H', 'b1'));
    const out = ok(s, call('b'));
    expect(out.phase).toBe('gameOver');
    expect(out.result).toMatchObject({ losers: ['a'], reason: 'straight', straight: { kind: 'missedPickup', offenders: ['a'], calledBy: 'b' } });
    // 3 hands: the higher scorer of the other two wins (c has an Ace).
    expect(out.result!.winners).toEqual(['c']);
  });

  it('taking them first is no straight', () => {
    const s = run(tens(), pick('a', 'b', 'b1'), pick('a', 'c', 'b1'), capture('a', '10H', 'b1'));
    expect(captured(s, 'a')).toEqual(['6S', '4D', '6C', '4C', '10H']);
    rejects(s, call('b'), 'NO_STRAIGHT');
  });

  it('loose cards count too: a loose 10 left behind when capturing a 10', () => {
    rejects(ok(tens({ captured: {}, loose: ['10S'] }), capture('a', '10H', 'b1', ['10S'])), call('b'), 'NO_STRAIGHT');
    expect(ok(ok(tens({ captured: {}, loose: ['10S'] }), capture('a', '10H', 'b1')), call('c')).phase).toBe('gameOver');
  });

  const owning = (extra: Partial<Parameters<typeof table>[0]> = {}) =>
    table({
      hands: { a: ['5H', '9C', '6H'], b: ['8C', '3C'], c: ['9D', '4S'] },
      builds: [{ owner: 'a', groups: [['6S', '2S']] }],
      ...extra,
    });

  it('free playing while owning a build, when cards on the table, on top of piles, or the card played could make it', () => {
    expect(ok(ok(owning({ loose: ['3S'] }), freePlay('a', '5H')), call('b')).result!.straight!.kind).toBe('freePlayWithBuild');
    expect(ok(ok(owning({ captured: { c: ['8D'] } }), freePlay('a', '9C')), call('b')).phase).toBe('gameOver');
    rejects(ok(owning({ loose: ['4D'] }), freePlay('a', '9C')), call('b'), 'NO_STRAIGHT');
  });

  it('free playing a card that could have captured: a loose card of its number, loose cards that make it, or a build', () => {
    const plain = (loose: string[], builds: { owner: string; groups: string[][] }[] = []) =>
      table({ hands: { a: ['5H', '9C'], b: ['8C', '3C'], c: ['9D', '4S'] }, loose, builds });
    expect(ok(ok(plain(['5S']), freePlay('a', '5H')), call('b')).result!.straight!.kind).toBe('freePlayCouldCapture');
    expect(ok(ok(plain(['2S', '3D']), freePlay('a', '5H')), call('b')).phase).toBe('gameOver');
    expect(ok(ok(plain([], [{ owner: 'c', groups: [['2S', '3D']] }]), freePlay('a', '5H')), call('b')).phase).toBe('gameOver');
    rejects(ok(plain(['4S']), freePlay('a', '5H')), call('b'), 'NO_STRAIGHT');
  });

  it('2 hands, round 1: free playing while owning a build', () => {
    const s = table({ hands: { a: ['9C', '2H'], b: ['8C'] }, builds: [{ owner: 'a', groups: [['6S', '2S']] }], round: 1 });
    const out = ok(ok(s, freePlay('a', '9C')), call('b'));
    expect(out.result).toMatchObject({ winners: ['b'], straight: { kind: 'freePlayRoundOne' } });
    // The same play in round 2 is fine.
    rejects(ok({ ...s, round: 2 }, freePlay('a', '9C')), call('b'), 'NO_STRAIGHT');
  });

  it('a call is open until the next player plays their card', () => {
    const s = ok(owning({ loose: ['3S', '7D'] }), freePlay('a', '5H'));
    // b has started their turn but not played a card yet: still open.
    const started = ok(s, { type: 'combine', player: 'b', cardIds: ['3S', '5H'] });
    expect(ok(started, call('c')).phase).toBe('gameOver');
    const next = ok(s, buildWith('b', '3C', ['7D']));
    rejects(next, call('c'), 'NO_STRAIGHT');
  });

  it('a wrong call is refused and costs nothing', () => {
    const s = ok(owning({ loose: ['4D'] }), freePlay('a', '9C'));
    const r = applyMove(s, call('b'), rng());
    expect(r).toMatchObject({ ok: false, code: 'NO_STRAIGHT' });
  });

  it('nobody can call their own side, whether or not there is a straight', () => {
    const four = (loose: string[]) =>
      table({
        hands: { a: ['5H', '9C'], b: ['8C'], c: ['9D'], d: ['7D'] },
        builds: [{ owner: 'a', groups: [['6S', '2S']] }],
        loose,
      });
    rejects(ok(four(['3S']), freePlay('a', '5H')), call('c'), 'CANNOT_CALL');
    rejects(ok(four(['4D']), freePlay('a', '9C')), call('c'), 'CANNOT_CALL');
    rejects(ok(four(['3S']), freePlay('a', '5H')), call('a'), 'CANNOT_CALL');
    const out = ok(ok(four(['3S']), freePlay('a', '5H')), call('d'));
    expect(out.result).toMatchObject({ winners: ['b', 'd'], losers: ['a', 'c'] });
  });

  it('a move the timer made cannot be called out', () => {
    const s = table({ hands: { a: ['10H'], b: ['8C', '3C'], c: ['9D', '4S'] }, builds: [{ owner: 'b', groups: [['6S', '4D']] }], loose: ['10S'] });
    const after = ok(s, timeout('a'));
    expect(captured(after, 'a')).toHaveLength(after.builds.length === 1 ? 2 : 3);
    rejects(after, call('b'), 'NO_STRAIGHT');
  });

  it('after the last card, a straight can still be called until the game is closed', () => {
    const s = table({ hands: { a: ['5H'], b: [], c: [] }, loose: ['5S'], turn: 'a' });
    const last = ok(s, freePlay('a', '5H'));
    expect(last.phase).toBe('lastCall');
    expect(ok(last, call('b')).result!.straight!.kind).toBe('freePlayCouldCapture');
  });
});

describe('Straights caught at the end', () => {
  it("a build still on the table at the end is a straight for its owner (here, nobody held the number)", () => {
    const s = atLastCall(table({ hands: { a: [], b: [] }, builds: [{ owner: 'a', groups: [['6S', '2S']] }] }));
    expect(ok(s, close).result).toMatchObject({ winners: ['b'], losers: ['a'], straight: { kind: 'buildLeft', calledBy: null } });
  });

  it('both sides with one: nobody wins', () => {
    const s = atLastCall(
      table({ hands: { a: [], b: [], c: [], d: [] }, builds: [{ owner: 'a', groups: [['6S']] }, { owner: 'd', groups: [['7S']] }] }),
    );
    expect(ok(s, close).result).toMatchObject({ winners: [], losers: ['a', 'c', 'b', 'd'] });
  });

  it('3 hands: two players with one, the third wins; one player with one, the other two go on points', () => {
    const two = atLastCall(
      table({ hands: { a: [], b: [], c: [] }, builds: [{ owner: 'a', groups: [['6S']] }, { owner: 'b', groups: [['7S']] }] }),
    );
    expect(ok(two, close).result!.winners).toEqual(['c']);
    const one = atLastCall(
      table({ hands: { a: [], b: [], c: [] }, builds: [{ owner: 'a', groups: [['6S']] }], captured: { b: ['AH'], c: ['4C'] } }),
    );
    expect(ok(one, close).result!.winners).toEqual(['b']);
  });
});

describe('4 hands: "Leave it"', () => {
  const s = table({
    hands: { a: ['8H', '2C'], b: ['3C'], c: ['9D'], d: ['7D'] },
    builds: [{ owner: 'c', groups: [['5S', '3S']] }],
  });

  it("a card matching the partner's build waits for the owner", () => {
    const waiting = ok(s, capture('a', '8H', 'b1'));
    expect(waiting.phase).toBe('leaveIt');
    expect(playersToAct(waiting)).toEqual(['c']);
    rejects(waiting, { type: 'leaveIt', player: 'a' }, 'NOT_YOUR_TURN');
    rejects(waiting, freePlay('b', '3C'), 'WRONG_PHASE');
  });

  it('"Leave it": the card goes on the build as a reef', () => {
    const left = run(s, capture('a', '8H', 'b1'), { type: 'leaveIt', player: 'c' });
    expect(groupIds(left, 'b1')).toEqual([['3S', '5S'], ['8H']]);
    expect(build(left, 'b1')!.owner).toBe('c');
    expect(captured(left, 'a')).toEqual([]);
    expect(left.turn).toBe('b');
  });

  it('otherwise, or when the 5 seconds run out, the capture stands', () => {
    for (const move of [{ type: 'letCapture', player: 'c' }, timeout('c')] as Move[]) {
      const taken = run(s, capture('a', '8H', 'b1'), move);
      expect(captured(taken, 'a')).toEqual(['5S', '3S', '8H']);
      expect(taken.turn).toBe('b');
    }
  });

  it("an opponent's build is captured straight away", () => {
    const opp = table({ hands: { a: ['8H', '2C'], b: ['3C'], c: ['9D'], d: ['7D'] }, builds: [{ owner: 'b', groups: [['5S', '3S']] }] });
    expect(ok(opp, capture('a', '8H', 'b1')).phase).toBe('play');
  });
});

describe('End and scoring', () => {
  it('loose cards left at the end go to the last player to capture', () => {
    const s = atLastCall(table({ hands: { a: [], b: [] }, loose: ['3S', '7D'], captured: { b: ['9C'] }, lastCapturer: 'b' }));
    expect(captured(ok(s, close), 'b')).toEqual(['9C', '3S', '7D']);
  });

  it('most spades 2, most cards 2, each Ace 1, 10 of diamonds 2, 2 of spades 1; most points wins', () => {
    const s = atLastCall(
      table({ hands: { a: [], b: [], c: [] }, captured: { a: ['AS', '2S', '3S', '10D'], b: ['AH', '4C', '5C', '6C', '7C'] } }),
    );
    const r = ok(s, close).result!;
    expect(r.scores.map((x) => x.points)).toEqual([6, 3, 0]);
    expect(r).toMatchObject({ winners: ['a'], reason: 'points', losers: [] });
  });

  it('a tied stat scores for nobody, and a tie for most points means nobody wins', () => {
    const s = atLastCall(table({ hands: { a: [], b: [] }, captured: { a: ['AS', '4C'], b: ['2S', '5C'] } }));
    const r = ok(s, close).result!;
    expect(r.scores.map((x) => x.points)).toEqual([1, 1]);
    expect(r.winners).toEqual([]);
  });

  it('4 hands: partners count their cards together', () => {
    const s = atLastCall(
      table({ hands: { a: [], b: [], c: [], d: [] }, captured: { a: ['AS'], c: ['AH', '3S'], b: ['2C'], d: ['4C'] } }),
    );
    const r = ok(s, close).result!;
    expect(r.scores[0]).toMatchObject({ players: ['a', 'c'], cards: 3, spades: 2, aces: 2, points: 6 });
    expect(r.winners).toEqual(['a', 'c']);
  });
});

describe('Timer and leaving', () => {
  it('on time-out during the cut, the fewest base cards that work are laid and the cards dealt', () => {
    const s = ok(createGame(['a', 'b', 'c'], rng(), { shuffler: 'c' }), timeout('a'));
    expect(s.loose).toHaveLength(1);
    expect(s.players.map((p) => p.hand.length)).toEqual([13, 13, 13]);
    const two = ok(ok(createGame(['a', 'b'], rng(), { shuffler: 'b' }), cut('a', 'cutBase')), timeout('a'));
    expect(two.loose).toHaveLength(2);
  });

  const others = { b: ['8C', '3C'], c: ['9D', '4S'] };

  it('a free play that is not a straight comes first', () => {
    const s = ok(table({ hands: { a: ['5H', '9C'], ...others }, loose: ['5S'] }), timeout('a'));
    expect(hand(s, 'a')).toEqual(['5H']);
    expect(looseIds(s)).toEqual(['5S', '9C']);
  });

  it('then adding to their build', () => {
    const s = ok(table({ hands: { a: ['8H'], ...others }, builds: [{ owner: 'a', groups: [['5S', '3S']] }] }), timeout('a'));
    expect(groupIds(s, 'b1')).toEqual([['3S', '5S'], ['8H']]);
  });

  it('then a capture', () => {
    const s = ok(table({ hands: { a: ['5H'], ...others }, loose: ['5S'] }), timeout('a'));
    expect(captured(s, 'a')).toEqual(['5S', '5H']);
  });

  it('with none of these, the player has no move that is not a straight, and loses', () => {
    const s = table({ hands: { a: ['9C', '7H'], b: ['8C'] }, builds: [{ owner: 'a', groups: [['6S', '2S']] }], round: 1 });
    expect(ok(s, timeout('a')).result).toMatchObject({ winners: ['b'], straight: { kind: 'noMove', offenders: ['a'] } });
  });

  it('a half-finished turn is put back before the timer plays', () => {
    const s = table({ hands: { a: ['9C', '4H'], ...others }, loose: ['2S', '3D'], builds: [{ owner: 'a', groups: [['9S']] }] });
    const after = run(s, gather('a', '2S', 'b1'), timeout('a'));
    expect(build(after, 'b1')!.open).toEqual([]);
    expect(groupIds(after, 'b1')).toHaveLength(2);
    expect(after.turn).toBe('b');
  });

  it('leaving (or timing out too often) loses outright, the partner too in 4 hands', () => {
    expect(ok(table({ hands: { a: ['3H'], b: ['4H'] } }), leave('a')).result).toMatchObject({ winners: ['b'], reason: 'forfeit' });
    expect(ok(table({ hands: { a: ['3H'], b: ['4H'], c: ['5H'], d: ['6H'] } }), leave('b')).result).toMatchObject({
      winners: ['a', 'c'],
      losers: ['b', 'd'],
    });
    const three = table({ hands: { a: ['3H'], b: ['4H'], c: ['5H'] }, captured: { c: ['AS'] } });
    expect(ok(three, leave('a')).result).toMatchObject({ winners: ['c'], losers: ['a'] });
  });
});

describe('The engine', () => {
  it('never mutates the state it is given', () => {
    const s = table({ hands: { a: ['5H', '9C'], b: ['8C'], c: ['3D'] }, loose: ['5S'] });
    const copy = structuredClone(s);
    applyMove(s, capture('a', '5H', '5S'), rng());
    expect(s).toEqual(copy);
  });
});
