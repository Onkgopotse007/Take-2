import type { Card } from '@take2/engine';
import { isLocked, partnerOf, playersToAct } from './engine';
import type { GameResult, KhasinoState, Mode, Phase, PlayerId } from './types';

export interface PublicPlayer {
  id: PlayerId;
  cardCount: number;
  capturedCount: number;
  /** The top of their captured pile: the only captured card anyone sees. */
  top: Card | null;
  status: 'playing' | 'left';
}

export interface PublicBuild {
  id: string;
  value: number;
  groups: Card[][];
  open: Card[];
  owner: PlayerId;
  locked: boolean;
  mustCapture: boolean;
}

/**
 * What one player is allowed to see: their own hand, the table, everyone's card counts and the top
 * of each captured pile. Never anyone else's hand, the stock, the cards under a top card, or whether
 * the last turn holds a straight.
 */
export interface KhasinoView {
  me: PlayerId;
  mode: Mode;
  hand: Card[];
  partner: PlayerId | null;
  players: PublicPlayer[];
  shuffler: PlayerId;
  cutter: PlayerId;
  phase: Phase;
  round: 1 | 2;
  stockCount: number;
  loose: Card[];
  builds: PublicBuild[];
  turn: PlayerId | null;
  toAct: PlayerId[];
  /** The player whose turn it is may undo (nothing taken from a captured pile yet). */
  canUndo: boolean;
  pending: { capturer: PlayerId; owner: PlayerId; buildId: string; card: Card } | null;
  cut: { taken: number; base: number };
  lastCapturer: PlayerId | null;
  result: GameResult | null;
}

export function getPlayerView(state: KhasinoState, me: PlayerId): KhasinoView {
  const self = state.players.find((p) => p.id === me);
  const pend = state.pending;
  return {
    me,
    mode: state.mode,
    hand: self ? self.hand.slice() : [],
    partner: self ? partnerOf(state, me) : null,
    players: state.players.map((p) => ({
      id: p.id,
      cardCount: p.hand.length,
      capturedCount: p.captured.length,
      top: p.captured[p.captured.length - 1] ?? null,
      status: p.status,
    })),
    shuffler: state.shuffler,
    cutter: state.cutter,
    phase: state.phase,
    round: state.round,
    stockCount: state.stock.length,
    loose: state.loose.slice(),
    builds: state.builds.map((b) => ({ ...structuredClone(b), locked: isLocked(b) })),
    turn: state.turn,
    toAct: playersToAct(state),
    canUndo: state.phase === 'play' && state.turn === me && !!state.progress && !state.progress.picked,
    pending: pend ? { capturer: pend.capturer, owner: pend.owner, buildId: pend.buildId, card: pend.card } : null,
    cut: { ...state.cut },
    lastCapturer: state.lastCapturer,
    result: state.result ? structuredClone(state.result) : null,
  };
}
