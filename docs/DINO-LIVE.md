# Dino Live

A persistent shared dinosaur industry, alongside the existing offline Dino Tycoon and Zoo Tycoon games.

## Current foundation

The server runs separate instances of the existing simulation. A world routes validated commands to each player's park and advances a fixed simulation step. The browser save format is unchanged.

The Supabase migration adds private worlds, membership and v2 park checkpoints. The lobby verifies Supabase Auth tokens before listing, creating or joining worlds. Only the server can access the database; invitation codes are generated randomly and stored as SHA-256 digests. Save the invitation when creating a world; rotation/recovery is not implemented yet.

## Run the development lobby

Node.js 20+; no npm dependencies. Apply the SQL migration in `supabase/migrations/` to your own Supabase project (the hosted Dino-Live project already has it).

Set these environment variables using the project's API settings:

- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SECRET_KEY` (server only; never commit or expose in browser code)
- `DINO_LIVE_ORIGIN` (optional exact browser origin for cross-origin requests)

Run:

```sh
node server/live/http.cjs
node --test tests/live-*.test.cjs
```

The lobby listens on `127.0.0.1:8787` by default. `HOST` and `PORT` are configurable. The server is not ready for public deployment; add HTTPS, request throttling, monitoring and integration tests first.

| Route | Method | Body |
|---|---|---|
| /health | GET | None |
| /worlds | GET | None |
| /worlds | POST | name, parkName, optional maxPlayers (2–20) |
| /worlds/join | POST | invite, parkName |

All world routes require an authenticated Supabase access token in the Authorization header. Create returns a world ID and invitation; join returns the world ID. The lobby does not yet initialise or restore simulations. A park's membership is durable, but simulation checkpoints are not yet automatically persisted. No account-registration UI or multiplayer game UI has been built.

## Next milestones

1. Registration/sign-in UI and lobby integration; test with two real accounts.
2. Connect durable checkpoints to the headless engine and schedule world ticks.
3. Connect the existing 3D game to server commands and snapshots.
4. Atomic player-to-player dinosaur trades, ownership and currency ledger.
5. Joint research, contracts, licensing and consortiums.
6. First-person visits, restricted information, espionage and counter-espionage.
7. Broader supply chains and specialist businesses.

## Design rules

- Offline single-player remains available and never requires an account.
- Clients request actions; only the server decides their outcome.
- Private research and park state are not sent to other players by default.
- Use virtual currency; no real-money trading or pay-to-win.
- Limit offline exposure and irreversible griefing.
- Keep hosting portable; the static Pages site and server are separate.

VM contexts isolate the existing simulation's globals, not untrusted code. The fixed step and player limit are provisional. Before public play, add operational isolation, replay/idempotency controls, load tests and persistence failure recovery.
