/** Messages between the game server and clients. Import types from here in the client. */
import type { GameEvent, GameMode, Move, PlayerView, RejectionCode } from '@take2/engine';
import type {
  GameEvent as MadagascarEvent,
  MadagascarView,
  Move as MadagascarMove,
  RejectionCode as MadagascarRejectionCode,
} from '@take2/madagascar';
import type {
  GameEvent as KhasinoEvent,
  KhasinoView,
  Move as KhasinoMove,
  RejectionCode as KhasinoRejectionCode,
} from '@take2/khasino';

/** Which game a table plays. Each has its own room type and site. */
export type GameKind = 'take2' | 'madagascar' | 'khasino';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A move as a client sends it. The server fills in `player` from the connection. */
export type ClientMove = DistributiveOmit<Exclude<Move, { type: 'nextRound' } | { type: 'forceStart' } | { type: 'forfeit' }>, 'player'>;

/** Client -> server message types. */
export interface ClientMessages {
  /** Host only: start the game (or a rematch once it has finished). */
  start: Record<string, never>;
  /** Host only, between games: which rules the next game uses. Leaving out `noElimination` keeps it as it is. */
  setMode: { mode: GameMode; noElimination?: boolean };
  move: ClientMove;
  /** Ask for a fresh `table` snapshot. Send once after registering message handlers. */
  sync: Record<string, never>;
}

/** Options for `client.create('table', ...)` and `client.joinById(code, ...)`. */
export interface JoinOptions {
  name?: string;
  /** The game the client shows. A code for the other game is refused. Older clients send none (Take 2). */
  game?: GameKind;
  /** From an earlier snapshot: rejoins that seat even if the session has expired. */
  seatKey?: string;
}

export interface Seat {
  id: string;
  name: string;
  connected: boolean;
}

export type TableStatus = 'lobby' | 'playing' | 'finished';

/** Sent as `table` to each player after every change. Contains only what that player may see. */
export interface TableSnapshot {
  code: string;
  you: string;
  /** Secret for `you` only. Keep it on the device to get back into this seat. */
  seatKey: string | null;
  hostId: string | null;
  seats: Seat[];
  status: TableStatus;
  /** Rules for the next game (and the current one, which is also in `game.mode`). */
  mode: GameMode;
  /** Whether the next game is played with no elimination (on top of `mode`). */
  noElimination: boolean;
  /** Games won at this table, by player id. Void games count for nobody. */
  wins: Record<string, number>;
  game: PlayerView | null;
  /** Server time (ms since epoch) at which starting plays open. Plays before this are refused. */
  raceOpensAt: number | null;
  /** Server time at which the current timer fires: auto-pick, forced start, toss or next round. */
  deadline: number | null;
  /** Server time when this snapshot was sent, to correct for clock differences. */
  serverNow: number;
}

export type ServerRejectionCode =
  | RejectionCode
  | MadagascarRejectionCode
  | KhasinoRejectionCode
  | 'BAD_MESSAGE'
  | 'TOO_EARLY'
  | 'BEATEN_TO_IT'
  | 'NOT_HOST'
  | 'NOT_ENOUGH_PLAYERS'
  | 'GAME_IN_PROGRESS'
  | 'TABLE_FULL';

/** Sent as `rejected` to the player whose message was refused. */
export interface Rejection {
  code: ServerRejectionCode;
  reason: string;
}

/** Server -> client message types. `events` are public and never contain hidden cards. */
export interface ServerMessages {
  table: TableSnapshot;
  events: GameEvent[];
  rejected: Rejection;
}

// ---------------------------------------------------------------------------
// Madagascar
// ---------------------------------------------------------------------------

export type MadagascarClientMove = DistributiveOmit<Exclude<MadagascarMove, { type: 'forfeit' }>, 'player'>;

/** Client -> server message types for a Madagascar table. */
export interface MadagascarClientMessages {
  start: Record<string, never>;
  move: MadagascarClientMove;
  sync: Record<string, never>;
}

/** Sent as `table` to each player of a Madagascar table after every change. */
export interface MadagascarSnapshot {
  code: string;
  you: string;
  seatKey: string | null;
  hostId: string | null;
  seats: Seat[];
  status: TableStatus;
  /** Games won at this table, by player id. Everyone sharing first place gets a win. */
  wins: Record<string, number>;
  game: MadagascarView | null;
  /** Server time at which the first card may be turned. */
  raceOpensAt: number | null;
  /** Server time at which the current timer fires. */
  deadline: number | null;
  serverNow: number;
}

export interface MadagascarServerMessages {
  table: MadagascarSnapshot;
  events: MadagascarEvent[];
  rejected: Rejection;
}

// ---------------------------------------------------------------------------
// Khasino
// ---------------------------------------------------------------------------

/** A Khasino move as a client sends it. Time-outs, closing the game and forfeits are the server's. */
export type KhasinoClientMove = DistributiveOmit<
  Exclude<KhasinoMove, { type: 'timeout' } | { type: 'close' } | { type: 'forfeit' }>,
  'player'
>;

/** Client -> server message types for a Khasino table. */
export interface KhasinoClientMessages {
  start: Record<string, never>;
  move: KhasinoClientMove;
  sync: Record<string, never>;
}

/**
 * What the current `deadline` is for:
 * - `turn`: the player to act has been idle; at the deadline the timer plays for them.
 * - `leaveIt`: 4 hands, the owner's window to tap "Leave it"; at the deadline the capture stands.
 * - `lastCall`: straights can still be called; at the deadline the game is scored.
 */
export type KhasinoDeadlineKind = 'turn' | 'leaveIt' | 'lastCall';

/** Sent as `table` to each player of a Khasino table after every change. */
export interface KhasinoSnapshot {
  code: string;
  you: string;
  seatKey: string | null;
  hostId: string | null;
  seats: Seat[];
  status: TableStatus;
  /** Games won at this table, by player id. In 4 hands both partners get a win. */
  wins: Record<string, number>;
  game: KhasinoView | null;
  deadline: number | null;
  deadlineKind: KhasinoDeadlineKind | null;
  serverNow: number;
}

export interface KhasinoServerMessages {
  table: KhasinoSnapshot;
  events: KhasinoEvent[];
  rejected: Rejection;
}
