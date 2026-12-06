const { randomInt } = require('node:crypto');
const { createPark } = require('./park.cjs');
const { LobbyError } = require('./lobby.cjs');

// A single active runtime per deployment is recommended. Database revision checks
// prevent stale writers from overwriting a committed world.
function createRuntime({ store, makePark = createPark, now = () => performance.now(),
  idleMs = 60000, saveMs = 10000, maxWorlds = 4 } = {}) {
  const worlds = new Map(), queues = new Map();
  let timer, pulsing = false;
  function serial(id, fn) {
    const previous = queues.get(id) || Promise.resolve();
    const job = previous.catch(() => {}).then(fn);
    queues.set(id, job);
    return job.finally(() => { if (queues.get(id) === job) queues.delete(id); });
  }
  function advance(w) {
    const t = now();
    const elapsed = Math.max(0, Math.min(1000, t - w.lastTick));
    const n = Math.floor(elapsed / 50);
    if (!n) return;
    w.lastTick = t - (elapsed % 50);
    for (let i = 0; i < n; i++) {
      for (const p of w.parks.values()) p.engine.tick(0.05);
      w.ticks++;
    }
    w.dirty = true;
  }
  async function save(w) {
    if (!w.dirty) return;
    const parks = Object.fromEntries([...w.parks].map(([id, p]) =>
      [id, JSON.parse(p.engine.checkpoint())]));
    try {
      if (!await store.commitWorld(w.id, w.revision, w.ticks, parks)) {
        throw new LobbyError(409, 'World changed. Reopen your park.');
      }
      w.revision++;
      w.lastSaved = now();
      w.dirty = false;
    } catch (e) {
      worlds.delete(w.id); // Never continue from uncertain, uncommitted state.
      throw e;
    }
  }
  async function open(id, actor) {
    // Recheck membership in the database at every external operation.
    const row = await store.loadWorld(id);
    if (!row || !row.members.some(m => m.id === actor)) {
      throw new LobbyError(404, 'World not found');
    }
    let w = worlds.get(id);
    const current = w && w.revision === row.revision &&
      w.parks.size === row.members.length && row.members.every(m => w.parks.has(m.id));
    if (!current) {
      worlds.delete(id);
      if (worlds.size >= maxWorlds) throw new LobbyError(503, 'All simulation slots are busy');
      const t = now();
      w = { id, name: row.name, revision: row.revision, ticks: row.ticks,
        lastTick: t, lastSaved: t, lastActive: t, dirty: false, parks: new Map() };
      for (const m of row.members) {
        const engine = m.checkpoint
          ? makePark({ save: JSON.stringify(m.checkpoint) })
          : makePark({ seed: randomInt(1, 0x7fffffff) });
        w.parks.set(m.id, { name: m.name, engine });
        if (!m.checkpoint) w.dirty = true;
      }
      await save(w); // First access creates durable checkpoints, not just memory state.
      worlds.set(id, w);
    }
    w.lastActive = now();
    advance(w);
    return w;
  }
  function view(w, actor) {
    const p = w.parks.get(actor);
    return { worldId: w.id, name: w.name, parkName: p.name, ticks: w.ticks,
      members: [...w.parks.values()].map(p => p.name),
      catalog: p.engine.catalog?.(),
      ownPark: JSON.parse(p.engine.checkpoint()) };
  }
  async function pulse() {
    if (pulsing) return;
    pulsing = true;
    try {
      await Promise.all([...worlds.keys()].map(id => serial(id, async () => {
        const w = worlds.get(id);
        if (!w) return;
        try {
          advance(w);
          const idle = now() - w.lastActive >= idleMs;
          if (idle || now() - w.lastSaved >= saveMs) await save(w);
          if (idle) worlds.delete(id);
        } catch {
          worlds.delete(id);
          // A later request restores the latest committed state.
        }
      })));
    } finally { pulsing = false; }
  }
  return {
    async snapshot(token, id) {
      const actor = await store.authenticate(token);
      return serial(id, async () => view(await open(id, actor), actor));
    },
    async command(token, id, action) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        let result;
        try { result = w.parks.get(actor).engine.command(action); }
        catch { worlds.delete(id); throw new LobbyError(400, 'Unsupported or invalid park action'); }
        // Even a rejected game action may change transient engine state.
        w.dirty = true;
        await save(w);
        return { result, ...view(w, actor) };
      });
    },
    pulse,
    start() { if (!timer) timer = setInterval(() => { void pulse(); }, 100); },
    async stop() {
      clearInterval(timer);
      timer = undefined;
      await Promise.all([...worlds.keys()].map(id => serial(id, async () => {
        const w = worlds.get(id);
        if (w) await save(w);
        worlds.delete(id);
      })));
    }
  };
}
module.exports = { createRuntime };
