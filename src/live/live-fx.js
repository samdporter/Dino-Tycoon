// ===== live-fx.js =====
// 3D Live park visual effects: causeway cargo trucks, expedition jeeps, armored
// dino transports, supply crate drops, sabotage alerts, spy interceptions, and celebrations.
window.Z = window.Z || {};
(function () {
  'use strict';
  var Z = window.Z;

  var MAX_PENDING = 5;
  var FLUSH_STAGGER = 0.6;
  var MAX_ACTORS = 20;
  var MAX_PARTICLES = 64;

  var KINDS = Object.freeze([
    'freightDepart',
    'freightArrive',
    'expeditionDepart',
    'dinoTransport',
    'crateDrop',
    'sabotage',
    'spyCaught',
    'celebration'
  ]);

  var pendingQueue = [];
  var actors = [];
  var particles = [];
  var fxGroup = null;
  var assets = null;

  function hasThree() {
    return typeof window !== 'undefined' && typeof window.THREE !== 'undefined';
  }

  function isParkVisible() {
    if (Z.LiveBridge && typeof Z.LiveBridge.isInPark === 'function') {
      return !!Z.LiveBridge.isInPark();
    }
    return !!(Z.World && Z.World._G && Z.World._G.inited);
  }

  function worldDims() {
    var N = Z.N || 56;
    var T = Z.TILE || 2;
    var W = N * T;
    return { N: N, T: T, W: W, cx: W / 2 };
  }

  function groundAt(x, z) {
    if (Z.World && typeof Z.World.groundY === 'function') {
      var y = Z.World.groundY(x, z);
      if (isFinite(y)) return y;
    }
    return 0;
  }

  function causewayY() {
    var d = worldDims();
    return Math.max(0, groundAt(d.cx, d.W - 0.5)) + 0.03;
  }

  function resolveTarget(payload) {
    var d = worldDims();
    var x = d.cx;
    var z = d.W - 4;
    if (payload && typeof payload.x === 'number' && typeof payload.z === 'number') {
      x = payload.x;
      z = payload.z;
    } else if (payload && typeof payload.i === 'number' && typeof payload.j === 'number') {
      x = (payload.i + 0.5) * d.T;
      z = (payload.j + 0.5) * d.T;
    }
    return { x: x, z: z, y: groundAt(x, z) };
  }

  function playSnd(name, arg) {
    try {
      if (Z.UI && typeof Z.UI.snd === 'function') Z.UI.snd(name, arg);
      else if (Z.Audio && typeof Z.Audio[name] === 'function') Z.Audio[name](arg);
    } catch (e) {}
  }

  function spawnText(text, x, z, color) {
    try {
      if (text && Z.World && typeof Z.World.spawnText === 'function') {
        Z.World.spawnText(text, x, z, color);
      }
    } catch (e) {}
  }

  function spawnMoney(delta, x, z) {
    try {
      if (delta && Z.World && typeof Z.World.spawnMoney === 'function') {
        Z.World.spawnMoney(delta, x, z);
      }
    } catch (e) {}
  }

  function ensureGroup() {
    if (!hasThree() || !Z.World || typeof Z.World.scene !== 'function') return null;
    var sc = Z.World.scene();
    if (!sc) return null;
    if (!fxGroup) {
      fxGroup = new window.THREE.Group();
      fxGroup.name = 'live-fx-group';
    }
    if (fxGroup.parent !== sc) {
      sc.add(fxGroup);
    }
    return fxGroup;
  }

  function ensureAssets() {
    if (assets || !hasThree()) return assets;
    var T3 = window.THREE;
    var wheelGeo = new T3.CylinderGeometry(0.36, 0.36, 0.24, 12);
    wheelGeo.rotateZ(Math.PI / 2);
    var hubGeo = new T3.CylinderGeometry(0.18, 0.18, 0.26, 8);
    hubGeo.rotateZ(Math.PI / 2);
    var boxGeo = new T3.BoxGeometry(1, 1, 1);
    var sphereGeo = new T3.IcosahedronGeometry(0.5, 1);
    var puffGeo = new T3.IcosahedronGeometry(0.22, 0);
    var ringGeo = new T3.RingGeometry(0.76, 1.0, 28);
    ringGeo.rotateX(-Math.PI / 2);
    var beaconGeo = new T3.CylinderGeometry(0.13, 0.17, 0.22, 8);
    var coneGeo = new T3.ConeGeometry(0.65, 1.5, 12, 1, true);

    var mats = {};
    function mat(key, hex, basic) {
      if (!mats[key]) {
        mats[key] = basic
          ? new T3.MeshBasicMaterial({ color: hex })
          : new T3.MeshLambertMaterial({ color: hex });
      }
      return mats[key];
    }

    assets = {
      wheelGeo: wheelGeo,
      hubGeo: hubGeo,
      boxGeo: boxGeo,
      sphereGeo: sphereGeo,
      puffGeo: puffGeo,
      ringGeo: ringGeo,
      beaconGeo: beaconGeo,
      coneGeo: coneGeo,
      mat: mat,
      mats: mats
    };
    return assets;
  }

  function makeBox(w, h, d, mat, x, y, z) {
    var m = new window.THREE.Mesh(assets.boxGeo, mat);
    m.scale.set(w, h, d);
    m.position.set(x || 0, y || 0, z || 0);
    return m;
  }

  function addWheels(grp, positions, wheelsOut) {
    var tireMat = assets.mat('tire', 0x24262b);
    var hubMat = assets.mat('hub', 0xc9c2b2);
    for (var i = 0; i < positions.length; i++) {
      var p = positions[i];
      var wg = new window.THREE.Group();
      wg.position.set(p[0], 0.36, p[1]);
      wg.add(new window.THREE.Mesh(assets.wheelGeo, tireMat));
      wg.add(new window.THREE.Mesh(assets.hubGeo, hubMat));
      grp.add(wg);
      wheelsOut.push(wg);
    }
  }

  function buildCargoTruck(isArrival) {
    var T3 = window.THREE;
    var A = ensureAssets();
    var g = new T3.Group();
    var wheels = [];
    var cabColor = isArrival ? 0x2f5d86 : 0xc46b2c;
    var cabMat = A.mat('cab_' + cabColor, cabColor);
    var trimMat = A.mat('trim', 0xe8dfd0);
    var chassisMat = A.mat('chassis', 0x353942);
    var glassMat = A.mat('glass', 0x8bc5e0);
    var lightMat = A.mat('headlight', 0xfff1a8, true);
    var crateMat = A.mat('crate', 0xb68148);
    var amberMat = A.mat('amber', 0xf2a428, true);

    // Chassis & flatbed
    g.add(makeBox(1.85, 0.24, 4.3, chassisMat, 0, 0.48, 0));
    g.add(makeBox(1.92, 0.16, 2.75, trimMat, 0, 0.66, -0.7));
    // Cab (front at +Z)
    g.add(makeBox(1.78, 1.25, 1.4, cabMat, 0, 1.2, 1.35));
    g.add(makeBox(1.56, 0.52, 0.12, glassMat, 0, 1.42, 2.04));
    g.add(makeBox(1.84, 0.18, 0.2, chassisMat, 0, 0.56, 2.12));
    // Headlights
    g.add(makeBox(0.24, 0.16, 0.08, lightMat, -0.62, 0.8, 2.08));
    g.add(makeBox(0.24, 0.16, 0.08, lightMat, 0.62, 0.8, 2.08));
    // Exhaust stack
    g.add(makeBox(0.12, 1.1, 0.12, chassisMat, -0.78, 1.45, 0.58));
    // Crates on flatbed
    g.add(makeBox(0.82, 0.72, 0.95, crateMat, -0.44, 1.1, -0.35));
    g.add(makeBox(0.82, 0.72, 0.95, crateMat, 0.44, 1.1, -0.4));
    var amberCrate = makeBox(0.76, 0.68, 0.85, crateMat, 0, 1.08, -1.45);
    g.add(amberCrate);
    g.add(makeBox(0.32, 0.32, 0.32, amberMat, 0, 1.56, -1.45));

    addWheels(g, [[-0.92, 1.42], [0.92, 1.42], [-0.92, -1.25], [0.92, -1.25]], wheels);
    return { group: g, wheels: wheels, amberCrate: amberCrate, exhaustLocal: [-0.78, 2.05, 0.58] };
  }

  function buildExpeditionJeep() {
    var T3 = window.THREE;
    var A = ensureAssets();
    var g = new T3.Group();
    var wheels = [];
    var bodyMat = A.mat('safariTan', 0xd4b272);
    var roofMat = A.mat('safariRoof', 0xf2ead6);
    var trimMat = A.mat('safariTrim', 0x5c4a32);
    var glassMat = A.mat('glass', 0x8bc5e0);
    var lightMat = A.mat('headlight', 0xfff1a8, true);
    var beaconMat = new T3.MeshBasicMaterial({ color: 0xffaa2b });
    beaconMat.userData.owned = true;

    g.add(makeBox(1.56, 0.2, 3.25, trimMat, 0, 0.45, 0));
    g.add(makeBox(1.62, 0.68, 3.1, bodyMat, 0, 0.84, 0));
    // Cabin & rollbars
    g.add(makeBox(1.48, 0.55, 1.5, roofMat, 0, 1.65, -0.2));
    g.add(makeBox(1.36, 0.46, 0.1, glassMat, 0, 1.38, 0.62));
    g.add(makeBox(0.1, 0.55, 0.1, trimMat, -0.66, 1.38, -0.9));
    g.add(makeBox(0.1, 0.55, 0.1, trimMat, 0.66, 1.38, -0.9));
    // Roof gear rack + spare pack
    g.add(makeBox(1.2, 0.1, 1.15, trimMat, 0, 1.98, -0.25));
    g.add(makeBox(0.72, 0.28, 0.72, A.mat('gearPack', 0x8c5b32), 0, 2.15, -0.35));
    // Amber beacon
    var beacon = new T3.Mesh(A.beaconGeo, beaconMat);
    beacon.position.set(0, 2.06, 0.35);
    g.add(beacon);
    // Headlights
    g.add(makeBox(0.22, 0.16, 0.08, lightMat, -0.52, 0.86, 1.56));
    g.add(makeBox(0.22, 0.16, 0.08, lightMat, 0.52, 0.86, 1.56));

    addWheels(g, [[-0.82, 1.05], [0.82, 1.05], [-0.82, -1.05], [0.82, -1.05]], wheels);
    return { group: g, wheels: wheels, beacon: beacon, beaconMat: beaconMat, exhaustLocal: [-0.65, 0.55, -1.55] };
  }

  function buildDinoTransport() {
    var T3 = window.THREE;
    var A = ensureAssets();
    var g = new T3.Group();
    var wheels = [];
    var hullMat = A.mat('armoredOlive', 0x4b5848);
    var steelMat = A.mat('steelDark', 0x2c3238);
    var cageMat = A.mat('cageSteel', 0x67727d);
    var glassMat = A.mat('armoredGlass', 0x7cb0c4);
    var glowMat = A.mat('amberGlow', 0xe8a832, true);
    var lightMat = A.mat('headlight', 0xfff1a8, true);
    var beaconMat = new T3.MeshBasicMaterial({ color: 0xff9b21 });
    beaconMat.userData.owned = true;

    // Heavy chassis & armored cab
    g.add(makeBox(2.05, 0.28, 4.7, steelMat, 0, 0.5, 0));
    g.add(makeBox(1.96, 1.38, 1.35, hullMat, 0, 1.28, 1.58));
    g.add(makeBox(1.66, 0.42, 0.12, glassMat, 0, 1.52, 2.25));
    g.add(makeBox(2.08, 0.26, 0.24, steelMat, 0, 0.6, 2.36));
    g.add(makeBox(0.26, 0.16, 0.08, lightMat, -0.68, 0.84, 2.28));
    g.add(makeBox(0.26, 0.16, 0.08, lightMat, 0.68, 0.84, 2.28));

    // Reinforced containment cage on flatbed
    g.add(makeBox(1.98, 0.16, 3.05, hullMat, 0, 0.72, -0.72));
    g.add(makeBox(1.94, 0.14, 3.0, hullMat, 0, 2.32, -0.72));
    for (var s = -1; s <= 1; s += 2) {
      for (var z = -2.05; z <= 0.65; z += 0.66) {
        g.add(makeBox(0.1, 1.56, 0.1, cageMat, s * 0.92, 1.52, z));
      }
      g.add(makeBox(0.08, 0.1, 2.95, cageMat, s * 0.92, 1.52, -0.72));
    }
    // Inner amber containment core
    g.add(makeBox(0.9, 0.85, 1.5, steelMat, 0, 1.25, -0.72));
    g.add(makeBox(0.96, 0.18, 1.3, glowMat, 0, 1.45, -0.72));

    // Dual roof hazard beacons
    var b1 = new T3.Mesh(A.beaconGeo, beaconMat); b1.position.set(-0.55, 2.08, 1.58);
    var b2 = new T3.Mesh(A.beaconGeo, beaconMat); b2.position.set(0.55, 2.08, 1.58);
    g.add(b1); g.add(b2);

    addWheels(g, [[-1.02, 1.55], [1.02, 1.55], [-1.02, -0.45], [1.02, -0.45], [-1.02, -1.75], [1.02, -1.75]], wheels);
    return { group: g, wheels: wheels, beacons: [b1, b2], beaconMat: beaconMat, exhaustLocal: [-0.88, 2.15, 0.88] };
  }

  function buildCrateDrop() {
    var T3 = window.THREE;
    var A = ensureAssets();
    var g = new T3.Group();
    var crateMat = A.mat('crate', 0xb68148);
    var glowMat = new T3.MeshBasicMaterial({ color: 0x36d1bd, transparent: true, opacity: 0.95 });
    glowMat.userData.owned = true;
    var ringMat = new T3.MeshBasicMaterial({ color: 0xf4c44e, transparent: true, opacity: 0.85, side: T3.DoubleSide, depthWrite: false });
    ringMat.userData.owned = true;

    var crate = new T3.Group();
    crate.add(makeBox(1.15, 1.05, 1.15, crateMat, 0, 0.55, 0));
    crate.add(makeBox(1.22, 0.16, 1.22, glowMat, 0, 0.55, 0));
    crate.add(makeBox(0.32, 1.12, 1.22, glowMat, 0, 0.55, 0));
    g.add(crate);

    var ring = new T3.Mesh(A.ringGeo, ringMat);
    ring.position.set(0, 0.08, 0);
    ring.scale.set(0.2, 1, 0.2);
    ring.visible = false;
    g.add(ring);

    return { group: g, crate: crate, glowMat: glowMat, ring: ring, ringMat: ringMat };
  }

  function buildSabotage() {
    var T3 = window.THREE;
    var A = ensureAssets();
    var g = new T3.Group();
    var redMat = new T3.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.95 });
    redMat.userData.owned = true;
    var coneMat = new T3.MeshBasicMaterial({ color: 0xff453a, transparent: true, opacity: 0.34, side: T3.DoubleSide, depthWrite: false });
    coneMat.userData.owned = true;
    var ringMat = new T3.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.85, side: T3.DoubleSide, depthWrite: false });
    ringMat.userData.owned = true;

    var beaconGrp = new T3.Group();
    beaconGrp.add(makeBox(0.4, 1.1, 0.4, A.mat('steelDark', 0x2c3238), 0, 0.55, 0));
    var dome = new T3.Mesh(A.sphereGeo, redMat);
    dome.scale.set(0.55, 0.55, 0.55);
    dome.position.set(0, 1.28, 0);
    beaconGrp.add(dome);
    var cone = new T3.Mesh(A.coneGeo, coneMat);
    cone.rotation.z = Math.PI / 2;
    cone.position.set(0.75, 1.28, 0);
    beaconGrp.add(cone);
    g.add(beaconGrp);

    var ring = new T3.Mesh(A.ringGeo, ringMat);
    ring.position.set(0, 0.08, 0);
    g.add(ring);

    // Shadowy spy silhouette darting toward the gate
    var spy = new T3.Group();
    var coatMat = A.mat('spyCoat', 0x1e2028);
    var visorMat = A.mat('spyVisor', 0xff5247, true);
    spy.add(makeBox(0.46, 0.95, 0.34, coatMat, 0, 0.65, 0));
    spy.add(makeBox(0.32, 0.32, 0.32, coatMat, 0, 1.32, 0));
    spy.add(makeBox(0.54, 0.08, 0.54, coatMat, 0, 1.5, 0));
    spy.add(makeBox(0.24, 0.08, 0.08, visorMat, 0, 1.34, 0.16));
    g.add(spy);

    return { group: g, beaconGrp: beaconGrp, dome: dome, redMat: redMat, coneMat: coneMat, ring: ring, ringMat: ringMat, spy: spy };
  }

  function buildSpyCaught() {
    var T3 = window.THREE;
    var A = ensureAssets();
    var g = new T3.Group();
    var shieldMat = new T3.MeshBasicMaterial({ color: 0x2fd68a, transparent: true, opacity: 0.9, side: T3.DoubleSide, depthWrite: false });
    shieldMat.userData.owned = true;
    var goldMat = new T3.MeshBasicMaterial({ color: 0xf4c44e, transparent: true, opacity: 0.9, side: T3.DoubleSide, depthWrite: false });
    goldMat.userData.owned = true;

    var outer = new T3.Mesh(A.ringGeo, shieldMat);
    outer.position.set(0, 0.12, 0);
    var inner = new T3.Mesh(A.ringGeo, goldMat);
    inner.position.set(0, 0.4, 0);
    g.add(outer);
    g.add(inner);

    return { group: g, outer: outer, inner: inner, shieldMat: shieldMat, goldMat: goldMat };
  }

  function buildCelebration() {
    var T3 = window.THREE;
    var A = ensureAssets();
    var g = new T3.Group();
    var goldMat = new T3.MeshBasicMaterial({ color: 0xf7cf4c, transparent: true, opacity: 0.92, side: T3.DoubleSide, depthWrite: false });
    goldMat.userData.owned = true;
    var ring = new T3.Mesh(A.ringGeo, goldMat);
    ring.position.set(0, 0.15, 0);
    g.add(ring);
    return { group: g, ring: ring, goldMat: goldMat };
  }

  function emitParticle(x, y, z, vx, vy, vz, colorHex, scale0, scale1, maxLife) {
    if (!hasThree() || !ensureGroup()) return;
    var A = ensureAssets();
    var p = null;
    for (var i = 0; i < particles.length; i++) {
      if (!particles[i].active) { p = particles[i]; break; }
    }
    if (!p) {
      if (particles.length >= MAX_PARTICLES) return;
      var mat = new window.THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.85, depthWrite: false });
      var mesh = new window.THREE.Mesh(A.puffGeo, mat);
      mesh.renderOrder = 6;
      p = { mesh: mesh, mat: mat, active: false };
      particles.push(p);
    } else {
      p.mat.color.setHex(colorHex);
    }
    p.active = true;
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.life = 0;
    p.maxLife = maxLife || 0.7;
    p.scale0 = scale0 || 0.5;
    p.scale1 = scale1 || 1.3;
    p.mat.opacity = 0.85;
    p.mesh.position.set(x, y, z);
    p.mesh.scale.setScalar(p.scale0);
    p.mesh.visible = true;
    if (p.mesh.parent !== fxGroup) fxGroup.add(p.mesh);
  }

  function emitBurst(x, y, z, count, colorHex, speed, scale0, scale1, maxLife) {
    for (var i = 0; i < count; i++) {
      var ang = (i / count) * Math.PI * 2 + Math.random() * 0.4;
      var spd = (0.5 + Math.random() * 0.7) * speed;
      emitParticle(
        x + (Math.random() - 0.5) * 0.3,
        y + Math.random() * 0.25,
        z + (Math.random() - 0.5) * 0.3,
        Math.cos(ang) * spd,
        1.2 + Math.random() * speed * 0.9,
        Math.sin(ang) * spd,
        colorHex,
        scale0,
        scale1,
        maxLife
      );
    }
  }

  function updateParticles(dt) {
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      var k = p.life / p.maxLife;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vy -= 1.6 * dt;
      p.mesh.position.set(p.x, p.y, p.z);
      var sc = p.scale0 + (p.scale1 - p.scale0) * k;
      p.mesh.scale.setScalar(sc);
      p.mat.opacity = Math.max(0, 0.85 * (1 - k));
    }
  }

  function spinWheels(wheels, dist) {
    if (!wheels) return;
    var dRot = dist / 0.36;
    for (var i = 0; i < wheels.length; i++) {
      wheels[i].rotation.x += dRot;
    }
  }

  function easeOutCubic(t) {
    var u = 1 - t;
    return 1 - u * u * u;
  }

  function easeInOutQuad(t) {
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }

  function createActorSpec(kind, payload) {
    var d = worldDims();
    var p = payload || {};
    var deckY = causewayY();
    var target = resolveTarget(p);

    if (kind === 'freightDepart') {
      return {
        kind: kind,
        duration: 5.0,
        x: d.cx + 1.55,
        y: deckY,
        z: d.W - 1,
        start: function (a) {
          playSnd('build');
          spawnText(p.label || 'CARGO DEPARTING', d.cx + 1.55, d.W - 1, '#ffd86b');
          if (!ensureGroup()) return;
          a.rig = buildCargoTruck(false);
          a.rig.group.position.set(a.x, a.y, a.z);
          fxGroup.add(a.rig.group);
          a.puffT = 0;
        },
        update: function (a, k, dt) {
          var prevZ = a.z;
          a.z = (d.W - 1) + easeInOutQuad(k) * 28;
          a.x = d.cx + 1.55;
          a.y = deckY;
          if (!a.rig) return;
          a.rig.group.position.set(a.x, a.y, a.z);
          spinWheels(a.rig.wheels, a.z - prevZ);
          if (k > 0.82) a.rig.group.scale.setScalar(Math.max(0.05, 1 - (k - 0.82) / 0.18));
          a.puffT += dt;
          if (a.puffT >= 0.18 && k < 0.85) {
            a.puffT = 0;
            emitParticle(a.x + a.rig.exhaustLocal[0], a.y + a.rig.exhaustLocal[1], a.z + a.rig.exhaustLocal[2], (Math.random() - 0.5) * 0.4, 1.3, -0.5, 0xd8dce2, 0.45, 1.4, 0.85);
          }
        }
      };
    }

    if (kind === 'freightArrive') {
      return {
        kind: kind,
        duration: 6.4,
        x: d.cx - 1.55,
        y: deckY,
        z: d.W + 26,
        dropped: false,
        start: function (a) {
          playSnd('build');
          if (!ensureGroup()) return;
          a.rig = buildCargoTruck(true);
          a.rig.group.rotation.y = Math.PI;
          a.rig.group.position.set(a.x, a.y, a.z);
          fxGroup.add(a.rig.group);
          a.puffT = 0;
        },
        update: function (a, k, dt) {
          var prevZ = a.z;
          var dzSign = 1;
          if (k < 0.42) {
            var q = easeOutCubic(k / 0.42);
            a.z = (d.W + 26) - q * 25;
            dzSign = 1;
          } else if (k < 0.6) {
            a.z = d.W + 1;
            if (!a.dropped) {
              a.dropped = true;
              spawnText(p.label || 'CARGO DELIVERED!', a.x, d.W - 1, '#7dff8a');
              if (p.value) spawnMoney(p.value, a.x, d.W - 1);
              playSnd('cash');
              emitBurst(a.x, a.y + 0.6, a.z - 1.2, 8, 0xf2a428, 2.4, 0.4, 1.1, 0.7);
              if (a.rig && a.rig.amberCrate) a.rig.amberCrate.visible = false;
            }
          } else {
            var q2 = easeInOutQuad((k - 0.6) / 0.4);
            a.z = (d.W + 1) + q2 * 25;
            dzSign = -1;
          }
          if (!a.rig) return;
          a.rig.group.position.set(a.x, a.y, a.z);
          spinWheels(a.rig.wheels, Math.abs(a.z - prevZ) * dzSign);
          if (k < 0.12) a.rig.group.scale.setScalar(Math.max(0.05, k / 0.12));
          else if (k > 0.85) a.rig.group.scale.setScalar(Math.max(0.05, 1 - (k - 0.85) / 0.15));
          else a.rig.group.scale.setScalar(1);
          a.puffT += dt;
          if (a.puffT >= 0.2 && k > 0.08 && k < 0.88) {
            a.puffT = 0;
            emitParticle(a.x - a.rig.exhaustLocal[0], a.y + a.rig.exhaustLocal[1], a.z - a.rig.exhaustLocal[2], (Math.random() - 0.5) * 0.4, 1.2, 0.4, 0xd8dce2, 0.4, 1.25, 0.75);
          }
        }
      };
    }

    if (kind === 'expeditionDepart') {
      return {
        kind: kind,
        duration: 4.5,
        x: d.cx + 1.45,
        y: deckY,
        z: d.W - 2,
        start: function (a) {
          playSnd('good');
          spawnText(p.label || 'EXPEDITION LAUNCHED!', d.cx + 1.45, d.W - 2, '#ffd86b');
          if (!ensureGroup()) return;
          a.rig = buildExpeditionJeep();
          a.rig.group.position.set(a.x, a.y, a.z);
          fxGroup.add(a.rig.group);
          a.puffT = 0;
        },
        update: function (a, k, dt) {
          var prevZ = a.z;
          a.z = (d.W - 2) + easeInOutQuad(k) * 30;
          if (!a.rig) return;
          a.rig.group.position.set(a.x, a.y + Math.abs(Math.sin(k * 28)) * 0.04, a.z);
          spinWheels(a.rig.wheels, a.z - prevZ);
          var pulse = 0.5 + 0.5 * Math.sin(k * 24);
          a.rig.beaconMat.color.setHex(pulse > 0.5 ? 0xffc845 : 0xd97416);
          if (k > 0.84) a.rig.group.scale.setScalar(Math.max(0.05, 1 - (k - 0.84) / 0.16));
          a.puffT += dt;
          if (a.puffT >= 0.12 && k < 0.86) {
            a.puffT = 0;
            emitParticle(a.x + (Math.random() - 0.5) * 0.9, a.y + 0.22, a.z - 1.6, (Math.random() - 0.5) * 0.7, 0.8, -0.8, 0xd9c29c, 0.35, 1.1, 0.55);
          }
        }
      };
    }

    if (kind === 'dinoTransport') {
      var depart = p.direction === 'depart';
      return {
        kind: kind,
        duration: 5.2,
        x: depart ? d.cx + 1.55 : d.cx - 1.55,
        y: deckY,
        z: depart ? d.W - 1 : d.W + 26,
        announced: false,
        start: function (a) {
          if (p.species) playSnd('call', p.species);
          else playSnd('build');
          if (depart) spawnText(p.label || 'DINO DISPATCHED!', a.x, d.W - 1, '#ffb86b');
          if (!ensureGroup()) return;
          a.rig = buildDinoTransport();
          a.rig.group.rotation.y = depart ? 0 : Math.PI;
          a.rig.group.position.set(a.x, a.y, a.z);
          fxGroup.add(a.rig.group);
          a.puffT = 0;
        },
        update: function (a, k, dt) {
          var prevZ = a.z;
          if (depart) {
            a.z = (d.W - 1) + easeInOutQuad(k) * 28;
          } else {
            a.z = (d.W + 26) - easeOutCubic(Math.min(1, k / 0.72)) * 27;
            if (k >= 0.65 && !a.announced) {
              a.announced = true;
              spawnText(p.label || 'DINO ARRIVED!', target.x, target.z, '#7dff8a');
              emitBurst(a.x, a.y + 0.8, a.z - 1.2, 8, 0xf2a428, 2.2, 0.4, 1.1, 0.7);
            }
          }
          if (!a.rig) return;
          a.rig.group.position.set(a.x, a.y, a.z);
          spinWheels(a.rig.wheels, Math.abs(a.z - prevZ));
          var blink = Math.sin(k * 26) > 0;
          a.rig.beaconMat.color.setHex(blink ? 0xffb82e : 0xb85e0a);
          if (!depart && k < 0.12) a.rig.group.scale.setScalar(Math.max(0.05, k / 0.12));
          else if (k > 0.82) a.rig.group.scale.setScalar(Math.max(0.05, 1 - (k - 0.82) / 0.18));
          else a.rig.group.scale.setScalar(1);
          a.puffT += dt;
          if (a.puffT >= 0.16 && k > 0.08 && k < 0.85) {
            a.puffT = 0;
            var dirSign = depart ? 1 : -1;
            emitParticle(a.x + a.rig.exhaustLocal[0] * dirSign, a.y + a.rig.exhaustLocal[1], a.z + a.rig.exhaustLocal[2] * dirSign, (Math.random() - 0.5) * 0.4, 1.3, -0.5 * dirSign, 0xcbd0d8, 0.45, 1.35, 0.75);
          }
        }
      };
    }

    if (kind === 'crateDrop') {
      return {
        kind: kind,
        duration: 3.2,
        x: target.x,
        y: target.y,
        z: target.z,
        landed: false,
        start: function (a) {
          if (!ensureGroup()) return;
          a.rig = buildCrateDrop();
          a.rig.group.position.set(a.x, a.y, a.z);
          a.rig.crate.position.set(0, 14, 0);
          fxGroup.add(a.rig.group);
        },
        update: function (a, k) {
          var dropFrac = Math.min(1, k / 0.45);
          var height = (1 - easeOutCubic(dropFrac)) * 14;
          if (k > 0.45 && k < 0.62) {
            var b = (k - 0.45) / 0.17;
            height = Math.sin(b * Math.PI) * 0.75;
          }
          if (k >= 0.45 && !a.landed) {
            a.landed = true;
            playSnd('build');
            spawnText(p.label || 'SUPPLY DROP!', a.x, a.z, '#5ce6d0');
            emitBurst(a.x, a.y + 0.6, a.z, 12, 0x36d1bd, 3.4, 0.45, 1.0, 0.8);
            emitBurst(a.x, a.y + 0.3, a.z, 8, 0xf4c44e, 2.8, 0.4, 1.2, 0.65);
          }
          if (!a.rig) return;
          a.rig.crate.position.set(0, height, 0);
          a.rig.crate.rotation.y = (1 - dropFrac) * 1.4;
          if (k >= 0.45) {
            var rFrac = (k - 0.45) / 0.55;
            a.rig.ring.visible = true;
            a.rig.ring.scale.setScalar(0.5 + rFrac * 4.2);
            a.rig.ringMat.opacity = Math.max(0, 0.85 * (1 - rFrac));
          }
          if (k > 0.78) {
            var fade = 1 - (k - 0.78) / 0.22;
            a.rig.crate.scale.setScalar(Math.max(0.05, fade));
            a.rig.glowMat.opacity = Math.max(0, fade);
          }
        }
      };
    }

    if (kind === 'sabotage') {
      var sx = p.i != null ? target.x : d.cx;
      var sz = p.j != null ? target.z : d.W * 0.62;
      var sy = groundAt(sx, sz);
      return {
        kind: kind,
        duration: 4.5,
        x: sx,
        y: sy,
        z: sz,
        start: function (a) {
          playSnd('alarm');
          spawnText(p.label || 'SABOTAGE!', sx, sz, '#ff5c5c');
          if (!ensureGroup()) return;
          a.rig = buildSabotage();
          a.rig.group.position.set(sx, sy, sz);
          fxGroup.add(a.rig.group);
          a.smokeT = 0;
        },
        update: function (a, k, dt) {
          var fleeDist = Math.max(4, (d.W + 3) - sz);
          var spyZ = easeInOutQuad(k) * fleeDist;
          var spyX = Math.sin(k * 16) * 0.9;
          if (!a.rig) return;
          a.rig.beaconGrp.rotation.y += dt * 7.5;
          var pulse = 0.5 + 0.5 * Math.sin(k * 24);
          a.rig.redMat.color.setHex(pulse > 0.45 ? 0xff3b30 : 0x8f1812);
          a.rig.coneMat.opacity = 0.16 + 0.24 * pulse;
          var ringScale = 0.6 + ((k * 3) % 1) * 3.8;
          a.rig.ring.scale.setScalar(ringScale);
          a.rig.ringMat.opacity = Math.max(0, 0.8 * (1 - ((k * 3) % 1)));
          a.rig.spy.position.set(spyX, Math.abs(Math.sin(k * 36)) * 0.14, spyZ);
          if (k > 0.85) a.rig.group.scale.setScalar(Math.max(0.05, 1 - (k - 0.85) / 0.15));
          a.smokeT += dt;
          if (a.smokeT >= 0.11 && k < 0.88) {
            a.smokeT = 0;
            emitParticle(sx + (Math.random() - 0.5) * 0.6, sy + 1.1, sz + (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.9, 2.1, (Math.random() - 0.5) * 0.9, Math.random() < 0.35 ? 0xff6a2b : 0x33363d, 0.45, 1.6, 0.85);
          }
        }
      };
    }

    if (kind === 'spyCaught') {
      var cx0 = p.i != null ? target.x : d.cx;
      var cz0 = p.j != null ? target.z : d.W - 3;
      var cy0 = groundAt(cx0, cz0);
      return {
        kind: kind,
        duration: 3.0,
        x: cx0,
        y: cy0,
        z: cz0,
        start: function (a) {
          playSnd('good');
          spawnText(p.label || 'SPY CAUGHT!', cx0, cz0, '#5ef0a3');
          emitBurst(cx0, cy0 + 0.9, cz0, 14, 0x36e699, 3.6, 0.4, 1.0, 0.85);
          if (!ensureGroup()) return;
          a.rig = buildSpyCaught();
          a.rig.group.position.set(cx0, cy0, cz0);
          fxGroup.add(a.rig.group);
        },
        update: function (a, k) {
          if (!a.rig) return;
          var e = easeOutCubic(k);
          a.rig.outer.scale.setScalar(0.5 + e * 5.2);
          a.rig.inner.scale.setScalar(0.3 + e * 3.4);
          a.rig.inner.position.y = 0.4 + e * 2.2;
          a.rig.shieldMat.opacity = Math.max(0, 0.9 * (1 - k));
          a.rig.goldMat.opacity = Math.max(0, 0.9 * (1 - k));
        }
      };
    }

    if (kind === 'celebration') {
      var bx = p.i != null ? target.x : d.cx;
      var bz = p.j != null ? target.z : d.cx;
      var by = groundAt(bx, bz);
      return {
        kind: kind,
        duration: 3.5,
        x: bx,
        y: by,
        z: bz,
        start: function (a) {
          playSnd('fanfare');
          spawnText(p.text || p.label || 'MILESTONE!', bx, bz, '#ffd86b');
          try { if (Z.UI && typeof Z.UI.confetti === 'function') Z.UI.confetti(); } catch (e) {}
          emitBurst(bx, by + 1.2, bz, 16, 0xf7cf4c, 4.2, 0.45, 1.1, 1.0);
          if (!ensureGroup()) return;
          a.rig = buildCelebration();
          a.rig.group.position.set(bx, by, bz);
          fxGroup.add(a.rig.group);
        },
        update: function (a, k) {
          if (!a.rig) return;
          a.rig.ring.scale.setScalar(0.6 + easeOutCubic(k) * 6.0);
          a.rig.goldMat.opacity = Math.max(0, 0.92 * (1 - k));
        }
      };
    }

    return null;
  }

  function disposeActor(a) {
    if (!a || !a.rig || !a.rig.group) return;
    var grp = a.rig.group;
    if (grp.parent) grp.parent.remove(grp);
    if (typeof grp.traverse === 'function') {
      grp.traverse(function (obj) {
        if (obj.geometry && obj.geometry.userData && obj.geometry.userData.owned && obj.geometry.dispose) {
          obj.geometry.dispose();
        }
        if (obj.material) {
          var list = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].userData && list[i].userData.owned && list[i].dispose) {
              list[i].dispose();
            }
          }
        }
      });
    }
    a.rig = null;
  }

  function spawnActor(kind, payload, delay) {
    var spec = createActorSpec(kind, payload);
    if (!spec) return false;
    while (actors.length >= MAX_ACTORS) {
      disposeActor(actors.shift());
    }
    spec.delay = delay > 0 ? delay : 0;
    spec.t = 0;
    spec.progress = 0;
    spec.started = false;
    actors.push(spec);
    if (spec.delay === 0) {
      spec.started = true;
      if (spec.start) spec.start(spec);
    }
    return true;
  }

  Z.LiveFX = {
    KINDS: KINDS,

    trigger: function (kind, payload) {
      if (kind === 'freight') kind = 'freightDepart';
      if (KINDS.indexOf(kind) < 0) return false;
      if (isParkVisible()) {
        return spawnActor(kind, payload, payload && payload.delay ? Number(payload.delay) : 0);
      }
      if (pendingQueue.length >= MAX_PENDING) pendingQueue.shift();
      pendingQueue.push({
        kind: kind,
        payload: payload ? Object.assign({}, payload) : {}
      });
      return true;
    },

    flushPending: function () {
      if (!pendingQueue.length) return 0;
      var items = pendingQueue.slice();
      pendingQueue.length = 0;
      for (var i = 0; i < items.length; i++) {
        spawnActor(items[i].kind, items[i].payload, i * FLUSH_STAGGER);
      }
      return items.length;
    },

    frame: function (dtReal) {
      var dt = typeof dtReal === 'number' && isFinite(dtReal) ? Math.max(0, Math.min(0.1, dtReal)) : 0.016;
      for (var i = actors.length - 1; i >= 0; i--) {
        var a = actors[i];
        if (a.delay > 0) {
          a.delay -= dt;
          if (a.delay > 0) continue;
          var carry = -a.delay;
          a.delay = 0;
          a.started = true;
          if (a.start) a.start(a);
          a.t += carry;
        } else {
          if (!a.started) {
            a.started = true;
            if (a.start) a.start(a);
          }
          a.t += dt;
        }
        a.progress = a.duration > 0 ? Math.min(1, a.t / a.duration) : 1;
        if (a.update) a.update(a, a.progress, dt);
        if (a.t >= a.duration) {
          if (a.onComplete) a.onComplete(a);
          disposeActor(a);
          actors.splice(i, 1);
        }
      }
      updateParticles(dt);
    },

    activeCount: function () { return actors.length; },
    pendingCount: function () { return pendingQueue.length; },
    getActive: function () {
      return actors.map(function (a) {
        return { kind: a.kind, t: a.t, duration: a.duration, progress: a.progress, delay: a.delay, x: a.x, y: a.y, z: a.z };
      });
    },
    getPending: function () {
      return pendingQueue.slice();
    },

    clear: function () {
      pendingQueue.length = 0;
      for (var i = 0; i < actors.length; i++) disposeActor(actors[i]);
      actors.length = 0;
      for (var j = 0; j < particles.length; j++) {
        var p = particles[j];
        if (p.mesh && p.mesh.parent) p.mesh.parent.remove(p.mesh);
        if (p.mat && p.mat.dispose) p.mat.dispose();
      }
      particles.length = 0;
      if (fxGroup && fxGroup.parent) fxGroup.parent.remove(fxGroup);
      fxGroup = null;
      if (assets) {
        if (assets.wheelGeo && assets.wheelGeo.dispose) assets.wheelGeo.dispose();
        if (assets.hubGeo && assets.hubGeo.dispose) assets.hubGeo.dispose();
        if (assets.boxGeo && assets.boxGeo.dispose) assets.boxGeo.dispose();
        if (assets.sphereGeo && assets.sphereGeo.dispose) assets.sphereGeo.dispose();
        if (assets.puffGeo && assets.puffGeo.dispose) assets.puffGeo.dispose();
        if (assets.ringGeo && assets.ringGeo.dispose) assets.ringGeo.dispose();
        if (assets.beaconGeo && assets.beaconGeo.dispose) assets.beaconGeo.dispose();
        if (assets.coneGeo && assets.coneGeo.dispose) assets.coneGeo.dispose();
        for (var k in assets.mats) {
          if (assets.mats[k] && assets.mats[k].dispose) assets.mats[k].dispose();
        }
        assets = null;
      }
    }
  };
})();
