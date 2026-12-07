# Dino Live

A persistent shared dinosaur industry, alongside the existing offline Dino Tycoon and Zoo Tycoon games.

## Current foundation

The server runs separate instances of the existing simulation. A world routes validated commands to each player's park and advances a fixed simulation step. The browser save format is unchanged.

The Supabase migration adds private worlds, membership and v2 park checkpoints. The lobby verifies Supabase Auth tokens before listing, creating or joining worlds. Only the server can access the database; invitation codes are generated randomly and stored as SHA-256 digests. Save the invitation when creating a world; rotation/recovery is not implemented yet.

## Hosted preview

The stateless lobby is deployed as the Supabase Edge Function `dino-lobby`. It uses the same lobby module as the Node server. The browser uses only a publishable key; every world request validates the user's access token before accessing the database.

Open `live.html` from the game title screen after the branch is merged and deployed. Sign-in uses a session held in memory; reloads require signing in again. Keep email confirmation enabled. In [Supabase Auth URL configuration](https://supabase.com/dashboard/project/ewpczljprkpgflasqlff/auth/url-configuration), set the Site URL to `https://samdporter.github.io/Dino-Tycoon/live.html` and add that exact URL to the redirect allowlist (and `http://127.0.0.1:8000/live.html` for local tests). Registration uses the current page URL as its email confirmation redirect.

For local preview run `python3 server.py` and open `http://127.0.0.1:8000/live.html`. It defaults to the hosted lobby. For a self-hosted backend edit `src/live/config.mjs` and the CSP connect-src in `live.html`. The Edge Function handles only the lobby, not the simulation. The official Pages frontend connects to `https://dino-live.onrender.com` (Frankfurt, free plan, one instance, manual deployments). This is an invite-based preview, not a production availability guarantee. Free hosting sleeps when idle; do not run a local simulation against the same database concurrently. Add account and world creation throttling, invitation rotation, password recovery and operational monitoring before broad public use.

## Run the development lobby

Node.js 22.12+; no npm dependencies. Apply the SQL migration in `supabase/migrations/` to your own Supabase project (the hosted Dino-Live project already has it).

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

All world routes require an authenticated Supabase access token in the Authorization header. Create returns a world ID and invitation; join returns the world ID. The Node server also runs the simulation runtime. The lobby creates persistent memberships, and the first park access initializes and saves every member's park.

## Next milestones

1. Verify registration/sign-in and the lobby with two real accounts.
2. Verify the development runtime and 3D viewer with two authenticated users; select a continuous hosting provider.
3. Expand server-validated commands to the rest of the existing game UI.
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

## First playable park preview

Use the local Node server above and, in a second terminal, run:

```sh
python3 server.py
```

Open `http://127.0.0.1:8000/live.html`, sign in, create or join a world, and select **Open park**. The local browser uses the hosted lobby and the local simulation server at port 8787. To share the simulation across devices, deploy that Node server to an HTTPS host and configure the frontend's `simulationUrl` and CSP allowlist, and the server's `DINO_LIVE_ORIGIN`. Do not expose a raw HTTP service or server secret publicly.

The preview uses the original renderer in a separate page, without the single-player save system or local simulation clock. It supports paths, fences, buildings/scenery, terrain painting, demolition, egg incubation, moving dinosaurs, staff hiring, ticket price and park opening/closing. The catalogue comes from the server. Drag to pan, scroll to zoom, click a tile or nearest fence edge to select it. Other gameplay commands remain disabled until implemented and validated on the server.

| Simulation endpoint | Method |
|---|---|
| /worlds/:id/park | GET |
| /worlds/:id/park/command | POST |

Only a verified world member receives their own checkpoint; other parks' names are visible, not their private data. The active world runs fixed 50 ms simulation steps, commits all parks and world time atomically every 10 seconds, and saves each accepted command before acknowledging it. After 60 seconds without park requests, the world checkpoints and pauses. Restarts resume from the last successful checkpoint, not elapsed offline time. Polling is every 10 seconds; this is a snapshot-based preview, not smooth multiplayer movement.

The database rejects stale revisions or changes to the membership set. The runtime discards uncertain state and restores the last commit. Uncommitted time can be lost after a crash or membership change. Use a single runtime per deployment for now; four active world slots and 20 members per world are provisional and not load-tested. The first-party server verifies tokens on each operation. Command replay/idempotency, rate limiting, world owner controls and full security/load testing are still required for public play. Do not automatically retry a command after an ambiguous network failure; refresh the park first.

The existing single-player game is independent. The new viewer does not load localStorage/IndexedDB save code and never advances the simulation itself.

## Docker preview and local-agent handoff

Docker Compose builds the static site and Node simulation from the same checkout. The frontend serves only public game files, and forwards /live-api/ requests to the internal simulation container. The simulation port is not exposed. The default binding is loopback only, for development.

```sh
cp deploy/env.example .env
# Fill in the publishable and server-only keys from Supabase Settings > API Keys.
docker compose up --build -d --wait
```

Open http://127.0.0.1:8000/live.html. The hosted database is already migrated. Keep the .env local; do not paste the secret key into chat or commit it. The frontend defaults to the hosted Dino-Live Supabase project; if you change projects, update the public configuration and Content Security Policy as well.

```sh
docker compose logs -f simulation
docker compose down
```

For future external hosting, put the frontend behind HTTPS, set DINO_LIVE_ORIGIN to the exact public origin and configure Auth redirect URLs. The Compose binding is not a public hosting configuration. A public service also needs rate limits and a review of authentication, persistence and resource limits.

### Acceptance before expanding the game

- GitHub Actions: all Node, HTTP, Chromium, WebKit and container smoke tests pass.
- Two real accounts: create a world, share an invitation, join, open both parks.
- Hire staff and build a path; verify the other park's balance and assets are unchanged.
- Stop and restart the server; verify the park and world clock restore.
- Confirm single-player Continue/New game and save/restore still work, including WebKit.
- Measure memory, checkpoint size, CPU and latency with 2, 4 and 8 parks; use results to choose capacity and tick/poll/save rates.

The HTTP two-player test exercises the original simulation with fake Auth and persistence services. It does not substitute for a real Supabase end-to-end session. The container smoke test uses placeholder keys and checks startup, routing, JavaScript MIME type and private-file isolation, not production credentials. Do not merge the preview until its checks pass.

After this acceptance gate, verify the new atomic dinosaur marketplace with two actual users, then prioritise research commands before expanding to consortiums and first-person visits.

## Dinosaur trading foundation

`server/live/trade.cjs` stages a sale on copies of two parks. It checks the price, verifies the seller owns a transferable animal, checks the buyer's funds and destination enclosure using the original simulation, preserves the animal's biological attributes, and moves the agreed amount of currency from buyer to seller. Failed sales leave both active parks untouched. The receiver gets a new park-local entity ID.

The staged parks must only replace the active parks after the database commits both together. The marketplace now exposes authenticated listing, cancellation, purchase and private trade history. The database commits the accepted offer and receipt with every world checkpoint in one transaction. Duplicate open offers, self-sales, stale revisions and repeated acceptance are rejected. Initially only healthy, unclaimed, non-pregnant, non-hybrid terrestrial dinosaurs are eligible. Transport, market fees, stable global animal IDs, and marine/aviary species are future features.

### Marketplace preview

Open your multiplayer park, hatch a dinosaur in an appropriate enclosure, then list it for sale at an integer price. Another member selects a suitable enclosure tile in their own park and purchases the listing. Both balances and ownership are saved together; each participant can see their last 50 receipts. No real money is involved.

The database allows at most 20 open listings per seller. Listings do not reserve animals; a dinosaur that dies or becomes unfit for transport cannot be bought, and the seller can cancel the listing. Automatic expiration, richer sale descriptions and price discovery are not implemented. The buyer cannot choose a different price or override the seller. An ambiguous network failure requires refreshing the market and receipt history rather than blindly retrying.

`GET /worlds/:id/market` lists offers, `POST /worlds/:id/market` accepts explicit list/cancel/buy operations, and `GET /worlds/:id/market/receipts` returns only the caller's completed sales and purchases. All require a verified world member. The migration is applied to the hosted project; the Node service and client remain on the development branch until verified. Database fixture tests covered listing, duplicate rejection, ownership checks, stale commits, repeat acceptance and atomic receipts. CI tests cover the real engine transfer plus a mocked-persistence market concurrency scenario; neither substitutes for a real two-user hosted session.

## Research laboratory

The park includes the existing amber market, DNA extraction, expeditions, equipment upgrades, scientist recruitment, job cancellation, genome focus and trait splicing. The server validates explicit commands and automatically selects a scientist when no scientist ID is supplied. Research status, genomes and jobs appear only in the owner's snapshot. No changes to the existing simulation's research rules are needed.

Player-to-player amber trade is now available. The next extension is research contracts and shared research. The laboratory is not yet a shared consortium. Tests include the command boundary and an actual engine checkpoint round trip; run `node --test tests/live-research.test.cjs` for the focused suite.

## Amber supply chain

The shared marketplace accepts individual amber samples as well as dinosaurs. Excavators can list samples at their chosen price, and laboratories can purchase them without selecting an enclosure. Site, grade, acquisition day and degradation are retained; the buyer must have sufficient funds and sample storage.

Both parties' checkpoints and the sale receipt commit atomically. A listed sample is not reserved: if extracted or changed before sale, the purchase fails and the seller can cancel or relist it. The existing marketplace's limit of 20 active listings is shared across both asset types. The legacy animal ID and description columns in the database also hold amber asset identifiers and display descriptions; asset_kind and asset_metadata distinguish the types. No separate market or currency was introduced.

The amber migration is applied to the hosted Dino-Live project. Run `node --test tests/live-amber.test.cjs` for the focused engine and marketplace tests. Full browser and real-account testing remain necessary before deployment.


## Genome licensing

A laboratory can list a researched terrestrial, non-hybrid species with at least 50% genome completion. The advertised completion percentage is taken from its saved research, not supplied by the client. A buyer receives that percentage if it improves their current knowledge; the seller retains theirs. The original hatching and research progression rules apply. Both balances, both parks and the receipt are committed together.

Licences are permanent non-exclusive copies of a genome snapshot, not exclusive IP rights: recipients can resell their knowledge, and traits are not included. Each listing is sold once; a seller may relist the same species. A seller whose genome has degraded below the advertised percentage must cancel and relist. Research contracts, escrow, trait licences, royalties and consortium governance are not yet implemented.

The genome migration is applied to Dino-Live. Focused local tests: `node --test tests/live-genome.test.cjs`. The full browser market test covers both amber and genome purchases without a destination tile. Database tests and permission checks passed; real-account and local application tests are still required.


## Commissioned research and escrow

A customer posts a genome target (50–100%), reward and deadline of 15–10,080 real-world minutes (up to seven days). The reward is deducted and held in the durable contract row. Any other world member can claim an open request. Once claimed, only that laboratory can deliver the target genome and receive payment. Existing knowledge qualifies; providers retain their genome and traits. The customer's knowledge never decreases. The reward is paid even if the customer independently reaches the target after funding the contract.

Before a claim, the customer may cancel for a full refund. Unclaimed requests expire with a full refund. After a claim, abandonment or expiry is a default and triggers compensation. Deadlines use absolute UTC timestamps, independent of the paused simulation. Expired contracts cannot be delivered or claimed, and settlement is automatic on the next authenticated world access. Both checkpoint changes and contract status changes commit atomically. Ten outstanding customer requests and ten claimed jobs per provider are allowed.

The board refreshes on demand. Completed contracts remain visible to their participants. The database restricts contract operations to the trusted server. World/member deletion will require a deliberate escrow and historical-record policy; foreign keys currently prevent deleting referenced members. Only supported terrestrial non-hybrid genomes can be commissioned. Consortiums, partial payments and negotiated terms are future work.

The hosted migration is applied; run `node --test tests/live-contracts.test.cjs` for targeted tests. Local browser and real-account integration verification remain necessary.


## Continuous economic clock and defaults

Economic time is PostgreSQL's real UTC time; the park simulation can still pause. New contracts default to a 24-hour deadline, with a configurable 15-minute to seven-day window. Existing contracts retain their remaining active-time allowance, converted into an absolute deadline during migration.

For an expired unclaimed contract the customer receives all escrow back, without a penalty. For an expired or abandoned claimed contract the customer receives escrow plus compensation equal to 10% of the original reward, rounded up to whole game-currency units. The provider pays as much as their available whole-unit balance permits; the remainder persists as a debt on the contract. A provider with outstanding compensation cannot claim new research contracts until repayment. Each provider's delivered/defaulted counts and outstanding debt form a private commercial profile. Payment of compensation does not erase the default history.

Reconciliation uses the database clock and runs before serving or mutating a world when its earliest deadline has passed. It flushes dirty simulation state, settles expired contracts in deadline order, commits updated checkpoints and contract records atomically, and restores the resulting revision. No continuously running scheduler is needed: when nobody is playing the deadline still passes, but financial settlement is materialised on the next authenticated world access. Debt repayment is currently explicit and interest-free. The board refreshes on demand. Default compensation is not charged twice, and only the debtor can initiate repayment or abandonment. Full courts, negotiated penalty clauses, grace periods, external credit and public reputation scoring remain future features.

The hosted migration is applied. SQL fixture tests passed for offline expiry with ticks frozen, partial compensation, debt restrictions, repayment, abandonment and repeat settlement rejection. Local tests cover the runtime reload and browser controls. The 10% rule and seven-day maximum are provisional balancing choices.


## Research consortiums

A player can found one consortium per world, invite other parks, and accept or decline invitations. Members retain their own parks, accounts and research. The consortium has a private shared treasury, genome library and a ledger of the most recent 30 financial entries; all ledger entries persist in the database.

Contributions are voluntary and non-refundable. Multi-member treasury grants require a majority vote; a sole member can authorise their own grant. Deposits and grants conserve game currency and commit atomically with park checkpoints. Members have equal voting rights; there is no ownership-share model yet. A member can leave, retaining genome knowledge already imported, but their contributions and published research remain with the organisation. The current leader must transfer leadership before leaving; dissolution remains future work.

Members explicitly publish supported terrestrial non-hybrid genomes at 50% completion or higher. The library keeps the best published snapshot, including fractional quality. Members can import it without payment if it improves their own genome. Unpublished genomes and genetic traits are not shared. Membership grants access to the previously published library; publishing is permanent under this initial policy.

The database verifies membership, invitation consent, founder authority, balances and checkpoint revisions. All operations use server-only grants and row-level security. The hosted migration is applied, and SQL fixtures passed for membership, privacy, treasury conservation and genome import. Local regression command: `node --test tests/live-consortium.test.cjs`. Use **Refresh consortium** on the park page to see invitations and organisation state. No real money is involved.


## Consortium governance

Each member has one vote, irrespective of their financial contribution. Any member of a multi-member consortium may propose a treasury grant or nominate another member as leader. Approval requires a strict majority of **all** members, not merely votes cast. The leadership candidate must also vote in favour. A vote is final; proposals expire after 24 real-world hours. Joining or leaving cancels pending proposals because their electorate has changed.

Approved grants are paid automatically in the same database transaction as the deciding vote. Pending grants do not reserve cash; if earlier grants exhaust the treasury, the later proposal is cancelled instead of overdrawing it. Multi-member direct grants are prohibited, including grants by the leader. The single-member case retains direct authorisation.

Leadership can change by majority vote, after which the new leader controls invitations and the old leader may leave. The original founder_id database column now represents the current leader for backwards compatibility. The proposal history is private to current members; the UI displays the most recent 50 proposals, and the database retains voting records. No weighted shares, quorum negotiations, dissolution, removal votes or competing governance constitutions yet.

The hosted migration is applied. SQL fixtures passed for majority approval, duplicate-vote rejection, atomic grants, leadership transfer, membership cancellation, expiry and outsider rejection. Run `node --test tests/live-consortium.test.cjs` for focused local tests. The existing browser test now exercises the voting flow.


## Genetic patents

A laboratory that successfully splices a trait into a supported terrestrial, non-hybrid species can register that species/trait pair as a patent. The first registration wins; ownership and licence price are visible to other world members. Unregistered research remains private. The owner can change the price for future purchasers, while existing licence receipts preserve their original payment.

A permanent non-exclusive licence requires a compatible genome of at least 80% completion, sufficient funds, and no existing trait or matching splice experiment. It adds the trait to the buyer's research line, so the original simulation passes it to future hatchlings. Existing animals are unchanged. The owner retains the trait. Payment, trait acquisition and the receipt are atomic. A new splice of a patented trait is blocked for other laboratories unless licensed; prior independent research and already-running experiments are grandfathered. Purchased animals and natural breeding retain their existing traits under the original game rules.

This is a deliberately limited IP system. Patents are permanent, owner-held, world-local, and not transferable. They cover species/trait pairs, not all species or genome completion. Recurring incubation royalties and exclusive third-party licences are described below. Consortium-owned patents, expiry, infringement damages and arbitration remain future work. Patent ownership is not a legal claim about real biotechnology. The initial implementation relies on the authoritative runtime command boundary and database revision checks to prevent new unlicensed splices.

The hosted migration is applied. SQL fixtures passed for ownership, duplicate registration, stale revisions, price tampering, atomic trait acquisition and immutable receipts. Run `node --test tests/live-patents.test.cjs` for local regression tests. The patent board refreshes on demand.


## Royalties, exclusivity and commercial credit

Patent holders may offer an upfront price and a fixed royalty of 0–100,000 game-currency units per paid incubation. All matching purchased licences are charged together; existing licence terms never change. No royalty is charged for natural breeding or traded animals. The server stages the hatch command, and the database commits the egg, all royalty payments and receipts together. Insufficient funds reject the whole incubation. Exclusive licences allow only one third-party buyer, and the owner retains use. Once any licence has sold, exclusivity cannot change. Existing licences were migrated to zero royalty.

Players may fund loan offers from their cash. The offer expires after 24 real hours and refunds its principal if unaccepted. Borrowers accept the exact quoted principal, fixed interest and term. Interest is rounded up once; the term is 15 minutes to 30 days. Partial and early repayments are allowed; the fixed interest is not discounted. Maturity settles available whole-unit cash; remaining balances persist as defaulted debt. Defaults remain in commercial history after full repayment. No compounding, collateral, bankruptcy or external funding is implemented. Debtors cannot accept new loans or claim research contracts. All deadlines use UTC and settle on next authenticated world access, with research contract reconciliation preceding loan reconciliation. These are fictional game finances.

The hosted migrations are applied. The two principal SQL fixtures passed for exclusive licence consent, royalty charging, duplicate prevention, lending and offline default. Run `node --test tests/live-credit.test.cjs` for focused runtime tests. Full Node and browser tests await local verification.


## Companies and investment

A park operator can register one company per world, with a public name and business description. Exact cash is private unless the operator explicitly enables disclosure. Ownership is recorded publicly as whole shares; each company starts with 1,000 founder shares and may issue up to one million in total. A company is backed by the existing park balance, not a new wallet. An investment business can operate without tourists, purchasing stakes and lending its existing funds.

The operator proposes a fixed-size primary share issue or an integer dividend per outstanding share. Each share carries one vote; approval requires more than half of all issued shares, not just votes cast. Proposing counts as the operator's affirmative vote. Votes are final, expire after 24 real hours, and only one vote or primary offer can be pending per company. Approved issues become public all-or-nothing investment offers for a further 24 hours. A buyer must accept the quoted quantity and price, and cannot be the operator. New shares dilute existing holdings; the full payment goes into the operating park. Each issue or dividend is limited to £1 million in virtual currency.

Dividends execute automatically on the deciding vote and pay every registered holder exactly their share count multiplied by the agreed per-share amount. The full gross amount must be available, and outstanding defaulted loan or research compensation debt blocks dividends. Insufficient funds cancel rather than overdraw the distribution. Defaulted debtors cannot buy an issue. The share register, transaction receipts and cash changes are committed atomically under the world lock. Equity transfers are capital movements and do not count as operating research income. The register shows last saved cash, never private checkpoints.

This initial governance model deliberately leaves day-to-day control and the right to propose financing with the operator, even after dilution below 50%. The operator may cancel a pending proposal. There is no compulsory dividend, operator replacement, financial statement audit, separate holding-company balance sheet or insolvency protection yet. Consortium memberships remain separate and equally weighted. These are provisional game rules, not real-money investments.

Shareholders can also sell existing shares at a fixed price in all-or-nothing listings lasting 24 hours. Each shareholder may have one active listing per company; operators must retain at least one share. A secondary purchase pays the seller, not the issuing company, and does not change the total number of shares. Trading is suspended during active company ballots or primary offers so voting rights cannot change mid-proposal. Completed trades are visible only to the parties. Defaulted debtors cannot buy shares. Listings, terms, ownership, cash and receipts are server-validated.

Both hosted migrations are applied. The rollback SQL fixture at `supabase/tests/live_company_equity.sql` passed for cash conservation, share dilution, weighted voting, duplicate purchase rejection, secondary trades, voting locks, access restrictions and private balances. Run `node --test tests/live-companies.test.cjs` for the focused server tests. Browser and full local regressions must still be run. The register is accessed through **Refresh companies** in the multiplayer park.


## Industrial breeding

New multiplayer eggs freeze their genome quality and genetic traits when incubation starts. An active, non-guaranteed terrestrial egg with frozen genetics can be listed in the existing market. The buyer needs a connected hatchery with a free slot and a suitable enclosure tile, but does not need the species' genome. The purchase transfers the original egg's lineage, traits, hatch chance, remaining incubation and cold damage. It does not transfer laboratory knowledge. Royalties are charged on original paid incubation, not again on resale. Resold eggs have no recoverable incubation payment if lost, preventing repeated refunds. Legacy incubations and guaranteed starter eggs cannot be sold; they still hatch normally. An egg may hatch or spoil while listed, and then the listing must be cancelled.

Healthy, mature, fertile males can be listed for a one-off breeding service. A purchaser chooses a healthy, mature female of the same species in an adequately suitable enclosure with room for offspring. The sire stays with the seller; the fee and a pregnancy in the buyer's park commit together. A paid service initiates a pregnancy rather than rolling the ordinary chance of conception. Birth still uses the normal simulation and can be delayed by enclosure capacity or lost if the female dies or escapes. The agreed sire's effective genome quality is captured at purchase; offspring quality is averaged with the mother's as in the existing engine. Traits remain maternally inherited under the original breeding rules. The fee is not refundable. There is no physical transport, fertility cooldown, genetic disease, or formal breeding-rights licensing yet.

Multiplayer animals now have stable lineage identifiers and direct parent identifiers. A transferred egg keeps its lineage identifier when it hatches; a dinosaur keeps its lineage and parent identifiers across sales, although its local entity ID changes. Natural births record the mother and the sire used by the original simulation at birth; purchased services record the agreed foreign sire. Existing animals receive stable identifiers on first load but no invented ancestry. The owner's pedigree list is accessible from the marketplace. Egg and sire listings disclose their advertised genetic data, not the seller's full laboratory or park. There is not yet a global ancestry archive for dead animals or a full pedigree tree. Single-player behaviour and save compatibility are unchanged.

The egg and breeding-service migrations are applied to Dino-Live. Rollback fixtures at `supabase/tests/live_egg_market.sql` and `supabase/tests/live_breeding_services.sql` passed, including duplicate-sale rejection, ownership, immutable genetics and parentage, service payment and server-only RPC access. Run `node --test tests/live-breeding.test.cjs` for focused engine and runtime coverage, and the specialist marketplace browser test in both browsers. The full application suites still require local verification.


## Joint expeditions

Consortium members can propose treasury-funded expeditions at sites available to their own park. The server derives the maximum budget from the original simulation's expedition quote. Proposing casts the operator's affirmative vote; a strict majority of all current members must approve, with one vote per member. A sole member can approve immediately. Voting and launch authorisation each last 24 real hours. Membership changes cancel unlaunched projects. Treasury cash is not reserved until launch; the operator must still have an available dig team and the treasury must cover the actual cost. If the cost rises above the approved budget, launch fails and the project can be cancelled and proposed again.

A launched expedition uses an ordinary dig-team slot and the original site restrictions, simulated duration, amber grade probabilities and pristine bonus. The consortium pays the full cost, without using the operator's personal cash or research funding. The joint expedition produces amber only: fossil and donor-DNA bonuses are not awarded. Returned samples reside in a separate shared pool in the operator's checkpoint, not their private sample inventory. Members can claim individual samples without payment; each claim removes exactly one shared sample and creates a new local sample ID in the recipient's laboratory, preserving its site, grade and acquisition day. A full sample store rejects the claim. All transfers and receipts commit atomically under the world lock.

One project per consortium can be pending, in flight or awaiting sample collection. Any current member may claim any available sample (first come, first served); no fixed entitlement or allocation vote exists yet. Members must collect all returned samples before proposing another project. The pool does not decay while held in shared storage. Expedition progress follows the existing simulation clock, including its idle pause; approval deadlines follow real UTC time. A launched project remains with the consortium if the operator leaves, provided the operator remains a world member. Expulsion, world-member deletion and consortium dissolution still need explicit settlement rules.

The hosted migration is applied. The rollback SQL fixture at `supabase/tests/live_joint_expeditions.sql` passed for approval, privacy, treasury spending, stale revisions, duplicate claims, capacity and membership cancellation. Run `node --test tests/live-joint-expeditions.test.cjs` for focused engine/runtime tests. The browser test covers proposal, launch and sample collection. Application tests remain to be verified locally.


## Shared geography and freight

Every park has a stable, world-specific location on a 1,000 km square map, derived from its world and member identifiers using the versioned geography algorithm. Four fictional regions and hubs provide the initial geographic framework. The map shows park names, grid locations and distances, never another park's checkpoint or account identifier. Locations survive restarts and new members joining. They are assigned rather than chosen; overlapping coordinates are possible and do not imply shared plot ownership.

Physical market purchases include a buyer-paid NPC freight charge. The distance is the Manhattan distance between parks, with a minimum of 1 km. Rates are £100 + £2 per started 10 km for dinosaurs, £50 + £1 per started 10 km for eggs, and £15 + £1 per started 20 km for amber. Digital genome licences and abstract breeding services remain free of freight. The market displays the full price; the server rejects a mismatched freight quote. The database independently calculates the fee and deducts it atomically with the asset transfer and receipt. Freight is an explicit currency sink; the seller receives the listing price. Historical sales have no freight record.

Delivery is immediate. Hubs are landmarks, not yet route nodes or player businesses. Excavation sites, regional bonuses, selectable locations, real-time shipments, capacity, third-party carriers, insurance and visits remain future work. Dashed map lines are illustrative distance paths, not existing roads.

The hosted migration and rollback fixture for freight settlement passed. Run `node --test tests/live-geography.test.cjs` for focused geography and runtime coverage. Full application regressions remain outstanding.


## Persistent freight and carriage

Physical purchases now dispatch cargo instead of inserting it immediately into the buyer's park. The buyer pays the listing price and freight at dispatch, the seller receives the price, and the asset is held in a private database shipment record. Arrival takes 2 minutes plus 1 minute per started 100 km, measured using database UTC time. Offline parks do not need to be running for transport to arrive. The buyer collects arrived cargo into a suitable enclosure or sample store; capacity and access are checked at collection, not reserved at dispatch. Failed collection leaves the asset in storage without additional payment. Eggs, amber and dinosaurs retain the state captured at dispatch; transit and storage do not advance biological time. Genome licences and breeding services remain immediate.

A third world member can accept an unassigned carriage job before arrival, up to three simultaneously travelling shipments. The carrier receives half the freight fee (rounded down) on claiming payment after arrival, independently of buyer collection. Unassigned cargo uses NPC freight, and the remaining fee is a currency sink. This is a first transport business mechanic, not a physical vehicle simulation: carrier location, vehicle costs, route planning, insurance and service failures are not yet modelled. No cancellation, cargo expiry, membership deletion settlement or automatic collection is implemented. Shipment status and public carriage terms are visible to relevant parties; cargo itself is never sent to other clients.

The migration was applied to Dino-Live; the rollback fixture verifies all three cargo types, custody, deadline checks, fee tampering, carrier consent and payout. Full engine and browser regressions remain outstanding.

Focused tests: `node --test tests/live-shipments.test.cjs tests/live-breeding.test.cjs`. The specialist-market browser test includes a timed shipment and collection flow. SQL fixture: `supabase/tests/live_persistent_shipments.sql`.


## Visiting parks

World members can opt into visits; all existing parks are private by default. Permission and restricted tiles are saved in the owner's ordinary authoritative checkpoint, so no additional database migration is needed. The park directory uses world-local opaque geographic IDs, not account IDs. Every visit request rechecks membership and the target's current consent; the visiting client refreshes every ten seconds and returns to its own park if access is revoked or the entrance becomes inaccessible.

The visitor endpoint constructs an explicit visual scene, never sends the other player's checkpoint, and remaps object and animal IDs. The scene contains terrain, visible buildings, fences, paths and ordinary animal appearances, with no real finances, staff, genomes, research, ancestry, egg inventories, private animal names or RNG state. Hybrid animals are omitted for now. The browser builds a disposable synthetic renderer state from this data. The visual layout itself is disclosed to authorised visitors: restricted tiles are movement restrictions, not visual secrecy. Previously received visual data cannot be recalled on revocation.

Visitors use the existing street-view camera with head-relative cardinal tile steps (WASD, touch buttons, drag to look). A server-built pedestrian graph begins at the main gate and excludes restricted tiles, fences, occupied tiles, water, ditches, steep slopes and enclosures. The owner can restrict or allow a selected tile; all other disconnected paths are inaccessible. Visitors have no management commands, server-side avatar, ticket charges, movement simulation, interiors or shared interactions. Single-player controls and saves are unaffected. Browser and engine regressions require local verification.

Focused tests: `node --test tests/live-visits.test.cjs`. Browser fixtures cover owner consent, the directory, read-only first-person movement and resetting to the entrance when a path is restricted. The previous persistent-freight baseline was 332 Node and 56 tests in each browser, all passing locally.


## Industrial premises and freight businesses

Live-only buildings appear in the existing construction menu and use ordinary construction, path access and daily building upkeep. The freight depot has two vehicle bays; each vehicle costs £250 and supports one shipment at a time. Up to 20 vehicles can be owned. Disconnected or demolished depots reduce operational capacity but do not destroy fleet ownership or cancel already accepted work. A powered, connected cold-chain warehouse allows egg carriage and adds 12 amber storage slots. Dinosaur carriage also requires a connected livestock terminal. Existing connected labs and hatcheries support genetics and breeding businesses.

A third-party carrier now pays a non-refundable operating cost of one fifth of the freight fee (rounded down, minimum £1) when accepting a shipment, and receives the existing half-fee reward after arrival. The database checks the committed revision, cash, fleet, building types, job availability and active assignments atomically; the simulation checks road connectivity and power before acceptance. NPC freight and existing outstanding deliveries are unchanged. Loss of capacity after acceptance does not invalidate cargo or payment. A connected trade office enables opt-in advertising of operational service categories to world members, without disclosing finances, exact capacity or research inventories. Existing genome, breeding and finance transactions are not newly restricted.

The facility models are intentionally simple. Vehicles are inventory units rather than animated entities; transport still uses the original deterministic travel time. Insurance, player-set tariffs, actual cargo routes, vehicle maintenance and security operations remain future work.


### Commercial expansions and regional excavation

Connected, powered research labs and hatcheries can be expanded once. A commercial laboratory costs £2,000, adds two scientist slots and £25 daily upkeep; a commercial hatchery costs £1,500, adds two egg slots and £15 daily upkeep. Bonus capacity requires power and connection, while upkeep continues if disconnected. Existing research and incubation jobs retain their original state; capacity checks prevent new work when slots are unavailable. The business directory advertises commercial capability only while operational.

The six existing dig sites now have fixed locations in the four shared regions. Each park's region is derived from the authoritative world/member geography, persists across staging and restart, and provides a 20% discount before rounding on solo expeditions to local sites. All sites remain accessible subject to the original research requirements. Shared expedition budgets are unchanged. The world map shows site markers and the research menu displays the authoritative discounted expedition quote. Offline play does not load the Live industry catalogue and has no regional discount.


## Player-driven economy (Exchange, proposals, supply agreements and ledger)

World commerce extends the marketplace with funded amber purchase orders, private bilateral negotiation, recurring supply agreements, opt-in business discovery, and an auditable economic ledger. All flows reuse the world revision lock, atomic checkpoint commits, authoritative UTC deadlines, and existing simulation amber and cash primitives without altering offline Dino Tycoon or Zoo Tycoon saves.

### World Exchange

Players can post funded amber purchase orders (`GET/POST /worlds/:id/exchange`, `server/live/exchange.cjs`) specifying an optional dig site, minimum grade (1–3), degraded-sample allowance, quantity (1–20), maximum unit price, maximum freight per unit, and expiry (1–168 hours). Creating an order escrows the full maximum unit price, freight cap, and ceiling 2% exchange fee per unit from the buyer's balance. Sellers fill open orders partially or completely with matching unreserved samples, paying freight and a 2% commercial fee (half-up) from the released escrow and refunding any unused price, freight, or fee margin to the buyer. Orders expire automatically during UTC reconciliation, refunding remaining escrow. The exchange view aggregates open bids, amber asks, recent fills, and per-site and overall price-discovery metrics (`bestBid`, `bestAsk`, `spreadPct`, `medianPrice`, `vwapPrice`, `recentVolume`, `sampleSize`, `lastTradeAt`, and a `stale` indicator for thin or inactive markets).

### Direct commercial proposals

Members can negotiate private buy or sell amber offers (`GET/POST /worlds/:id/proposals`, `server/live/proposals.cjs`) with a 0.5% commercial fee (half-up). Counterparties accept, reject, cancel, or issue immutable versioned counteroffers linked by `thread_id` and incrementing `version`, superseding the prior version and releasing its holds. Buy-side proposals escrow the full quoted cost upfront; seller-initiated proposals record active sample holds in `live_asset_reservations`, preventing incompatible marketplace listings, duplicate trades, or `researchExtract` DNA extraction until released or cancelled.

### Recurring supply agreements

Parties can enter finite-duration amber delivery schedules (`GET/POST /worlds/:id/supply`, `server/live/supply-agreements.cjs`) covering 2–24 deliveries at 1–168 hour intervals with 1–48 hour grace periods and optional partial deliveries. Delivery obligations are funded individually one period at a time rather than locking multi-period capital upfront. During UTC reconciliation after the grace deadline, an unfunded obligation records a `buyer_default`, whereas a funded but undelivered obligation records a `supplier_default` and refunds the buyer's escrowed funds; either default closes the agreement. Each member tracks separate supplier and buyer commercial reliability using Laplace smoothing, `R = (s + 1) / (n + 2)` (defaulting to `0.5` with zero resolved obligations), alongside late-delivery and completed trade totals.

### Business discovery

Parks with an operational trade office and advertising enabled can publish an opt-in trade profile (`setTradeProfile`) listing `buyingTags` and `sellingTags` (`amber`, `genomes`, `eggs`, `dinosaurs`, `freight`, `breeding`) and a short business note (up to 120 characters). The business directory surfaces advertised operational services, buying/selling tags, region, and computed reliability, and lets members initiate direct commercial proposals with listed counterparties.

### Economic event ledger and freight integration

Currency-moving market, exchange, proposal, supply, and reconciliation actions append rows to `live_economic_events` (`GET /worlds/:id/economy`, `server/live/economy-ledger.cjs`), separating player-to-player transfers, escrow locks/releases, and explicit currency sinks and faucets so currency conservation can be audited across worlds. The World Economic Report summarises player-to-player trade volume, distinct trading pairs, sinks, faucets, locked escrow, active agreements, order fulfilment and contract completion rates, Herfindahl-Hirschman supplier concentration (`supplierHHI`), and an Activity feed of recent events.

Physical deliveries from purchase-order fills, accepted proposals, and supply-agreement deliveries write to `live_shipments` with `source_kind` (`sale_offer`, `order_fill`, `proposal`, `supply_obligation`) and `source_id`, routing directly into the existing third-party industrial carriage board and buyer shipment collection flow.

Migration: `supabase/migrations/20261206223000_live_player_economy.sql`. Rollback SQL fixture: `supabase/tests/live_player_economy.sql`. Focused tests: `node --test tests/live-exchange.test.cjs tests/live-proposals.test.cjs tests/live-supply-agreements.test.cjs tests/live-economy-ledger.test.cjs tests/live-economy-runtime.test.cjs tests/live-economic-scenarios.test.cjs`.


## Custody, logistics and industrial production (Batches D–F)

Physical custody, competitive third-party freight, and laboratory reagent manufacturing extend the player-driven economy on top of the existing world revision lock, atomic checkpoint commits, authoritative UTC deadlines, and `live_shipments` pipeline, leaving offline Dino Tycoon and Zoo Tycoon unaffected.

### Warehousing and custody (Batch D)

Worlds support a shared Exchange custody warehouse alongside player-operated regional warehouses (`GET/POST /worlds/:id/warehouses`, `server/live/warehouses.cjs`, `src/live/warehouses-ui.mjs`). Operators with connected cold stores or freight depots can register regional `amber_repo`, `general`, or `cold_chain` facilities in `live_warehouses` with bounded capacity and handling fees. Lots stored in `live_inventory_lots` explicitly separate `owner` (title holder), `custodian` (warehouse operator or `Exchange`), and `location` (warehouse and region).

Depositing amber or `lab_reagents` moves stock from the depositor's park into custody and pays any handling fee to the custodian. Owners can list stored lots for in-custody wholesale purchase: buyers pay the subtotal plus a 2% commercial fee (half-up), transferring ownership in `live_inventory_lots` with zero physical shipment. When an owner withdraws a lot (paying handling and selected freight), the lot releases into `live_shipments` with `source_kind = 'warehouse_withdrawal'`, routing through standard shipment transit and destination park collection.

### Competitive player-operated logistics (Batch E)

Carriers publish per-asset tariffs (`GET/POST /worlds/:id/freight`, `server/live/freight-services.cjs`, `src/live/freight-services-ui.mjs`, `live_carrier_services`) for `amber`, `egg`, `dinosaur`, and `commodity` cargo across `standard` (`2 + ceil(km / 100)` min) and `express` (`1 + ceil(km / 180)` min) speed tiers, gated by operational fleet and cold-chain/livestock facilities.

Carrier operating costs use `independentOperatingCost` based on asset kind, distance, and speed tier rather than a fraction of quoted fees, so carrier pricing and margin are decoupled. Shippers compare live quotes against the NPC fallback and book a carrier directly; booked shipments record `carrier_payout` equal to the full quoted fee, while unassigned legacy carriage retains the half-fee payout. Completed, arrived, and failed carrier deliveries feed a dedicated Laplace-smoothed freight reliability score (`carrierReliability`), tracked separately from commercial trade reliability.

### Industrial production — laboratory reagents (Batch F)

Parks with connected, powered research laboratories or cold stores run persistent, server-authoritative production jobs (`GET/POST /worlds/:id/production`, `server/live/production.cjs`, `src/live/production-ui.mjs`, `live_production_jobs`) for `lab_reagents`, respecting world-level `collaboration_preset` (`independent`, `cooperative`, `industrial`) modifiers on specialized facility cost discounts and bonus output. Completed jobs collect into `liveCommodities.lab_reagents` on the owner's park checkpoint.

In live research only, starting DNA extraction with `useReagent: true` consumes one `lab_reagents` unit from park stock, halves the extraction reagent cash cost (paid via normal research funding/cash without double-charging), and adds a `+5%` extraction success bonus. Offline Dino Tycoon ignores player reagent stock and keeps its existing research and save behaviour unchanged.

Migration: `supabase/migrations/20261207083000_live_custody_logistics_production.sql`. Rollback SQL fixture: `supabase/tests/live_custody_logistics_production.sql`. Focused tests: `node --test tests/live-warehouses.test.cjs tests/live-freight-services.test.cjs tests/live-production.test.cjs tests/live-custody-logistics-production-runtime.test.cjs`.
