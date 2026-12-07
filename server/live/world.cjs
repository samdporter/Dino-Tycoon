const { randomInt } = require('node:crypto');
const { createPark } = require('./park.cjs');

// In-process world model. Player IDs must come from a future authenticated
// transport layer, never from an untrusted request body.
function createWorld({ maxPlayers = 20, makePark = createPark } = {}) {
  if (!Number.isInteger(maxPlayers) || maxPlayers < 1) throw new Error('Invalid player limit');
  const parks = new Map();
  let ticks = 0;
  const get = id => {
    const park = parks.get(id);
    if (!park) throw new Error('Unknown player');
    return park;
  };
  return Object.freeze({
    join(id, name) {
      if (typeof id !== 'string' || !id || id.length > 128) throw new Error('Invalid player ID');
      if (parks.has(id)) return; // Rejoining never creates a replacement park.
      if (typeof name !== 'string' || !name.trim() || name.length > 60) throw new Error('Invalid park name');
      if (parks.size >= maxPlayers) throw new Error('World is full');
      const engine = makePark({ seed: randomInt(1, 0x7fffffff) });
      parks.set(id, { name: name.trim(), engine });
    },
    command(actorId, action) {
      return get(actorId).engine.command(action);
    },
    // Fixed server step. A scheduler will call this independently of clients.
    tick() {
      for (const { engine } of parks.values()) engine.tick(0.05);
      ticks++;
    },
    view(actorId) {
      const own = get(actorId);
      return {
        ticks,
        ownPark: JSON.parse(own.engine.checkpoint()),
        parks: [...parks].map(([id, { name }]) => ({ id, name }))
      };
    }
  });
}
module.exports = { createWorld };
