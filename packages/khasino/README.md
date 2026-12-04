# @take2/khasino

Pure rules engine for Khasino (known across Botswana as casino), the third game on the table. No I/O. The rules are in the "Khasino" section of the repo's CLAUDE.md.

```ts
import { createSeededRng } from '@take2/engine';
import { createGame, applyMove, getPlayerView } from '@take2/khasino';

const rng = createSeededRng(42);
let state = createGame(['thabo', 'neo', 'kago', 'mpho'], rng, { shuffler: 'mpho' });
const result = applyMove(state, { type: 'cutDone', player: 'thabo' }, rng);
if (result.ok) state = result.state;
```

- The number of players sets the mode: 2 hands, 3 hands or 4 hands (partners in seats 0 and 2, 1 and 3).
- A turn is any number of `pick` (top of another player's captured pile), `gather` (a loose card) and `combine` moves onto piles, then one `play` of a hand card: `freePlay`, `build`, `add` (a reef is an add of the card alone), `raise` or `capture`. `undo` puts the table and captured piles back; the card under a taken card stays face down (`topHidden`) until its number is complete, and once one is turned up the turn cannot be undone.
- Callable straights are worked out after each turn into `lastTurn`, which `getPlayerView` never shows. `callStraight` checks the last turn only, until the next hand card is played.
- Server moves: `timeout` (the timer plays, see CLAUDE.md), `letCapture` after the 5 second "Leave it" window, `close` after the last-call window, `forfeit`. The server restarts the turn timer after every accepted move.
- `applyMove(state, move, rng)` never mutates its input; `rng` is only used when the timer plays.
