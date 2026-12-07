// Rendering only. Never run the simulation clock or write browser saves here.
(function () {
  'use strict';
  if(new URLSearchParams(location.search).get('visit')==='1')return;
  const world = document.getElementById('world');
  const status = document.getElementById('viewer-status');
  let started = false, last = 0, drag = null, failed = false;
  function showBuildPreview(data) {
    if (!started || failed) return;
    const {object, tile, rotation} = data;
    if (!object || !tile || !Z.inb(tile.i, tile.j)) { Z.World.setPreview(null); send('viewer-build-preview',{message:''}); return; }
    const fp = Z.Sim.footprint(object, tile.i, tile.j, rotation);
    if (!fp) { Z.World.setPreview(null); send('viewer-build-preview',{message:''}); return; }
    const check = Z.Sim.placeObject(object, tile.i, tile.j, rotation, {dry:true});
    const kind = Z.DATA.buildings.some(b => b.id === object) ? 'building' : 'scenery';
    Z.World.setPreview({type:'object',kind,id:object,i:tile.i,j:tile.j,rot:rotation,ok:check.ok});
    const message = fp.w + ' × ' + fp.h + ' tiles · ' + (check.ok ? (check.warn || 'Placement available') : check.msg);
    send('viewer-build-preview',{message});
  }
  function send(type, data = {}) {
    if (parent !== window) parent.postMessage({ type, ...data }, location.origin);
  }
  function frame(now) {
    if (failed) return;
    try {
      Z.World.frame(Math.min(0.1, Math.max(0.001, (now - last) / 1000)));
      last = now;
      requestAnimationFrame(frame);
    } catch (error) {
      failed = true;
      status.textContent = 'Park rendering failed. Reopen your park.';
      send('viewer-error');
    }
  }
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== parent) return;
    if (event.data?.type === 'build-preview') {
      try { showBuildPreview(event.data); } catch { Z.World.setPreview(null); send('viewer-build-preview',{message:'Preview unavailable.'}); }
      return;
    }
    if (event.data?.type !== 'park-snapshot') return;
    try {
      if (!Z.Sim.load(JSON.stringify(event.data.checkpoint))) throw new Error('Invalid checkpoint');
      // Use server snapshots for position and time, not local simulation.
      if (!started) {
        Z.World.init(world);
        Z.World.setQuality(1, 340, { shadows: false });
        Z.World.focus(Z.N, Z.N * 1.5, 65);
        Z.World.snapCamera();
        started = true;
        last = performance.now();
        requestAnimationFrame(frame);
      }
      status.textContent = '';
      send('viewer-loaded');
    } catch {
      status.textContent = 'Unable to render this park.';
      send('viewer-error');
    }
  });
  window.addEventListener('resize', () => { if (started) Z.World.resize(); });
  world.addEventListener('pointerdown', event => {
    if (!started || event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY,
      startX: event.clientX, startY: event.clientY, moved: false };
    world.setPointerCapture(event.pointerId);
  });
  world.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 5) drag.moved = true;
    if (drag.moved) Z.World.pan(event.clientX - drag.x, event.clientY - drag.y);
    drag.x = event.clientX; drag.y = event.clientY;
  });
  world.addEventListener('pointerup', event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.moved) {
      const tile = Z.World.pickGround(event.clientX, event.clientY);
      if (tile) send('viewer-tile', { i: tile.i, j: tile.j, edge: tile.edge });
    }
    drag = null;
  });
  world.addEventListener('pointercancel', () => { drag = null; });
  world.addEventListener('wheel', event => {
    if (!started) return;
    event.preventDefault();
    Z.World.zoom(Math.exp(Math.max(-200, Math.min(200, event.deltaY)) * 0.002));
  }, { passive: false });
  send('viewer-ready');
})();
