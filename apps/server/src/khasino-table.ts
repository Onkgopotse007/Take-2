import { randomInt, type Rng } from '@take2/engine';
import {
  MAX_PLAYERS,
  MIN_PLAYERS,
  applyMove,
  createGame,
  getPlayerView,
  playersToAct,
  type GameEvent,
  type KhasinoState,
  type Move,
  type PlayAction,
} from '@take2/khasino';
import type {
  KhasinoClientMove,
  KhasinoDeadlineKind,
  KhasinoServerMessages,
  KhasinoSnapshot,
  Rejection,
  ServerRejectionCode,
  TableStatus,
} from './protocol';
import { Seating } from './seating';
import { MISSED_TURNS_LIMIT, rejection, type Outbox, type Scheduler, type Timer } from './table';

export interface KhasinoTimings {
  /** How long the player to act may stay idle. Every move they make starts it again. */
  turnMs: number;
  /** The same for a player who has disconnected, so the table is not held up. */
  disconnectedTurnMs: number;
  /** 4 hands: the owner's window to tap "Leave it" when their partner plays on their build. */
  leaveItMs: number;
  /** After the last card: how long straights can still be called before the game is scored. */
  lastCallMs: number;
}

export const DEFAULT_KHASINO_TIMINGS: KhasinoTimings = {
  turnMs: 40_000,
  disconnectedTurnMs: 10_000,
  leaveItMs: 5_000,
  lastCallMs: 5_000,
};

/** The turn timer can be changed without a code change: set `KHASINO_TURN_SECONDS` on the server. */
export function khasinoTimingsFromEnv(env: Record<string, string | undefined> = process.env): KhasinoTimings {
  const seconds = Number(env.KHASINO_TURN_SECONDS);
  const turnMs = Number.isFinite(seconds) && seconds >= 5 && seconds <= 600 ? seconds * 1000 : DEFAULT_KHASINO_TIMINGS.turnMs;
  return { ...DEFAULT_KHASINO_TIMINGS, turnMs };
}

export interface KhasinoTableOptions {
  code: string;
  rng: Rng;
  scheduler: Scheduler;
  outbox: Outbox<KhasinoServerMessages>;
  khasinoTimings?: KhasinoTimings;
  onStatusChange?: (status: TableStatus) => void;
}

/**
 * One Khasino table: lobby, the authoritative game state and its timers. Transport-agnostic so
 * it can be tested with a fake clock.
 *
 * The turn timer measures idleness: it starts when a player is due to act and again after each
 * move they make, so a player working through a long turn is never cut off mid-thought.
 */
export class KhasinoTable {
  readonly code: string;
  private readonly rng: Rng;
  private readonly scheduler: Scheduler;
  private readonly outbox: Outbox<KhasinoServerMessages>;
  private readonly timings: KhasinoTimings;
  private readonly onStatusChange: (status: TableStatus) => void;
  private readonly seating: Seating;

  private game: KhasinoState | null = null;
  private timer: Timer | null = null;
  private deadline: number | null = null;
  private deadlineKind: KhasinoDeadlineKind | null = null;
  /** Who the timer is waiting on, and since when. */
  private waitingOn: string | null = null;
  private idleFrom = 0;
  /** Timed-out turns in a row, per player. */
  private missed = new Map<string, number>();
  private wins = new Map<string, number>();

  constructor(options: KhasinoTableOptions) {
    this.code = options.code;
    this.rng = options.rng;
    this.scheduler = options.scheduler;
    this.outbox = options.outbox;
    this.timings = options.khasinoTimings ?? DEFAULT_KHASINO_TIMINGS;
    this.onStatusChange = options.onStatusChange ?? (() => {});
    this.seating = new Seating(this.rng, MAX_PLAYERS);
  }

  get status(): TableStatus {
    if (!this.game) return 'lobby';
    return this.game.phase === 'gameOver' ? 'finished' : 'playing';
  }

  get playerCount(): number {
    return this.seating.count;
  }

  join(id: string, rawName: unknown): Rejection | null {
    if (this.status === 'playing') return rejection('GAME_IN_PROGRESS');
    if (this.seating.full) return { code: 'TABLE_FULL', reason: `This table is full (${MAX_PLAYERS} players).` };
    this.seating.add(id, rawName);
    this.broadcastSnapshots();
    return null;
  }

  reclaim(seatKey: unknown): string | null {
    const id = this.seating.reclaim(seatKey);
    if (id) this.setConnected(id, true);
    return id;
  }

  /** Choosing to leave mid-game loses it outright (for the team in 4 hands); a lost connection keeps the seat. */
  leave(id: string, chose = false): void {
    const seat = this.seating.seat(id);
    if (!seat) return;
    if (this.status === 'playing') {
      seat.connected = false;
      if (chose) {
        this.seating.reassignHostIfNeeded();
        this.apply({ type: 'forfeit', player: id, reason: 'left' });
        return;
      }
    } else {
      this.seating.remove(id);
    }
    this.seating.reassignHostIfNeeded();
    this.reschedule();
    this.broadcastSnapshots();
  }

  setConnected(id: string, connected: boolean): void {
    const seat = this.seating.seat(id);
    if (!seat) return;
    seat.connected = connected;
    if (!connected) this.seating.reassignHostIfNeeded();
    this.reschedule();
    this.broadcastSnapshots();
  }

  /** Host only. The first game's shuffler is random; after that the winner shuffles (one of the winning team, at random). */
  start(id: string): void {
    if (this.status === 'playing') return this.reject(id, 'GAME_IN_PROGRESS');
    if (id !== this.seating.hostId) return this.reject(id, 'NOT_HOST');
    this.seating.pruneDisconnected();
    if (this.seating.count < MIN_PLAYERS) return this.reject(id, 'NOT_ENOUGH_PLAYERS');
    const ids = this.seating.seats.map((s) => s.id);
    this.missed.clear();
    this.game = createGame(ids, this.rng, { shuffler: this.nextShuffler(ids) });
    this.onStatusChange('playing');
    this.restartIdle();
    this.reschedule();
    this.broadcastSnapshots();
  }

  move(id: string, raw: unknown): void {
    const parsed = parseKhasinoMove(raw);
    if (!parsed) return this.reject(id, 'BAD_MESSAGE');
    if (!this.game || this.status !== 'playing') return this.reject(id, 'WRONG_PHASE');
    this.apply({ ...parsed, player: id } as Move);
  }

  sync(id: string): void {
    if (this.seating.seat(id)) this.outbox.send(id, 'table', this.snapshotFor(id));
  }

  /** Replaces the game state. Used by tests to set up exact positions. */
  loadState(state: KhasinoState): void {
    this.game = structuredClone(state);
    this.restartIdle();
    this.reschedule();
    this.broadcastSnapshots();
  }

  dispose(): void {
    this.clearTimer();
  }

  snapshotFor(id: string): KhasinoSnapshot {
    return {
      code: this.code,
      you: id,
      seatKey: this.seating.keyOf(id),
      hostId: this.seating.hostId,
      seats: this.seating.publicSeats(),
      status: this.status,
      wins: Object.fromEntries(this.wins),
      game: this.game ? getPlayerView(this.game, id) : null,
      deadline: this.deadline,
      deadlineKind: this.deadlineKind,
      serverNow: this.scheduler.now(),
    };
  }

  // -------------------------------------------------------------------------

  private nextShuffler(ids: string[]): string | undefined {
    const last = this.game;
    if (!last?.result) return undefined;
    const winners = last.result.winners.filter((w) => ids.includes(w));
    if (winners.length > 0) return winners[randomInt(this.rng, winners.length)];
    return ids.includes(last.shuffler) ? last.shuffler : undefined;
  }

  private apply(move: Move): boolean {
    if (!this.game) return false;
    const result = applyMove(this.game, move, this.rng);
    if (!result.ok) {
      if ('player' in move) this.outbox.send(move.player, 'rejected', { code: result.code, reason: result.reason });
      return false;
    }
    const wasPlaying = this.status === 'playing';
    this.game = result.state;
    const finished = wasPlaying && (this.status as TableStatus) === 'finished';
    if (finished) for (const w of this.game.result?.winners ?? []) this.wins.set(w, (this.wins.get(w) ?? 0) + 1);
    // Acting in any way resets the missed-turn count and the idle timer.
    if ('player' in move && move.type !== 'timeout') this.missed.delete(move.player);
    const actor = this.actor();
    if (actor !== this.waitingOn || ('player' in move && move.player === actor)) this.restartIdle();
    this.broadcastEvents(result.events);
    this.reschedule();
    this.broadcastSnapshots();
    if (finished) this.onStatusChange('finished');
    return true;
  }

  /** The player the game is waiting on, or null (between games, or the last-call window). */
  private actor(): string | null {
    return this.game ? (playersToAct(this.game)[0] ?? null) : null;
  }

  private restartIdle(): void {
    this.waitingOn = this.actor();
    this.idleFrom = this.scheduler.now();
  }

  /** Sets the one timer that keeps the game moving when players do not act. */
  private reschedule(): void {
    this.clearTimer();
    const g = this.game;
    if (!g || g.phase === 'gameOver') return;
    const at = (kind: KhasinoDeadlineKind, ms: number, fire: () => void) => {
      this.deadline = this.idleFrom + ms;
      this.deadlineKind = kind;
      this.timer = this.scheduler.setTimeout(
        () => {
          this.timer = null;
          this.deadline = null;
          this.deadlineKind = null;
          fire();
        },
        Math.max(0, this.deadline - this.scheduler.now()),
      );
    };

    if (g.phase === 'lastCall') return at('lastCall', this.timings.lastCallMs, () => this.apply({ type: 'close' }));
    const actor = this.actor();
    if (!actor) return;
    if (g.phase === 'leaveIt') {
      return at('leaveIt', this.timings.leaveItMs, () => this.apply({ type: 'letCapture', player: actor }));
    }
    const connected = this.seating.seat(actor)?.connected;
    const ms = connected ? this.timings.turnMs : Math.min(this.timings.turnMs, this.timings.disconnectedTurnMs);
    at('turn', ms, () => this.timedOut(actor));
  }

  /** Out of time: the timer plays for them. The third time in a row loses the game. */
  private timedOut(player: string): void {
    const missed = (this.missed.get(player) ?? 0) + 1;
    if (missed >= MISSED_TURNS_LIMIT) {
      this.missed.delete(player);
      this.apply({ type: 'forfeit', player, reason: 'missedTurns' });
      return;
    }
    this.missed.set(player, missed);
    this.apply({ type: 'timeout', player });
  }

  private clearTimer(): void {
    this.timer?.clear();
    this.timer = null;
    this.deadline = null;
    this.deadlineKind = null;
  }

  private broadcastSnapshots(): void {
    for (const seat of this.seating.seats) this.outbox.send(seat.id, 'table', this.snapshotFor(seat.id));
  }

  private broadcastEvents(events: GameEvent[]): void {
    if (events.length === 0) return;
    for (const seat of this.seating.seats) this.outbox.send(seat.id, 'events', events);
  }

  private reject(id: string, code: ServerRejectionCode): void {
    this.outbox.send(id, 'rejected', rejection(code));
  }
}

// ---------------------------------------------------------------------------
// Untrusted input
// ---------------------------------------------------------------------------

const MAX_IDS = 40;
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 16;
const ids = (v: unknown): string[] | null =>
  v === undefined ? [] : Array.isArray(v) && v.length <= MAX_IDS && v.every(isId) ? (v as string[]) : null;

function parseAction(raw: unknown): PlayAction | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  const loose = ids(a.loose);
  const forPartner = a.forPartner === true;
  if (a.forPartner !== undefined && typeof a.forPartner !== 'boolean') return null;
  switch (a.kind) {
    case 'freePlay':
      return { kind: 'freePlay' };
    case 'build':
      return loose ? { kind: 'build', loose, forPartner } : null;
    case 'add':
      return loose && isId(a.target) ? { kind: 'add', target: a.target, loose } : null;
    case 'raise':
      return loose && isId(a.target) ? { kind: 'raise', target: a.target, loose, forPartner } : null;
    case 'capture':
      if (!loose) return null;
      if (a.target === undefined) return { kind: 'capture', loose };
      return isId(a.target) ? { kind: 'capture', target: a.target, loose } : null;
    default:
      return null;
  }
}

/** Validates the shape of an untrusted client move. Rule checks are left to the engine. */
export function parseKhasinoMove(raw: unknown): KhasinoClientMove | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case 'cutTake':
    case 'cutBase':
    case 'cutDone':
    case 'undo':
    case 'leaveIt':
    case 'letCapture':
    case 'callStraight':
      return { type: m.type };
    case 'pick':
      return isId(m.from) && isId(m.target) ? { type: 'pick', from: m.from, target: m.target } : null;
    case 'gather':
      return isId(m.cardId) && isId(m.target) ? { type: 'gather', cardId: m.cardId, target: m.target } : null;
    case 'combine': {
      const cardIds = ids(m.cardIds);
      return cardIds && cardIds.length > 0 ? { type: 'combine', cardIds } : null;
    }
    case 'play': {
      const action = parseAction(m.action);
      return isId(m.cardId) && action ? { type: 'play', cardId: m.cardId, action } : null;
    }
    default:
      return null;
  }
}
