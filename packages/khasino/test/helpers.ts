import { cardFromId, createSeededRng } from '@take2/engine';
import { expect } from 'vitest';
import {
  applyMove,
  modeFor,
  type Build,
  type GameEvent,
  type KhasinoState,
  type Move,
  type PlayAction,
  type RejectionCode,
} from '../src';

export interface TableSpec {
  /** Hands by player, in seating order (clockwise). The number of players sets the mode. */
  hands: Record<string, string[]>;
  /** Captured piles, bottom first (the last card is the top). */
  captured?: Record<string, string[]>;
  loose?: string[];
  /** Builds get ids b1, b2... in this order. `value` defaults to the first group's total. */
  builds?: { owner: string; groups: string[][]; value?: number }[];
  /** Defaults to 2, so the round 1 rules of 2 hands only apply when a test asks for them. */
  round?: 1 | 2;
  turn?: string;
  stock?: string[];
  lastCapturer?: string;
  shuffler?: string;
}

const val = (id: string) => (id.startsWith('A') ? 1 : Number(id.slice(0, -1)));

export function table(spec: TableSpec): KhasinoState {
  const ids = Object.keys(spec.hands);
  const builds: Build[] = (spec.builds ?? []).map((b, i) => ({
    id: `b${i + 1}`,
    value: b.value ?? b.groups[0]!.reduce((n, id) => n + val(id), 0),
    groups: b.groups.map((g) => g.map(cardFromId)),
    open: [],
    owner: b.owner,
    mustCapture: false,
  }));
  const loose = (spec.loose ?? []).map(cardFromId);
  const shuffler = spec.shuffler ?? ids[ids.length - 1]!;
  const s: KhasinoState = {
    mode: modeFor(ids.length),
    players: ids.map((id) => ({
      id,
      hand: spec.hands[id]!.map(cardFromId),
      captured: (spec.captured?.[id] ?? []).map(cardFromId),
      status: 'playing',
    })),
    shuffler,
    cutter: ids[(ids.indexOf(shuffler) + 1) % ids.length]!,
    phase: 'play',
    round: spec.round ?? 2,
    stock: (spec.stock ?? []).map(cardFromId),
    loose,
    builds,
    nextBuildId: builds.length + 1,
    turn: spec.turn ?? ids[0]!,
    progress: null,
    pending: null,
    lastTurn: null,
    lastCapturer: spec.lastCapturer ?? null,
    cut: { taken: 0, base: 0 },
    result: null,
  };
  s.progress = { picked: false, lastPick: null, start: structuredClone({ loose: s.loose, builds: s.builds, nextBuildId: s.nextBuildId }) };
  return s;
}

const rng = createSeededRng(7);

export function okWithEvents(state: KhasinoState, move: Move): { state: KhasinoState; events: GameEvent[] } {
  const r = applyMove(state, move, rng);
  if (!r.ok) throw new Error(`Expected ${JSON.stringify(move)} to succeed, got ${r.code}`);
  return { state: r.state, events: r.events };
}
export const ok = (state: KhasinoState, move: Move) => okWithEvents(state, move).state;
/** Applies the moves in order. */
export const run = (state: KhasinoState, ...moves: Move[]) => moves.reduce(ok, state);
export function rejects(state: KhasinoState, move: Move, code: RejectionCode): void {
  const r = applyMove(state, move, rng);
  expect(r.ok ? 'ok' : r.code).toBe(code);
}

export const hand = (s: KhasinoState, id: string) => s.players.find((p) => p.id === id)!.hand.map((c) => c.id);
export const captured = (s: KhasinoState, id: string) => s.players.find((p) => p.id === id)!.captured.map((c) => c.id);
export const looseIds = (s: KhasinoState) => s.loose.map((c) => c.id);
export const build = (s: KhasinoState, id: string) => s.builds.find((b) => b.id === id);
export const groupIds = (s: KhasinoState, id: string) => build(s, id)!.groups.map((g) => g.map((c) => c.id).sort());

export const play = (player: string, cardId: string, action: PlayAction): Move => ({ type: 'play', player, cardId, action });
export const freePlay = (player: string, cardId: string): Move => play(player, cardId, { kind: 'freePlay' });
export const buildWith = (player: string, cardId: string, loose: string[], forPartner = false): Move =>
  play(player, cardId, { kind: 'build', loose, forPartner });
export const add = (player: string, cardId: string, target: string, loose: string[] = []): Move =>
  play(player, cardId, { kind: 'add', target, loose });
export const raise = (player: string, cardId: string, target: string, loose: string[] = [], forPartner = false): Move =>
  play(player, cardId, { kind: 'raise', target, loose, forPartner });
export const capture = (player: string, cardId: string, target?: string, loose: string[] = []): Move =>
  play(player, cardId, target === undefined ? { kind: 'capture', loose } : { kind: 'capture', target, loose });
export const pick = (player: string, from: string, target: string): Move => ({ type: 'pick', player, from, target });
export const gather = (player: string, cardId: string, target: string): Move => ({ type: 'gather', player, cardId, target });
export const call = (player: string): Move => ({ type: 'callStraight', player });
export const timeout = (player: string): Move => ({ type: 'timeout', player });
export const leave = (player: string): Move => ({ type: 'forfeit', player, reason: 'left' });
export const close: Move = { type: 'close' };
