import { type Card, type Rng, createDeck, randomInt, shuffle } from '@take2/engine';
import type {
  Build,
  EndReason,
  ForfeitReason,
  GameEvent,
  GameResult,
  KhasinoPlayer,
  KhasinoState,
  Mode,
  Move,
  MoveResult,
  PlayAction,
  PlayerId,
  RejectionCode,
  SideScore,
  StraightKind,
  TurnProgress,
} from './types';

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
/** The most cards the cutter may take for themselves, and the most base cards. */
export const MAX_CUT = 4;
/** Base sizes that leave the dealt cards dividing equally. */
export const VALID_BASES: Record<Mode, readonly number[]> = {
  twoHands: [0, 2, 4],
  threeHands: [1, 4],
  fourHands: [0, 4],
};
/** 2 hands: cards used in round 1 (base plus hands). The rest are dealt in round 2. */
export const ROUND_ONE_CARDS = 20;
export const DECK_SIZE = 40;

const REASONS: Record<RejectionCode, string> = {
  NOT_IN_GAME: 'You are not playing in this game.',
  WRONG_PHASE: 'That move is not possible right now.',
  NOT_YOUR_TURN: 'It is not your turn.',
  CARD_NOT_IN_HAND: 'That card is not in your hand.',
  NO_SUCH_CARD: 'That card is not loose on the table.',
  NO_SUCH_PILE: 'That pile is not on the table.',
  CUT_LIMIT: 'The cutter can take at most 4 cards and lay at most 4 base cards.',
  BASE_COUNT: 'The base must leave cards that share out equally.',
  OWN_PILE: 'You cannot take from your own captured pile.',
  EMPTY_PILE: 'That captured pile is empty.',
  SAME_PILE_TWICE: 'Finish this number before taking from that pile again.',
  FACE_DOWN: 'That card is face down until you finish the number you are making.',
  OWN_BUILD: 'You cannot raise your own build.',
  TOO_MUCH: 'That goes over the number.',
  WRONG_TOTAL: 'Those cards do not make that number.',
  OVER_TEN: 'A build cannot go over 10.',
  NOT_YOURS: 'You can only add to your own builds or your partner\'s.',
  LOCKED: 'That build is locked.',
  ONE_BUILD: 'In the first round you can only have one build at a time.',
  INCOMPLETE: 'Finish the number you started first.',
  MUST_CAPTURE: 'You must capture the pile you built up.',
  NO_PARTNER: 'You have no partner in this game.',
  SINGLE_CARD_BUILD: 'One card on its own is a free play, unless you build it for your partner.',
  CANNOT_UNDO: 'You cannot undo once a card under a taken card has been turned up.',
  NO_STRAIGHT: 'That is not a straight.',
  CANNOT_CALL: 'You cannot call a straight on your own side.',
};

type Events = GameEvent[];

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

/** The 40-card deck: Ace to 10 in four suits. */
export function createKhasinoDeck(): Card[] {
  return createDeck(false).filter((c) => c.kind === 'suited' && c.rank !== 'J' && c.rank !== 'Q' && c.rank !== 'K');
}

/** An Ace counts 1; every other card its number. */
export function cardValue(card: Card): number {
  if (card.kind !== 'suited') throw new Error('Khasino has no Jokers.');
  return card.rank === 'A' ? 1 : Number(card.rank);
}

const total = (cards: readonly Card[]) => cards.reduce((n, c) => n + cardValue(c), 0);

/** True if some of `cards` (at least one) add up to exactly `target`. */
export function canMake(cards: readonly Card[], target: number): boolean {
  if (target <= 0) return false;
  let reach = 1; // bit n set: some subset adds up to n
  const mask = (1 << (target + 1)) - 1;
  for (const c of cards) reach = (reach | (reach << cardValue(c))) & mask;
  return ((reach >> target) & 1) === 1;
}

/** Splits `cards` into groups that each add up to `target`, or returns null. */
export function groupInto(cards: readonly Card[], target: number): Card[][] | null {
  if (total(cards) % target !== 0) return null;
  const sorted = cards.slice().sort((a, b) => cardValue(b) - cardValue(a));
  const used = sorted.map(() => false);
  const groups: Card[][] = [];
  const fill = (start: number, need: number, group: Card[]): boolean => {
    if (need === 0) {
      groups.push(group);
      if (next()) return true;
      groups.pop();
      return false;
    }
    for (let i = start; i < sorted.length; i++) {
      const v = cardValue(sorted[i]!);
      if (used[i] || v > need) continue;
      used[i] = true;
      if (fill(i + 1, need - v, [...group, sorted[i]!])) return true;
      used[i] = false;
    }
    return false;
  };
  const next = (): boolean => {
    const first = used.indexOf(false);
    if (first < 0) return true;
    used[first] = true;
    const ok = fill(first + 1, target - cardValue(sorted[first]!), [sorted[first]!]);
    if (!ok) used[first] = false;
    return ok;
  };
  return next() ? groups : null;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface KhasinoOptions {
  /** Shuffles this game: the winner of the last game, or random for the first (the default). */
  shuffler?: PlayerId;
}

export function modeFor(players: number): Mode {
  if (players === 2) return 'twoHands';
  if (players === 3) return 'threeHands';
  if (players === 4) return 'fourHands';
  throw new RangeError(`Khasino needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players, got ${players}.`);
}

/** Shuffles the 40 cards. Players are seated clockwise in the order given; in 4 hands, seats 0 and 2 are partners. */
export function createGame(playerIds: readonly PlayerId[], rng: Rng, options: KhasinoOptions = {}): KhasinoState {
  const mode = modeFor(playerIds.length);
  if (new Set(playerIds).size !== playerIds.length) throw new Error('Player ids must be unique.');
  const shuffler = options.shuffler ?? playerIds[randomInt(rng, playerIds.length)]!;
  if (!playerIds.includes(shuffler)) throw new Error(`Unknown shuffler: ${shuffler}`);
  const cutter = playerIds[(playerIds.indexOf(shuffler) + 1) % playerIds.length]!;
  return {
    mode,
    players: playerIds.map((id) => ({ id, hand: [], captured: [], status: 'playing' })),
    shuffler,
    cutter,
    phase: 'cut',
    round: 1,
    stock: shuffle(createKhasinoDeck(), rng),
    loose: [],
    builds: [],
    nextBuildId: 1,
    turn: cutter,
    progress: null,
    pending: null,
    lastTurn: null,
    lastCapturer: null,
    cut: { taken: 0, base: 0 },
    result: null,
  };
}

/** Applies a move. Never mutates `state`: returns a new state, or a typed rejection. `rng` is only used on a time-out. */
export function applyMove(state: KhasinoState, move: Move, rng: Rng): MoveResult {
  const s = structuredClone(state);
  const events: Events = [];
  const code = dispatch(s, move, rng, events);
  if (code) return { ok: false, code, reason: REASONS[code] };
  return { ok: true, state: s, events };
}

/** Players allowed to act right now (calling a straight aside). */
export function playersToAct(state: KhasinoState): PlayerId[] {
  switch (state.phase) {
    case 'cut':
      return [state.cutter];
    case 'play':
      return state.turn ? [state.turn] : [];
    case 'leaveIt':
      return state.pending ? [state.pending.owner] : [];
    default:
      return [];
  }
}

/** The players on each side: each player alone, or the two teams in 4 hands. */
export function sides(state: KhasinoState): PlayerId[][] {
  const ids = state.players.map((p) => p.id);
  if (state.mode === 'fourHands') return [[ids[0]!, ids[2]!], [ids[1]!, ids[3]!]];
  return ids.map((id) => [id]);
}

export function sameSide(state: KhasinoState, a: PlayerId, b: PlayerId): boolean {
  if (a === b) return true;
  return sides(state).some((side) => side.includes(a) && side.includes(b));
}

export function partnerOf(state: KhasinoState, player: PlayerId): PlayerId | null {
  if (state.mode !== 'fourHands') return null;
  const i = state.players.findIndex((p) => p.id === player);
  return state.players[(i + 2) % 4]!.id;
}

export function isLocked(build: Build): boolean {
  return build.groups.length >= 2;
}

/** The top card of every other player's captured pile (partner's included). */
export function othersTops(state: KhasinoState, player: PlayerId): Card[] {
  return state.players.flatMap((p) => (p.id !== player && p.captured.length > 0 ? [p.captured[p.captured.length - 1]!] : []));
}

/** Scores each side's captured cards. A tied "most" scores for nobody. */
export function scoreSides(state: KhasinoState): SideScore[] {
  const scores = sides(state).map((players) => {
    const cards = state.players.filter((p) => players.includes(p.id)).flatMap((p) => p.captured);
    const has = (id: string) => cards.some((c) => c.id === id);
    const aces = cards.filter((c) => c.kind === 'suited' && c.rank === 'A').length;
    return {
      players,
      cards: cards.length,
      spades: cards.filter((c) => c.kind === 'suited' && c.suit === 'spades').length,
      aces,
      tenOfDiamonds: has('10D'),
      twoOfSpades: has('2S'),
      points: aces + (has('10D') ? 2 : 0) + (has('2S') ? 1 : 0),
    };
  });
  for (const key of ['spades', 'cards'] as const) {
    const best = Math.max(...scores.map((s) => s[key]));
    const leaders = scores.filter((s) => s[key] === best);
    if (leaders.length === 1) leaders[0]!.points += 2;
  }
  return scores;
}

/**
 * Hand-card plays that `player` could make right now and the engine would accept, sorted into the
 * kinds the timer tries in order. Builds and raises use at most one loose card; adds at most two.
 */
export function candidatePlays(state: KhasinoState, player: PlayerId, rng: Rng): {
  safeFreePlays: Move[];
  freePlays: Move[];
  adds: Move[];
  captures: Move[];
  others: Move[];
} {
  const out = { safeFreePlays: [] as Move[], freePlays: [] as Move[], adds: [] as Move[], captures: [] as Move[], others: [] as Move[] };
  if (state.phase !== 'play' || state.turn !== player) return out;
  const me = state.players.find((p) => p.id === player)!;
  const accept = (move: Move & { type: 'play' }) => {
    const r = applyMove(state, move, rng);
    return r.ok ? r : null;
  };
  const loose = state.loose;
  const looseSets: Card[][] = [[]];
  for (let i = 0; i < loose.length; i++) {
    looseSets.push([loose[i]!]);
    for (let j = i + 1; j < loose.length; j++) looseSets.push([loose[i]!, loose[j]!]);
  }
  const ids = (cards: Card[]) => cards.map((c) => c.id);

  for (const card of me.hand) {
    const v = cardValue(card);
    const play = (action: PlayAction): Move & { type: 'play' } => ({ type: 'play', player, cardId: card.id, action });

    const free = accept(play({ kind: 'freePlay' }));
    if (free) {
      out.freePlays.push(play({ kind: 'freePlay' }));
      if (free.state.lastTurn?.kinds.length === 0) out.safeFreePlays.push(play({ kind: 'freePlay' }));
    }
    for (const b of state.builds) {
      const need = b.value - total(b.open) - v;
      if (sameSide(state, b.owner, player)) {
        for (const set of looseSets) {
          if (total(set) === need) {
            const m = play({ kind: 'add', target: b.id, loose: ids(set) });
            if (accept(m)) out.adds.push(m);
          }
        }
      }
      if (b.value === v) {
        const m = play({ kind: 'capture', target: b.id, loose: [] });
        if (accept(m)) out.captures.push(m);
      }
      if (!isLocked(b) && b.open.length === 0 && b.value + v <= 10) {
        const m = play({ kind: 'raise', target: b.id, loose: [] });
        if (accept(m)) out.others.push(m);
      }
    }
    for (const c of loose) {
      if (cardValue(c) === v) {
        const m = play({ kind: 'capture', target: c.id, loose: [] });
        if (accept(m)) out.captures.push(m);
      } else if (cardValue(c) + v <= 10) {
        const m = play({ kind: 'build', loose: [c.id] });
        if (accept(m)) out.others.push(m);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Moves
// ---------------------------------------------------------------------------

function dispatch(s: KhasinoState, move: Move, rng: Rng, ev: Events): RejectionCode | null {
  if (s.phase === 'gameOver') return 'WRONG_PHASE';
  if (move.type === 'close') return close(s, ev);
  const p = s.players.find((pl) => pl.id === move.player);
  if (!p || p.status !== 'playing') return 'NOT_IN_GAME';
  switch (move.type) {
    case 'cutTake':
      return cutTake(s, p, ev);
    case 'cutBase':
      return cutBase(s, p, ev);
    case 'cutDone':
      return cutDone(s, p, ev);
    case 'pick':
      return pick(s, p, move.from, move.target, ev);
    case 'gather':
      return gather(s, p, move.cardId, move.target, ev);
    case 'combine':
      return combine(s, p, move.cardIds, ev);
    case 'undo':
      return undo(s, p, ev);
    case 'play':
      return play(s, p, move.cardId, move.action, false, ev);
    case 'leaveIt':
      return resolvePending(s, p, true, ev);
    case 'letCapture':
      return resolvePending(s, p, false, ev);
    case 'callStraight':
      return callStraight(s, p, ev);
    case 'timeout':
      return timeout(s, p, rng, ev);
    case 'forfeit':
      return forfeit(s, p, move.reason, ev);
  }
}

// --- Cutting ---------------------------------------------------------------

function cutTake(s: KhasinoState, p: KhasinoPlayer, ev: Events): RejectionCode | null {
  if (s.phase !== 'cut') return 'WRONG_PHASE';
  if (p.id !== s.cutter) return 'NOT_YOUR_TURN';
  if (s.cut.taken >= MAX_CUT) return 'CUT_LIMIT';
  p.hand.push(s.stock.pop()!);
  s.cut.taken++;
  ev.push({ type: 'cutTook', player: p.id });
  return null;
}

function cutBase(s: KhasinoState, p: KhasinoPlayer, ev: Events): RejectionCode | null {
  if (s.phase !== 'cut') return 'WRONG_PHASE';
  if (p.id !== s.cutter) return 'NOT_YOUR_TURN';
  if (s.cut.base >= MAX_CUT) return 'CUT_LIMIT';
  const card = s.stock.pop()!;
  s.loose.push(card);
  s.cut.base++;
  ev.push({ type: 'baseLaid', card });
  return null;
}

function cutDone(s: KhasinoState, p: KhasinoPlayer, ev: Events): RejectionCode | null {
  if (s.phase !== 'cut') return 'WRONG_PHASE';
  if (p.id !== s.cutter) return 'NOT_YOUR_TURN';
  if (!VALID_BASES[s.mode].includes(s.cut.base)) return 'BASE_COUNT';
  const pool = s.mode === 'twoHands' ? ROUND_ONE_CARDS : DECK_SIZE;
  deal(s, (pool - s.cut.base) / s.players.length, 1, ev);
  s.phase = 'play';
  s.turn = s.cutter;
  startTurn(s);
  return null;
}

/** Tops every hand up to `handSize` from the stock. The cutter's own cards count towards theirs. */
function deal(s: KhasinoState, handSize: number, round: 1 | 2, ev: Events): void {
  for (const p of s.players) while (p.hand.length < handSize) p.hand.push(s.stock.pop()!);
  ev.push({ type: 'dealt', round, handSize });
}

// --- Before the hand card ---------------------------------------------------

function startTurn(s: KhasinoState): void {
  s.progress = freshProgress(s);
}

/** Turn progress for a turn starting now. */
export function freshProgress(s: KhasinoState): TurnProgress {
  const captured = Object.fromEntries(s.players.map((p) => [p.id, p.captured]));
  return {
    revealed: false,
    hidden: [],
    openFrom: {},
    start: structuredClone({ loose: s.loose, builds: s.builds, nextBuildId: s.nextBuildId, captured }),
  };
}

/** The number on these piles is complete: their top cards are turned up again. */
function turnUp(s: KhasinoState, piles: readonly PlayerId[]): void {
  const prog = s.progress!;
  for (const id of piles) {
    if (!prog.hidden.includes(id)) continue;
    prog.hidden = prog.hidden.filter((h) => h !== id);
    if (s.players.find((p) => p.id === id)!.captured.length > 0) prog.revealed = true;
  }
}

function myTurn(s: KhasinoState, p: KhasinoPlayer): RejectionCode | null {
  if (s.phase !== 'play') return 'WRONG_PHASE';
  if (s.turn !== p.id) return 'NOT_YOUR_TURN';
  return null;
}

/** A build by id, or a loose card by id, which becomes a one-card build owned by `owner`. */
function targetPile(s: KhasinoState, target: string, owner: PlayerId): Build | null {
  const build = s.builds.find((b) => b.id === target);
  if (build) return build;
  const i = s.loose.findIndex((c) => c.id === target);
  if (i < 0) return null;
  const [card] = s.loose.splice(i, 1);
  const b: Build = { id: `b${s.nextBuildId++}`, value: cardValue(card!), groups: [[card!]], open: [], owner, mustCapture: false };
  s.builds.push(b);
  return b;
}

/** Adds cards towards the build's open group; a group that reaches the number is complete. */
function addToOpen(b: Build, cards: Card[]): RejectionCode | null {
  const sum = total(b.open) + total(cards);
  if (sum > b.value) return 'TOO_MUCH';
  b.open.push(...cards);
  if (sum === b.value) {
    b.groups.push(b.open);
    b.open = [];
  }
  return null;
}

function pick(s: KhasinoState, p: KhasinoPlayer, from: PlayerId, target: string, ev: Events): RejectionCode | null {
  const turn = myTurn(s, p);
  if (turn) return turn;
  if (from === p.id) return 'OWN_PILE';
  const owner = s.players.find((pl) => pl.id === from);
  if (!owner) return 'NO_SUCH_PILE';
  if (owner.captured.length === 0) return 'EMPTY_PILE';
  const b = targetPile(s, target, p.id);
  if (!b) return 'NO_SUCH_PILE';
  const prog = s.progress!;
  if (prog.openFrom[b.id]?.includes(from)) return 'SAME_PILE_TWICE';
  if (prog.hidden.includes(from)) return 'FACE_DOWN';
  const card = owner.captured.pop()!;
  const code = addToOpen(b, [card]);
  if (code) return code;
  // The card under it stays face down until this number is complete.
  prog.hidden.push(from);
  prog.openFrom[b.id] = [...(prog.openFrom[b.id] ?? []), from];
  if (b.open.length === 0) completed(s, b);
  if (!sameSide(s, b.owner, p.id)) b.mustCapture = true;
  ev.push({ type: 'picked', player: p.id, from, card, target: b.id });
  return null;
}

function gather(s: KhasinoState, p: KhasinoPlayer, cardId: string, target: string, ev: Events): RejectionCode | null {
  const turn = myTurn(s, p);
  if (turn) return turn;
  const i = s.loose.findIndex((c) => c.id === cardId);
  if (i < 0) return 'NO_SUCH_CARD';
  const [card] = s.loose.splice(i, 1);
  const b = targetPile(s, target, p.id);
  if (!b) return 'NO_SUCH_PILE';
  const code = addToOpen(b, [card!]);
  if (code) return code;
  if (b.open.length === 0) completed(s, b);
  if (!sameSide(s, b.owner, p.id)) b.mustCapture = true;
  ev.push({ type: 'gathered', player: p.id, card: card!, target: b.id });
  return null;
}

function combine(s: KhasinoState, p: KhasinoPlayer, cardIds: string[], ev: Events): RejectionCode | null {
  const turn = myTurn(s, p);
  if (turn) return turn;
  if (cardIds.length < 2) return 'WRONG_TOTAL';
  const cards = takeLoose(s, cardIds);
  if (!cards) return 'NO_SUCH_CARD';
  if (total(cards) > 10) return 'OVER_TEN';
  const b: Build = { id: `b${s.nextBuildId++}`, value: total(cards), groups: [cards], open: [], owner: p.id, mustCapture: true };
  s.builds.push(b);
  ev.push({ type: 'combined', player: p.id, cards, target: b.id });
  return null;
}

/** A number on build `b` is complete: the piles it took from are free, and their tops turned up. */
function completed(s: KhasinoState, b: Build): void {
  const piles = s.progress!.openFrom[b.id] ?? [];
  delete s.progress!.openFrom[b.id];
  turnUp(s, piles);
}

function undo(s: KhasinoState, p: KhasinoPlayer, ev: Events): RejectionCode | null {
  const turn = myTurn(s, p);
  if (turn) return turn;
  if (s.progress!.revealed) return 'CANNOT_UNDO';
  const start = structuredClone(s.progress!.start);
  s.loose = start.loose;
  s.builds = start.builds;
  s.nextBuildId = start.nextBuildId;
  for (const pl of s.players) pl.captured = start.captured[pl.id] ?? [];
  s.progress = freshProgress(s);
  ev.push({ type: 'undone', player: p.id });
  return null;
}

/** Removes the named loose cards from the table, or returns null if any is missing or named twice. */
function takeLoose(s: KhasinoState, ids: readonly string[]): Card[] | null {
  if (new Set(ids).size !== ids.length) return null;
  if (!ids.every((id) => s.loose.some((c) => c.id === id))) return null;
  const cards = ids.map((id) => s.loose.find((c) => c.id === id)!);
  s.loose = s.loose.filter((c) => !ids.includes(c.id));
  return cards;
}

// --- The hand card ------------------------------------------------------------

function play(s: KhasinoState, p: KhasinoPlayer, cardId: string, action: PlayAction, auto: boolean, ev: Events): RejectionCode | null {
  const turn = myTurn(s, p);
  if (turn) return turn;
  const idx = p.hand.findIndex((c) => c.id === cardId);
  if (idx < 0) return 'CARD_NOT_IN_HAND';
  const [card] = p.hand.splice(idx, 1) as [Card];
  const v = cardValue(card);
  let kinds: StraightKind[] = [];
  let target: string | null = null;

  switch (action.kind) {
    case 'freePlay': {
      kinds = freePlayStraights(s, p.id, card);
      s.loose.push(card);
      break;
    }
    case 'build': {
      const loose = takeLoose(s, action.loose ?? []);
      if (!loose) return 'NO_SUCH_CARD';
      const owner = action.forPartner ? partnerOf(s, p.id) : p.id;
      if (!owner) return 'NO_PARTNER';
      if (loose.length === 0 && !action.forPartner) return 'SINGLE_CARD_BUILD';
      const value = v + total(loose);
      if (value > 10) return 'OVER_TEN';
      const b: Build = { id: `b${s.nextBuildId++}`, value, groups: [[...loose, card]], open: [], owner, mustCapture: false };
      s.builds.push(b);
      target = b.id;
      break;
    }
    case 'add': {
      const loose = takeLoose(s, action.loose ?? []);
      if (!loose) return 'NO_SUCH_CARD';
      const b = targetPile(s, action.target, p.id);
      if (!b) return 'NO_SUCH_PILE';
      if (!sameSide(s, b.owner, p.id) || b.mustCapture) return 'NOT_YOURS';
      if (total(b.open) + v + total(loose) !== b.value) return 'WRONG_TOTAL';
      b.groups.push([...b.open, ...loose, card]);
      b.open = [];
      target = b.id;
      break;
    }
    case 'raise': {
      const loose = takeLoose(s, action.loose ?? []);
      if (!loose) return 'NO_SUCH_CARD';
      const b = s.builds.find((x) => x.id === action.target);
      if (!b) return 'NO_SUCH_PILE';
      if (b.owner === p.id) return 'OWN_BUILD';
      if (isLocked(b) || b.open.length > 0 || b.mustCapture) return 'LOCKED';
      const owner = action.forPartner ? partnerOf(s, p.id) : p.id;
      if (!owner) return 'NO_PARTNER';
      const value = b.value + v + total(loose);
      if (value > 10) return 'OVER_TEN';
      b.groups[0]!.push(...loose, card);
      b.value = value;
      b.owner = owner;
      target = b.id;
      break;
    }
    case 'capture': {
      const loose = takeLoose(s, action.loose ?? []);
      if (!loose) return 'NO_SUCH_CARD';
      const looseGroups = loose.length > 0 ? groupInto(loose, v) : [];
      if (!looseGroups) return 'WRONG_TOTAL';
      let b: Build | null = null;
      let single: Card | null = null;
      if (action.target !== undefined) {
        b = s.builds.find((x) => x.id === action.target) ?? null;
        if (!b) {
          const i = s.loose.findIndex((c) => c.id === action.target);
          if (i < 0) return 'NO_SUCH_PILE';
          single = s.loose.splice(i, 1)[0]!;
          if (cardValue(single) !== v) return 'WRONG_TOTAL';
        } else {
          if (b.open.length > 0) return 'INCOMPLETE';
          if (b.value !== v) return 'WRONG_TOTAL';
        }
      } else if (loose.length === 0) {
        return 'NO_SUCH_PILE';
      }
      target = b?.id ?? single?.id ?? null;

      // 4 hands: a capture of the partner's build waits for the owner's "Leave it".
      if (b && b.owner !== p.id && sameSide(s, b.owner, p.id)) {
        const code = endOfTurnChecks(s, p, b.id);
        if (code) return code;
        s.pending = { capturer: p.id, owner: b.owner, buildId: b.id, card, looseGroups };
        s.phase = 'leaveIt';
        s.lastTurn = null;
        ev.push({ type: 'played', player: p.id, card, action: action.kind, target, auto });
        ev.push({ type: 'awaitingLeaveIt', capturer: p.id, owner: b.owner, buildId: b.id });
        return null;
      }
      const taken = [...(b ? [...b.groups.flat()] : []), ...(single ? [single] : []), ...loose];
      if (b) s.builds = s.builds.filter((x) => x !== b);
      p.captured.push(...taken, card);
      s.lastCapturer = p.id;
      kinds = missedPickups(s, p.id, v);
      ev.push({ type: 'played', player: p.id, card, action: action.kind, target, auto });
      ev.push({ type: 'captured', player: p.id, count: taken.length + 1 });
      break;
    }
  }

  const code = endOfTurnChecks(s, p, null);
  if (code) return code;
  if (action.kind !== 'capture') ev.push({ type: 'played', player: p.id, card, action: action.kind, target, auto });
  s.lastTurn = { player: p.id, kinds: auto ? [] : kinds };
  nextTurn(s, p.id, ev);
  return null;
}

/** Every number started this turn is complete, every pile built up for capture was captured, and round 1 of 2 hands has one build each. */
function endOfTurnChecks(s: KhasinoState, p: KhasinoPlayer, capturing: string | null): RejectionCode | null {
  const rest = s.builds.filter((b) => b.id !== capturing);
  if (rest.some((b) => b.open.length > 0)) return 'INCOMPLETE';
  if (rest.some((b) => b.mustCapture)) return 'MUST_CAPTURE';
  if (s.mode === 'twoHands' && s.round === 1 && rest.filter((b) => b.owner === p.id).length > 1) return 'ONE_BUILD';
  return null;
}

/** Callable straights in a free play of `card`, judged on the table before it goes down. */
function freePlayStraights(s: KhasinoState, player: PlayerId, card: Card): StraightKind[] {
  const kinds: StraightKind[] = [];
  const mine = s.builds.filter((b) => sameSide(s, b.owner, player));
  if (s.mode === 'twoHands' && s.round === 1 && mine.length > 0) kinds.push('freePlayRoundOne');
  const pool = [...s.loose, ...othersTops(s, player), card];
  if (mine.some((b) => canMake(pool, b.value))) kinds.push('freePlayWithBuild');
  const v = cardValue(card);
  if (s.builds.some((b) => b.value === v) || canMake(s.loose, v)) kinds.push('freePlayCouldCapture');
  return kinds;
}

/** After capturing a `value`: loose cards or other players' top cards that still make it. */
function missedPickups(s: KhasinoState, player: PlayerId, value: number): StraightKind[] {
  return canMake([...s.loose, ...othersTops(s, player)], value) ? ['missedPickup'] : [];
}

function resolvePending(s: KhasinoState, p: KhasinoPlayer, leave: boolean, ev: Events): RejectionCode | null {
  if (s.phase !== 'leaveIt' || !s.pending) return 'WRONG_PHASE';
  const pend = s.pending;
  if (p.id !== pend.owner) return 'NOT_YOUR_TURN';
  const b = s.builds.find((x) => x.id === pend.buildId)!;
  const capturer = s.players.find((pl) => pl.id === pend.capturer)!;
  s.pending = null;
  s.phase = 'play';
  if (leave) {
    b.groups.push([pend.card], ...pend.looseGroups);
    s.lastTurn = { player: capturer.id, kinds: [] };
    ev.push({ type: 'leftIt', player: p.id, buildId: b.id });
  } else {
    const taken = [...b.groups.flat(), ...pend.looseGroups.flat()];
    s.builds = s.builds.filter((x) => x !== b);
    capturer.captured.push(...taken, pend.card);
    s.lastCapturer = capturer.id;
    s.lastTurn = { player: capturer.id, kinds: missedPickups(s, capturer.id, b.value) };
    ev.push({ type: 'captured', player: capturer.id, count: taken.length + 1 });
  }
  nextTurn(s, capturer.id, ev);
  return null;
}

// --- Turns, rounds and the end -------------------------------------------------

function nextTurn(s: KhasinoState, from: PlayerId, ev: Events): void {
  if (s.players.every((p) => p.hand.length === 0)) {
    endRound(s, from, ev);
    return;
  }
  const i = s.players.findIndex((p) => p.id === from);
  s.turn = s.players[(i + 1) % s.players.length]!.id;
  startTurn(s);
}

function endRound(s: KhasinoState, last: PlayerId, ev: Events): void {
  if (s.mode === 'twoHands' && s.round === 1) {
    if (s.builds.length > 0) {
      buildsLeft(s, ev);
      return;
    }
    s.round = 2;
    deal(s, s.stock.length / 2, 2, ev);
    const i = s.players.findIndex((p) => p.id === last);
    s.turn = s.players[(i + 1) % 2]!.id;
    startTurn(s);
    return;
  }
  s.phase = 'lastCall';
  s.turn = null;
  s.progress = null;
  ev.push({ type: 'lastCall' });
}

/** The last-call window is over: loose cards go to the last capturer, builds left are straights, then the score. */
function close(s: KhasinoState, ev: Events): RejectionCode | null {
  if (s.phase !== 'lastCall') return 'WRONG_PHASE';
  const last = s.players.find((p) => p.id === s.lastCapturer);
  if (last && s.loose.length > 0) {
    ev.push({ type: 'swept', player: last.id, count: s.loose.length });
    last.captured.push(...s.loose);
    s.loose = [];
  }
  if (s.builds.length > 0) buildsLeft(s, ev);
  else finishGame(s, [], 'points', null, ev);
  return null;
}

/** Every side with a build still on the table loses outright. */
function buildsLeft(s: KhasinoState, ev: Events): void {
  const owners = [...new Set(s.builds.map((b) => b.owner))];
  const losing = sides(s).flatMap((side, i) => (side.some((id) => owners.includes(id)) ? [i] : []));
  const straight = { kind: 'buildLeft' as const, offenders: owners, calledBy: null };
  ev.push({ type: 'straight', ...straight });
  finishGame(s, losing, 'straight', straight, ev);
}

function callStraight(s: KhasinoState, p: KhasinoPlayer, ev: Events): RejectionCode | null {
  if (s.phase !== 'play' && s.phase !== 'leaveIt' && s.phase !== 'lastCall') return 'WRONG_PHASE';
  const last = s.lastTurn;
  if (!last) return 'NO_STRAIGHT';
  if (sameSide(s, last.player, p.id)) return 'CANNOT_CALL';
  if (last.kinds.length === 0) return 'NO_STRAIGHT';
  const straight = { kind: last.kinds[0]!, offenders: [last.player], calledBy: p.id };
  ev.push({ type: 'straight', ...straight });
  finishGame(s, [sideIndex(s, last.player)], 'straight', straight, ev);
  return null;
}

function timeout(s: KhasinoState, p: KhasinoPlayer, rng: Rng, ev: Events): RejectionCode | null {
  if (s.phase === 'cut') {
    if (p.id !== s.cutter) return 'NOT_YOUR_TURN';
    const base = VALID_BASES[s.mode].find((n) => n >= s.cut.base)!;
    while (s.cut.base < base) cutBase(s, p, ev);
    return cutDone(s, p, ev);
  }
  if (s.phase === 'leaveIt') return resolvePending(s, p, false, ev);
  const turn = myTurn(s, p);
  if (turn) return turn;
  if (!s.progress!.revealed) undo(s, p, []);
  const c = candidatePlays(s, p.id, rng);
  const choices = [c.safeFreePlays, c.adds, c.captures].find((list) => list.length > 0);
  if (!choices) {
    const straight = { kind: 'noMove' as const, offenders: [p.id], calledBy: null };
    ev.push({ type: 'straight', ...straight });
    finishGame(s, [sideIndex(s, p.id)], 'straight', straight, ev);
    return null;
  }
  const move = choices[randomInt(rng, choices.length)]! as Move & { type: 'play' };
  return play(s, p, move.cardId, move.action, true, ev);
}

function forfeit(s: KhasinoState, p: KhasinoPlayer, reason: ForfeitReason, ev: Events): RejectionCode | null {
  p.status = 'left';
  ev.push({ type: 'forfeited', player: p.id, reason });
  finishGame(s, [sideIndex(s, p.id)], 'forfeit', null, ev);
  return null;
}

function sideIndex(s: KhasinoState, player: PlayerId): number {
  return sides(s).findIndex((side) => side.includes(player));
}

/**
 * Ends the game. Sides in `losing` lose outright. Of the rest, one left wins; of several, the most
 * points wins, and a tie means nobody wins.
 */
function finishGame(
  s: KhasinoState,
  losing: number[],
  reason: EndReason,
  straight: GameResult['straight'],
  ev: Events,
): void {
  const all = sides(s);
  const scores = scoreSides(s);
  const remaining = all.map((_, i) => i).filter((i) => !losing.includes(i));
  let winners: PlayerId[] = [];
  if (remaining.length === 1) winners = all[remaining[0]!]!;
  else if (remaining.length > 1) {
    const best = Math.max(...remaining.map((i) => scores[i]!.points));
    const top = remaining.filter((i) => scores[i]!.points === best);
    if (top.length === 1) winners = all[top[0]!]!;
  }
  s.result = { winners, losers: losing.flatMap((i) => all[i]!), reason, straight, scores };
  s.phase = 'gameOver';
  s.turn = null;
  s.progress = null;
  s.pending = null;
  ev.push({ type: 'gameOver', result: s.result });
}
