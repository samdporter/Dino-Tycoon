# Dino Live

A persistent shared dinosaur industry, alongside the existing offline Dino Tycoon and Zoo Tycoon games.

## First milestone

The server runs a separate instance of the existing simulation for each park. A world owns the clock and routes validated commands to the authenticated player's park. No simulation logic is duplicated, and the browser save format is unchanged.

Run the foundation tests with Node.js 20+:

```sh
node --test tests/live-world.test.cjs
```

The runtime is currently in-process only. There is no network listener, account system, database, public lobby, automatic clock scheduler or multiplayer UI yet. Checkpoints can be produced and restored by the park adapter but are not persisted by the world.

## Next milestones

1. Durable world/park storage, authenticated sessions, private worlds and a server clock.
2. Connect the existing game UI to a server command/snapshot protocol, preserving the offline mode.
3. Atomic player-to-player dinosaur trades, ownership, and an auditable currency ledger.
4. Joint research, contracts, licensing and consortiums.
5. First-person visits, restricted information, espionage and counter-espionage.
6. Broader supply chains and specialist businesses.

## Design rules

- Offline single-player remains available and never requires an account.
- Multiplayer clients may request actions; only the server decides their outcome.
- Private research and park state are not sent to other players by default.
- Use real game assets and virtual currency; no real-money trading or pay-to-win.
- Prefer limited offline exposure and prevent irreversible griefing.
- Keep the current static Pages deployment separate from the future live server.

The current world model is a development foundation, not a public service. VM contexts separate the existing script globals, not untrusted code. Before public deployment, add persistence, authentication, rate limits, command validation, operational isolation and load tests. The simulation step and player limit are provisional.
