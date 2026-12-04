# @take2/server

Authoritative Colyseus game server. It owns the deck and every hand, validates each move through `@take2/engine`, and sends each player only what they may see.

```sh
pnpm --filter @take2/server dev     # watch mode on port 2567 (PORT to change)
pnpm --filter @take2/server test
```

`GET /healthz` returns `{ "ok": true }` for Kubernetes probes.

## Joining

- `client.create('table', { name })` makes a table. Its `roomId` is the 5-character join code (no 0, O, 1, I or L).
- `client.joinById(code, { name })` joins it. Share links as `/<code>` and normalise typed codes to upper case.
- After registering handlers, send `sync` once to get a fresh snapshot (one sent during the join can arrive before handlers exist).
- Keep `room.reconnectionToken` (for example in `sessionStorage`). After a drop or reload, `client.reconnect(token)` restores the same seat and hand. Seats are held for 2 minutes.
- Tables lock when a game starts. Reconnection still works; new players can join again once the game has finished.

## Messages

See `src/protocol.ts` for the types the client should import.

| Client sends | Payload |
| --- | --- |
| `start` | `{}`. Host only. Also starts a rematch after a finished game. |
| `move` | An engine move without `player`, e.g. `{ type: 'play', cardId: '9H', announce: true }`. |
| `sync` | `{}`. Reply is a `table` snapshot. |

| Server sends | Payload |
| --- | --- |
| `table` | `TableSnapshot`: seats, host, status, this player's `PlayerView`, `raceOpensAt`, `deadline`, `serverNow`. |
| `events` | Public `GameEvent[]` for animations and the log. Never contains hidden cards. |
| `rejected` | `{ code, reason }` with a British English reason. |

## Timing

All timers run on the server clock (`src/table.ts`, `DEFAULT_TIMINGS`):

| Timer | Default | What happens |
| --- | --- | --- |
| Countdown | 3 s | After dealing. Starting plays before it ends are refused. |
| Start tie window | 150 ms | Starting plays within this of the first one tie; one wins at random. |
| Start timeout | 15 s | Nobody started: a random player picks (and may play), a random neighbour goes next. |
| Turn | 10 s | Out of time: keep the picked card, otherwise pick (taking any penalty). |
| Disconnected turn | 10 s | Turn time for a player who has dropped. Three timed-out turns in a row forfeit the game, so a dropped player has about 30 s to come back. |
| Toss | 20 s | Out of time: two random cards are picked. |
| Round break | 10 s | Between rounds. Interstitial ads will go here. |

Randomness uses `node:crypto`. A small seeded RNG could be brute-forced from an observed deal.

## Khasino

Room type `khasino` (`src/khasino-table.ts`), joined with `{ game: 'khasino' }`. Seats 2 to 4 players; the number seated sets the mode. Messages are `KhasinoClientMessages` and `KhasinoServerMessages` in `src/protocol.ts`: `move` is any Khasino engine move without `player`, except the server's own `timeout`, `close` and `forfeit`.

| Timer | Default | What happens |
| --- | --- | --- |
| Turn | 40 s of idleness | Set with `KHASINO_TURN_SECONDS`. Every move by the player to act starts it again. Out of time: the turn is undone if it can be, then the timer plays (see CLAUDE.md). Three in a row loses the game. |
| Disconnected turn | 20 s | The same for a player who has dropped, so they have about a minute to come back before three time-outs lose the game. |
| Leave it | 5 s | 4 hands: the owner's window when their partner plays on their build. Then the capture stands. |
| Last call | 5 s | After the last card, straights can still be called. Then the game is scored. |

The snapshot's `deadlineKind` says which of these `deadline` belongs to. After a game, the winner shuffles the next one (one of the winning team, at random); after a game nobody wins, the same player shuffles again.
