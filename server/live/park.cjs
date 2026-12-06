// Run the same trusted game scripts used by the browser, without rendering.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script defer src="(src\/[^"]+)"/g)]
  .map(([, file]) => file)
  .filter(file => /^(00|10|19|2\d\w?)-/.test(path.basename(file)) || file.endsWith('-config.js'))
  .map(file => new vm.Script(fs.readFileSync(path.join(root, file), 'utf8'), { filename: file }));

// Contexts isolate the existing Z namespace and its closure state between parks.
// They run trusted repository code only; vm is not a security sandbox.
function createPark({ seed, save } = {}) {
  const context = vm.createContext({
    console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary')
  });
  vm.runInContext('var window = globalThis;', context);
  for (const script of scripts) script.runInContext(context);
  const z = context.Z;
  if (save !== undefined) {
    if (typeof save !== 'string' || !z.Sim.load(save)) throw new Error('Invalid park checkpoint');
  } else {
    if (!Number.isInteger(seed) || seed < 1 || seed > 0x7fffffff) throw new Error('Invalid seed');
    z.Sim.newGame({ seed });
  }
  // World time is controlled by the server, not the player's saved speed.
  z.state.speed = 1;
  const copy = value => JSON.parse(JSON.stringify(value));
  return Object.freeze({
    tick(seconds) {
      if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 0.25) throw new Error('Invalid tick');
      z.Sim.tick(seconds);
    },
    checkpoint: () => z.Sim.save(),
    // Deliberately narrow command surface. Never expose arbitrary Sim methods.
    command(action) {
      if (!action || typeof action !== 'object' || Array.isArray(action)) throw new Error('Invalid command');
      switch (action.type) {
        case 'hireStaff':
          if (!['keeper', 'cleaner', 'guide'].includes(action.staff)) throw new Error('Invalid staff type');
          return copy(z.Sim.hireStaff(action.staff));
        case 'placePath':
          if (!Number.isInteger(action.i) || !Number.isInteger(action.j) ||
              !z.inb(action.i, action.j) || !['paved', 'cobble'].includes(action.path)) {
            throw new Error('Invalid path command');
          }
          return copy(z.Sim.placePath(action.i, action.j, action.path));
        default:
          throw new Error('Unsupported command');
      }
    }
  });
}
module.exports = { createPark };
