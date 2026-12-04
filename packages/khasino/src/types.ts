import type { Card } from '@take2/engine';

export type PlayerId = string;

/** Set by the number of players: 2 hands (1 v 1, two rounds), 3 hands (1 v 1 v 1), 4 hands (2 v 2). */
export type Mode = 'twoHands' | 'threeHands' | 'fourHands';

export interface KhasinoPlayer {
  id: PlayerId;
  hand: Card[];
  /** The player's captured pile, bottom first. Only the top card (the last) is ever shown. */
  captured: Card[];
  /** `left`: left the table or timed out too often. Their side has lost. */
  status: 'playing' | 'left';
}

/**
 * A build on the table: cards totalling `value`, grouped into the sets that each make it.
 * - One group: unlocked, anyone may raise it.
 * - Two or more groups: locked (it holds its number twice).
 * - `open`: cards added this turn towards a group that is not complete yet.
 */
export interface Build {
  id: string;
  value: number;
  groups: Card[][];
  open: Card[];
  owner: PlayerId;
  /** Built up this turn by someone not on the owner's side, or combined from loose cards: it must be captured this turn. */
  mustCapture: boolean;
}

/**
 * - `cut`: the cutter takes cards for themselves and lays the base.
 * - `play`: turns.
 * - `leaveIt`: 4 hands, a player has played a matching card on their partner's build; the owner may tap "Leave it".
 * - `lastCall`: the last card has been played; straights can still be called until the server closes the game.
 */
export type Phase = 'cut' | 'play' | 'leaveIt' | 'lastCall' | 'gameOver';

/**
 * Called out by players: `missedPickup`, `freePlayWithBuild`, `freePlayCouldCapture`, `freePlayRoundOne`.
 * Caught by the game: `buildLeft` (a build on the table at the end), `noMove` (the timer found no move that was not a straight).
 */
export type StraightKind =
  | 'missedPickup'
  | 'freePlayWithBuild'
  | 'freePlayCouldCapture'
  | 'freePlayRoundOne'
  | 'buildLeft'
  | 'noMove';

/** Where the current turn has got to before the player's hand card. */
export interface TurnProgress {
  /**
   * A card that was face down at the start of the turn has been turned up, so the turn can no longer
   * be undone (otherwise taking a top card and undoing would let a player look under it).
   */
  revealed: boolean;
  /**
   * Captured piles whose top card is face down for now: a card was taken from them towards a number
   * that is not finished yet. The card is turned up when that number is complete.
   */
  hidden: PlayerId[];
  /**
   * By build id: the captured piles that cards in its unfinished number came from. One number never
   * takes two cards from the same pile; once it is complete, every pile is free again.
   */
  openFrom: Record<string, PlayerId[]>;
  /** The table and captured piles at the start of the turn, for undo. */
  start: { loose: Card[]; builds: Build[]; nextBuildId: number; captured: Record<PlayerId, Card[]> };
}

/** 4 hands: a capture of the partner's build, waiting for the owner's "Leave it". */
export interface PendingCapture {
  capturer: PlayerId;
  owner: PlayerId;
  buildId: string;
  card: Card;
  /** Loose cards captured with it, in groups that each make the number. */
  looseGroups: Card[][];
}

/** The last completed turn, and the straights it holds. Never shown to players. */
export interface LastTurn {
  player: PlayerId;
  kinds: StraightKind[];
}

export interface SideScore {
  players: PlayerId[];
  cards: number;
  spades: number;
  aces: number;
  tenOfDiamonds: boolean;
  twoOfSpades: boolean;
  points: number;
}

export type EndReason = 'points' | 'straight' | 'forfeit';

export interface GameResult {
  /** Empty when nobody wins. */
  winners: PlayerId[];
  /** Players who lost outright (a straight or leaving). */
  losers: PlayerId[];
  reason: EndReason;
  straight: { kind: StraightKind; offenders: PlayerId[]; calledBy: PlayerId | null } | null;
  /** One entry per side: each player, or each team in 4 hands. */
  scores: SideScore[];
}

export interface KhasinoState {
  mode: Mode;
  /** Seating order, clockwise. In 4 hands partners sit opposite (seats 0 and 2, 1 and 3). */
  players: KhasinoPlayer[];
  shuffler: PlayerId;
  /** The next player clockwise from the shuffler. Plays first. */
  cutter: PlayerId;
  phase: Phase;
  round: 1 | 2;
  /** Undealt cards; the next card is the last. */
  stock: Card[];
  /** Loose cards on the table. */
  loose: Card[];
  builds: Build[];
  nextBuildId: number;
  /** Whose turn it is (`play` phase), or null. */
  turn: PlayerId | null;
  progress: TurnProgress | null;
  pending: PendingCapture | null;
  lastTurn: LastTurn | null;
  lastCapturer: PlayerId | null;
  /** What the cutter has done so far. */
  cut: { taken: number; base: number };
  result: GameResult | null;
}

export type ForfeitReason = 'left' | 'missedTurns';

/** The hand card that ends a turn. Loose card ids are from the table. */
export type PlayAction =
  /** Put the card down loose. */
  | { kind: 'freePlay' }
  /** The card plus loose cards make a new build of their total. One card alone only as a build for your partner. */
  | { kind: 'build'; loose: string[]; forPartner?: boolean }
  /** Complete a group on a build your side owns (or a loose card, which becomes your build). The card alone is a reef. */
  | { kind: 'add'; target: string; loose: string[] }
  /** Put the card (and loose cards) on an unlocked build to make a bigger number. It becomes yours (or your partner's). */
  | { kind: 'raise'; target: string; loose: string[]; forPartner?: boolean }
  /** Take a build or loose card of the card's number, and any loose cards that make it, in groups. */
  | { kind: 'capture'; target?: string; loose: string[] };

export type Move =
  /** The cutter takes a random card from the deck into their hand. */
  | { type: 'cutTake'; player: PlayerId }
  /** The cutter lays a random card from the deck face up on the base. */
  | { type: 'cutBase'; player: PlayerId }
  /** The cutter is done; the shuffler deals the rest. */
  | { type: 'cutDone'; player: PlayerId }
  /** Take the top card of another player's captured pile onto a build (or a loose card, which becomes a build). */
  | { type: 'pick'; player: PlayerId; from: PlayerId; target: string }
  /** Move a loose card onto a build (or another loose card, which becomes a build). */
  | { type: 'gather'; player: PlayerId; cardId: string; target: string }
  /** Put loose cards together into a pile of their total, to capture this turn. */
  | { type: 'combine'; player: PlayerId; cardIds: string[] }
  /** Put the table and captured piles back as they were at the start of the turn. Not once a face-down card has been turned up. */
  | { type: 'undo'; player: PlayerId }
  /** Play a card from the hand. Ends the turn. */
  | { type: 'play'; player: PlayerId; cardId: string; action: PlayAction }
  /** 4 hands: the build's owner keeps it; the partner's card goes on as a reef. */
  | { type: 'leaveIt'; player: PlayerId }
  /** 4 hands: the build's owner lets the capture stand (the server sends this when the 5 seconds run out). */
  | { type: 'letCapture'; player: PlayerId }
  /** Call a straight on the last turn. */
  | { type: 'callStraight'; player: PlayerId }
  /** Server move: the player's time ran out. */
  | { type: 'timeout'; player: PlayerId }
  /** Server move: the last-call window is over; the game is scored. */
  | { type: 'close' }
  /** Server move: the player leaves. Their side loses outright. */
  | { type: 'forfeit'; player: PlayerId; reason: ForfeitReason };

export type GameEvent =
  /** The cutter took a card. Which card is only in their hand. */
  | { type: 'cutTook'; player: PlayerId }
  | { type: 'baseLaid'; card: Card }
  | { type: 'dealt'; round: 1 | 2; handSize: number }
  | { type: 'picked'; player: PlayerId; from: PlayerId; card: Card; target: string }
  | { type: 'gathered'; player: PlayerId; card: Card; target: string }
  | { type: 'combined'; player: PlayerId; cards: Card[]; target: string }
  | { type: 'undone'; player: PlayerId }
  | { type: 'played'; player: PlayerId; card: Card; action: PlayAction['kind']; target: string | null; auto: boolean }
  | { type: 'captured'; player: PlayerId; count: number }
  | { type: 'awaitingLeaveIt'; capturer: PlayerId; owner: PlayerId; buildId: string }
  | { type: 'leftIt'; player: PlayerId; buildId: string }
  | { type: 'lastCall' }
  | { type: 'swept'; player: PlayerId; count: number }
  | { type: 'straight'; kind: StraightKind; offenders: PlayerId[]; calledBy: PlayerId | null }
  | { type: 'forfeited'; player: PlayerId; reason: ForfeitReason }
  | { type: 'gameOver'; result: GameResult };

export type RejectionCode =
  | 'NOT_IN_GAME'
  | 'WRONG_PHASE'
  | 'NOT_YOUR_TURN'
  | 'CARD_NOT_IN_HAND'
  | 'NO_SUCH_CARD'
  | 'NO_SUCH_PILE'
  | 'CUT_LIMIT'
  | 'BASE_COUNT'
  | 'OWN_PILE'
  | 'EMPTY_PILE'
  | 'SAME_PILE_TWICE'
  | 'FACE_DOWN'
  | 'OWN_BUILD'
  | 'TOO_MUCH'
  | 'WRONG_TOTAL'
  | 'OVER_TEN'
  | 'NOT_YOURS'
  | 'LOCKED'
  | 'ONE_BUILD'
  | 'INCOMPLETE'
  | 'MUST_CAPTURE'
  | 'NO_PARTNER'
  | 'SINGLE_CARD_BUILD'
  | 'CANNOT_UNDO'
  | 'NO_STRAIGHT'
  | 'CANNOT_CALL';

export type MoveResult =
  | { ok: true; state: KhasinoState; events: GameEvent[] }
  | { ok: false; code: RejectionCode; reason: string };
