# Take 2 / Crusades: multiplayer web game

A real-time multiplayer web version of Take 2 (also called Crusades), a card game played across Botswana. Players join a room by code or link, mostly on phones. Revenue later comes from ads (Google AdSense H5 Games Ads).

Use British English in all user-facing text. Do not use em-dashes in UI copy.

## Open decisions (defaults until the owner says otherwise)

- **Repo:** new GitHub repo named `take2`.
- **Domain:** `code-crunchers.com` (the owner's company, Code Crunchers Solutions; Cloudflare DNS). The game is at `https://take2.code-crunchers.com`; `cardgames.` will be a portal for the owner's games and the root the company site. Plain HTTP redirects to HTTPS; the bare IP no longer serves the game. The second game, Madagascar, is at `https://madagascar.code-crunchers.com` (DNS only A record added 2026-11-17).

## Stack

- **Monorepo** (pnpm workspaces), TypeScript everywhere.
  - `packages/engine`: pure rules engine. No I/O, no randomness except through an injected RNG. Fully unit tested (Vitest).
  - `apps/server`: Colyseus game server (Node 20+). Authoritative: it owns the deck and all hands, validates every move, and sends each player only their own cards.
  - `apps/client`: Vite + React, mobile-first, installable PWA, light on data.
- **Deployment:** k3s on an Oracle Cloud VM (details below), arm64 images.

## Build order

1. **Engine.** State + move -> new state or a typed rejection. One test per rule below, plus full simulated games with a seeded RNG. Done when every rule in this file has a passing test.
2. **Server.** Rooms with join codes, reconnect on dropped connections, server-clock start race, hidden hands.
3. **Client.** Lobby, table view, hand, pick button, announce button, call-out button, suit picker for 8s, toss screen.
4. **Deploy** to the VM (see Deployment).
5. **Ads** (after a domain exists): interstitial between rounds, optional rewarded ad for cosmetics (card backs). Never show ads during active play.

## Rules specification

This is the source of truth for the engine.

### Setup
- 2 to 10 players. One 52-card deck plus two Jokers (one red, one black).
- Deal 4 cards each. Remaining cards form the draw pile.
- Turn one card face up as the base. It must be an ordinary card: if it is A, 2, 7, 8, J, Joker or K, bury it in the draw pile and draw another.

### Card types
- **Ordinary cards:** 3, 4, 5, 6, 9, 10, Q. Also K when 3 or more players remain.
- **Action cards:** A, 2, 7, 8, J, Joker. Also K when exactly 2 players remain.
- A K can never be the base card or a check card, regardless of player count.

### Starting play
- No fixed first player. Any player holding an ordinary card matching the base's suit or number may play first. The first valid play received by the server wins; ties are broken at random.
- One against one (2 players), any card that would be valid on the base may start, action cards included, and its effect applies (a 7 plays again, a 2 makes the other pick 2, an 8 names a suit).
- If nobody plays a starting card within the start time limit (including when nobody can), a random player starts by picking one card from the draw pile. They may play it if it is valid, as after any pick. A random neighbour of theirs then takes the next turn, which sets the direction.
- No fixed direction. After the first play, whichever neighbour of the starter (left or right) acts first, by playing or picking, sets the direction.

### A turn
- Play exactly one card, or pick exactly one card. Never more than one card per turn.
- A normal play must match the top card's suit or number (8s are the exception, see below).
- A player may pick even when holding a playable card.
- After picking, the player may play the picked card if it is valid, and no other card. Otherwise the turn ends.
- Each turn has a 10 second limit. When it runs out, the player keeps a card they just picked, otherwise a card is picked for them (taking any pending penalty).

### Action cards
| Card | Effect |
| --- | --- |
| A | Blocks a 2 or Joker played against you, in any suit or colour. When not blocking, it must match suit or number. |
| 2 | Next player picks 2 and misses their turn, unless they block or stack. |
| 7 | Skips the next player. With 2 players: play again. |
| 8 | Playable on any card during your turn. The player names the suit to be played next. Not playable when facing an unblocked 2 or Joker. |
| J | Reverses direction. With 2 players: play again. |
| K | With 2 players: play again. With 3+ players: ordinary card. |
| Joker | Next player picks 5 and misses their turn, unless they block or stack. |

- A Joker played normally (not stacking) can go on any card of its own colour.

### Stacking and blocking
- Facing a 2 or Joker, a player may: block with an Ace (any suit), stack a 2 or Joker (any suit or colour), or take the penalty (pick the total and miss the turn).
- Penalties accumulate: each 2 adds 2, each Joker adds 5. Example: 2 then Joker = pick 7.
- What may be played next:
  - After an Ace block: same suit as the Ace, or another Ace, which changes the suit to its own (8s are still allowed).
  - After a taken stack topped by a 2: same suit as that 2, or another 2.
  - After a taken stack topped by a Joker: same colour as that Joker, or another Joker.

### Announcements
- A player must announce "2 cards" or "1 card" before playing the card that leaves them with that many.
- If they don't, any other player may call them out until play returns to them. Penalty: pick 2.
- A wrong call-out is refused. The caller is not penalised.
- UI: an announce button before playing, and a call-out button on other players. Neither gives hints: the announce button never lights up when it is needed, and nothing shows who can be called out. Players must notice themselves. The server never sends who is callable.

### Forfeits
- A player whose turn timer runs out three turns in a row forfeits the game. Acting in any way (even just picking) resets the count.
- Leaving the table during a game also forfeits it.
- A forfeiting player is out: their cards go under the draw pile, a penalty they were facing lapses (the next player follows the stack as if it had been taken), and play passes on. If only one player is left, they win.

### Ending a round
- A player **checks** by playing their last card when it is an ordinary card (never an action card or K).
- **Card on air:** if a player's last card is an action card, they play it and hold zero cards. On their next turn they must pick one card, then play normally: check if valid, play an action card (staying on air), or keep it.
- If another player checks while someone is on air, the on-air player draws one card, which counts towards their points.

### Scoring
- When a player checks, every other player totals their hand. Points do not carry between rounds.

| Card | Points |
| --- | --- |
| 2 to 7, 9, 10 | Face value |
| J, Q, K | 10 |
| A | 11 |
| 8 | 24 |
| Joker | 50 |

- Over 15: eliminated. Under 15: survives.
- Exactly 15: **toss**. The hand is ignored. Lay out 4 face-down cards from a fresh, separate deck, at least one of which is an 8 or Joker. The player picks 2. Under 15 survives, over 15 is out, exactly 15 tosses again.

### Winning
- Survivors play another round until one player remains, who wins.
- If every other player is eliminated in one round, the checker wins.
- With 2 players left, the game ends as soon as one checks; the checker wins.

### Running out of cards
- When the draw pile is empty, shuffle the played cards except the top base card into a new draw pile.
- If there still aren't enough cards for a pick, the player picks whatever is available and play continues.

## Game modes

The host picks the rules in the lobby, or on the results sheet before a rematch. **Classic** is the rules specification above. **Mma T's house rules** (the owner's mother's) change only what is listed here:

- **No Jokers.** One 52-card deck. 2s are the only penalty cards (blocked by an Ace, stacked with a 2).
- **Any card can check.** A player's last card ends the round whatever it is, action cards and K included, so nobody is ever on air. A last 8 checks on any card and names no suit, but still cannot be played against an unblocked 2.
- **Scoring.** 16 or less survives, 17 or more is eliminated. There is no toss.
- **Winning.** The first player to check in a game is the only one who can win it. They must keep checking each round until every other player is eliminated (with 2 players left, their check wins, as in classic). If anyone else checks first, the game is void: no winner, nobody is eliminated, and the host starts a new game. If that player leaves, the game is also void. Anyone else leaving is out as usual.
- The table shows who is going for the win, and keeps a tally of wins for as long as it stays open (void games count for nobody; the tally also runs for classic games).

**No elimination** is a switch the host turns on with either set of rules. It changes only what is listed here:

- **Nobody is knocked out on points.** There is no scoring and no toss, and the game is a single round.
- **Checking finishes you.** A check is made as under the chosen rules. The checker takes the next place (the first checker wins) and leaves play. Everyone else keeps their hands and the same round carries on from the checker's play, which has its usual effect. With Mma T's rules this includes a checking action card: a 2 makes the next player pick 2, a 7 skips, a J reverses, and a last 8 names a suit.
- **The end.** The game ends when one of the last two players checks. They take the next place and the other comes after them.
- **Leaving.** A player who leaves or forfeits comes last; of several, the first to leave comes last of all. If only one player is left playing, they take the next place and the game ends.
- Mma T's first-checker rule (contender and void games) does not apply.
- Each seat shows its place once it has checked. At the end, the results show every player ranked. The first place counts in the win tally.

## Madagascar (second game)

A second card game in the same repo, at `https://madagascar.code-crunchers.com`, with the same table, lobby, join codes and look as Take 2. This section is the source of truth for it.

- **Engine:** `packages/madagascar` (reuses the cards and RNG from `packages/engine`).
- **Server:** the same server runs both games. Madagascar tables are the Colyseus room type `madagascar` (`MadagascarTable`); seats, names, the host and seat keys are shared with Take 2 (`Seating`). Join codes are unique across both games, and a join for the wrong game is refused with "Table X is a Madagascar table."
- **Client:** one app; it shows Madagascar when the address starts with `madagascar.` (in development, open the Vite address with `madagascar.localhost` in place of `localhost`), Take 2 otherwise. Its screens are in `apps/client/src/components/madagascar`.
- **Hosting:** both names are site addresses in `deploy/Caddyfile`; nothing else in Kubernetes differs.

The creator's note, shown with the rules: "We called it Madagascar, maybe because the spread of cards was ovalish, like the island."

### Setup
- 2 to 10 players. One 52-card deck, no Jokers. Only suits matter.
- The deck is shuffled and spread face down in an oval. Nobody holds cards, and there is no card in the middle.

### Matching
- Playing a card of the same suit as the top of the pile takes the whole pile except the card just played, which becomes the new pile (even when the pile was a single card). Play then passes on as normal.
- Any other card simply goes on the pile.

### Phase 1: the oval
- After the countdown, the fastest player turns any card in the oval and plays it. Either neighbour of the starter plays second, and whoever does sets the direction (one against one, the other player just goes next).
- On their turn a player turns any face-down card of their choice and plays it, blind. Nobody can see which card is where.
- The phase ends when the oval is empty.

### Between the phases
- Everyone with no cards shares the next place (usually 1st).
- If fewer than 2 players still hold cards, the game ends. Otherwise phase 2 starts with the same pile, and the turn goes to whoever was next, skipping anyone who has finished.

### Phase 2: hands
- On their turn a player plays any card of their choice from their hand. The matching rule still applies.
- Emptying your hand takes the next place. A last card that matches picks up the pile, so the player stays in.
- The game ends when only one player still holds cards; they come last.

### Deadlock
- If the pile is a single card and every play matches it (so the pile never grows) for two full trips round the table (2 x the players still holding cards), the game ends and the players left are ranked by fewest cards, equal counts sharing a place. Any play that does not match resets the count. There is no points system.

### Leaving and places
- A player who leaves or misses 3 turns in a row comes last; of several, the first to leave comes last of all. Their cards leave the game. If only one player is left, they take the next place.
- Shared places use competition ranking (two sharing 1st are followed by 3rd). The results show everyone ranked; everyone in first place gets a win in the table's tally.
- Turn timer 10 seconds: on time-out a random card is turned (phase 1) or played from the hand (phase 2).

## Khasino (third game)

Known across Botswana as casino. The public name is **Khasino** everywhere (title, address, app name) so the ad network does not read it as gambling; the rules text says "Known across Botswana as casino. No money, no betting." Address: `https://khasino.code-crunchers.com`. Engine `packages/khasino`, room type `khasino`, screens in `apps/client/src/components/khasino`, otherwise wired like Madagascar. This section is the source of truth for it.

### Modes and deck
- 40 cards: Ace to 10 in four suits. An Ace counts as 1. Builds go up to 10.
- **2 hands:** 1 v 1, two rounds. **3 hands:** 1 v 1 v 1, one round. **4 hands:** 2 v 2, partners opposite, one round.
- Nobody knows anyone else's hand, partners included, and there is no way to show it.

### Dealing
- The **shuffler** is random for the first game, then the winner (in 4 hands, the winning team chooses which of them). After a game nobody wins, the same shuffler shuffles again. The **cutter** is the next player clockwise. Play is clockwise, from the cutter round to the shuffler.
- The cutter may take up to 4 cards for themselves and lay up to 4 base cards face up, one at a time and in any order, blind (each card is random; they see it once it is taken or laid). Their cards count towards their hand; the shuffler deals the rest.
- The cards dealt into hands (cutter's included) must divide equally: 3 hands base 1 or 4 (13 or 12 each), 4 hands base 0 or 4 (10 or 9 each).
- **2 hands, round 1:** base plus hands is 20 cards, so base 0, 2 or 4 (10, 9 or 8 each). **Round 2:** the other 20 cards are dealt 10 each, with no cutting and no base. Loose cards and captured piles carry over; a build left at the end of round 1 is a straight.

### A turn
- A player plays exactly one card from their hand. Before it, they may pick top cards from captured piles (see below).
- **Free play:** put the card down loose on the table.
- **Build:** the hand card plus one or more loose table cards totalling a number makes a build of that number, owned by that player. The builder (or, in 4 hands, their partner) must hold that number, but this is never checked when building (see straights).
- **Add to a build** owned by you or your partner: a hand card, alone or with loose table cards or picked cards, totalling its number.
- **Raise:** another player may put a card (with loose table cards if they like) on an unlocked build to make a bigger number. It becomes the raiser's build. An unlocked raise can itself be raised. Nobody can raise their own build.
- **Locked:** a build is locked once it holds its number twice (for example 5 + 3 and 6 + 2, or 5 + 3 and an 8). A locked build cannot be raised.
- **Reef:** playing a card equal to your own build's number onto it without capturing. A player holding two or more of that number chooses reef or capture.
- **Capture:** playing a card equal to a build's number, or to a loose card, takes that pile, whoever owns it. Only that pile is taken. Captured cards go face down on top of the player's one captured pile (one per player, also in 4 hands); only its top card shows.
- **2 hands, round 1:** a player may own only one build at a time, and capturing an opponent's build while owning one is allowed.

### Picking from captured piles
- Before playing their card, a player may take the top card of another player's captured pile (opponent's or partner's, never their own) to add to a build they or their partner own, alone or with their hand card, or to build up a pile they are about to capture.
- Only the top card is ever shown. Nobody looks under it.
- A number never takes two cards from the same captured pile, even with another pile in between (a 3 from player 1, a 4 from player 2, then back to player 1 is not allowed while that number is unfinished). Once the number is complete, every pile is free again, so a card that makes the number by itself (a 7 towards a 7) frees the card under it.
- A picked card cannot start a build. A single loose card already of that number counts as a pile, so picking towards it is allowed.
- Loose cards can be moved onto a pile the same way, or put together into a pile of their total to capture that turn. The player can undo, putting the table and captured piles back as they were at the start of the turn. So that undo cannot be used to look under a top card, the card under a taken card stays face down until the number it went into is complete; once such a card has been turned up, the turn can no longer be undone.

### Straights
A straight loses the game outright for the player, or the team in 4 hands. The other side wins; in 3 hands the game ends and the higher scorer of the other two wins (a tie means nobody wins). There are two kinds.

**Caught at the end (by the game):** a build still on the table at the end of round 1 of 2 hands or the end of the game is a straight for its owner. If both sides have one, nobody wins (2 and 4 hands); in 3 hands, if two players have one, the third wins. This is how a build of a number nobody on that side held is caught; until then an opponent may still capture it.

**Called out (by players):** every player has a Straight button. Nothing shows when a straight is there, and the server never sends who can be called. A call is open until the next player plays their card. After the last card of the game, calls stay open for a few seconds before the game is scored. A correct call ends the game; a wrong call is refused and costs nothing. Callable straights:
- Before capturing, not first building up the pile with every loose table card and top captured card (not your own) that makes its number. Example: capturing a 10 while a 6 and a 4 sit on top of other players' piles.
- While you or your partner own a build, free playing when loose table cards or top captured cards, with or without the card played, could have made that number.
- Free playing a card that could have captured: free playing a 5 when a loose 5 is on the table, or when a loose 2 and 3 could have been built into a 5 and captured.
- **2 hands, round 1:** free playing while owning a build.

### 4 hands: "Leave it"
- When a player plays a matching card on their partner's build, the owner has 5 seconds to tap "Leave it". If they do, the card goes onto the build as a reef instead of capturing it.

### End and scoring
- Loose cards left at the end go to the last player to capture. Then straights at the end are checked.
- Each player or team counts their captured cards (2 hands: both rounds together):

| What | Points |
| --- | --- |
| Most spades | 2 |
| Most cards | 2 |
| Each Ace | 1 |
| 10 of diamonds | 2 |
| 2 of spades | 1 |

- A tied stat scores for nobody. Most points wins; a tie for most points means nobody wins. The table keeps a win tally as the other games do.

### Timer and leaving
- Turn timer 40 seconds of idleness, set on the server by configuration (no code change): `KHASINO_TURN_SECONDS` on the `take2-server` Deployment. A player who has disconnected gets 20 seconds instead. Every action during a turn (taking a card, moving a card) starts the 40 seconds again. On time-out the turn is undone if it still can be, then the server plays for the player: a random free play if free play is allowed and not a straight, otherwise a random card added to their build if one fits, otherwise a random capture. A move made by the timer cannot be called out. If none of these is possible, the player has no move that is not a straight: it counts as a straight and they lose.
- Three time-outs in a row, or leaving the table, loses outright (the team in 4 hands), with the same result as a straight.

## Deployment

### VM
- Oracle Cloud, `uk-london-1`, shape `VM.Standard.A1.Flex` (4 Ampere cores, 24 GB), Ubuntu 24.04 **aarch64**.
- SSH: `ssh -i ~/.ssh/instapula_uk ubuntu@140.238.81.209`
- Disk: about 33 GB free.

### Shared cluster: do not disturb
- k3s is already running another project in the `instapula` namespace. Never modify anything outside the `take2` namespace.
- Traefik and k3s servicelb are disabled. Do not re-enable them or change the k3s config.
- Docker 29 is installed; Docker Compose is not. Use k3s, not Compose.

### Plan
- All game resources live in namespace `take2`.
- A Caddy Deployment with `hostPort` 80 and 443 fronts the game: serves the client files and proxies WebSocket traffic to the server Service. Caddy gets the HTTPS certificate for `take2.code-crunchers.com` itself (HTTP-01/TLS-ALPN), so the Cloudflare record must stay **DNS only**.
- **`development` is live.** Every merge to it runs `.github/workflows/deploy.yml`: CI, then arm64 images built on GitHub's ARM runners and pushed to `ghcr.io/onkgopotse007/take2-{server,web}:<commit>` (public packages), then a release through the `production` environment. Releases end games in progress.
- Releases log in to the VM as `take2-deploy`, whose key is forced to run `take2-release <sha>`: it pulls both images first (one sudo-allowed command), then patches the take2 deployments via the `take2-deployer` service account (read and patch deployments in `take2` only). See `deploy/README.md`.
- `deploy/deploy.sh` is the admin path from the owner's Mac (build, `docker save | k3s ctr images import`, apply manifests). Use it when the Kubernetes setup changes.

### Firewall (must be opened before the game is reachable)
- VM iptables: ACCEPT rules for TCP 80 and 443 sit before the final REJECT rule, both live and in `/etc/iptables/rules.v4` (done 2026-10-20; backup `rules.v4.bak-take2-*`). **Never run `sudo netfilter-persistent save`**: it would write k3s's live KUBE-* rules into the saved file and restore stale ones on reboot, breaking cluster networking for every project. Edit `rules.v4` directly instead.
- Oracle console: add ingress rules for TCP 80 and 443 to the security list of VCN `instapula-uk`.
