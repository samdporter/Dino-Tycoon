const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const THREE = require('../vendor/three.r128.min.js');
const { readScript, simulationScripts } = require('./game-scripts.cjs');

const DONOR_TRAITS = [
  'chameleon_skin',
  'frog_repair',
  'tortoise_shell',
  'peacock_fan',
  'fox_coat',
  'croc_hide',
  'ostrich_legs',
  'bat_sonar',
  'eagle_eye',
  'cheetah_sprint',
  'glow_protein',
  'eel_organ',
  'deer_legs',
  'seal_blubber',
  'gull_hardy',
];

const ALL_VISUAL_TRAITS = [...DONOR_TRAITS, 'vivid'];

function createGameContext() {
  const ctx = vm.createContext({
    THREE,
    console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary'),
  });
  vm.runInContext('var window = globalThis;', ctx);
  for (const file of simulationScripts()) {
    vm.runInContext(readScript(file), ctx, { filename: file });
  }
  for (const file of [
    '30-models-toilets.js',
    '30-models-common.js',
    '30-models.js',
    '31-models-extra.js',
    '32-models-mods.js',
  ]) {
    vm.runInContext(readScript(file), ctx, { filename: file });
  }
  ctx.Z.Sim.newGame({ seed: 42, money: 500000 });
  return ctx;
}

function collectMeshes(root) {
  const meshes = [];
  root.traverse(obj => {
    if (obj.isMesh) meshes.push(obj);
  });
  return meshes;
}

function snapshotModel(model) {
  const meshes = collectMeshes(model.group);
  let vertexCount = 0;
  let basicMeshCount = 0;
  let basicVertexCount = 0;
  let clonedGeoCount = 0;
  const materialColors = [];
  const emissiveColors = [];
  const colorBuffers = [];
  const positionBuffers = [];

  for (const m of meshes) {
    const pos = m.geometry && m.geometry.attributes && m.geometry.attributes.position;
    const col = m.geometry && m.geometry.attributes && m.geometry.attributes.color;
    const count = pos ? pos.count : 0;
    vertexCount += count;

    if (m.geometry && m.geometry.userData && m.geometry.userData._modCloned) {
      clonedGeoCount++;
    }
    if (m.material && m.material.isMeshBasicMaterial) {
      basicMeshCount++;
      basicVertexCount += count;
    }
    if (m.material && m.material.color) {
      materialColors.push([m.material.color.r, m.material.color.g, m.material.color.b]);
    }
    if (m.material && m.material.emissive) {
      emissiveColors.push([m.material.emissive.r, m.material.emissive.g, m.material.emissive.b]);
    }
    if (pos && pos.array) {
      positionBuffers.push(new Float32Array(pos.array));
    }
    if (col && col.array) {
      colorBuffers.push(new Float32Array(col.array));
    }
  }

  return {
    meshCount: meshes.length,
    vertexCount,
    basicMeshCount,
    basicVertexCount,
    clonedGeoCount,
    materialColors,
    emissiveColors,
    colorBuffers,
    positionBuffers,
    rootScale: [model.group.scale.x, model.group.scale.y, model.group.scale.z],
  };
}

function maxArrayDiff(a, b) {
  assert.equal(a.length, b.length, 'buffer lengths should match');
  let maxDiff = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > maxDiff) maxDiff = d;
  }
  return maxDiff;
}

function vertexColorDifference(snapA, snapB) {
  const n = Math.min(snapA.colorBuffers.length, snapB.colorBuffers.length);
  let maxDiff = 0;
  let sumDiff = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const ba = snapA.colorBuffers[i];
    const bb = snapB.colorBuffers[i];
    if (ba.length !== bb.length) continue;
    for (let j = 0; j < ba.length; j++) {
      const d = Math.abs(ba[j] - bb[j]);
      if (d > maxDiff) maxDiff = d;
      sumDiff += d;
      count++;
    }
  }
  return { maxDiff, meanDiff: count ? sumDiff / count : 0 };
}

function materialColorDifference(snapA, snapB) {
  const n = Math.min(snapA.materialColors.length, snapB.materialColors.length);
  let maxDiff = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(snapA.materialColors[i][c] - snapB.materialColors[i][c]);
      if (d > maxDiff) maxDiff = d;
    }
  }
  return maxDiff;
}

function maxEmissiveChannel(snap) {
  let maxVal = 0;
  for (const rgb of snap.emissiveColors) {
    for (const v of rgb) {
      if (v > maxVal) maxVal = v;
    }
  }
  return maxVal;
}

function assertBaseUnchanged(beforeSnap, afterSnap, label) {
  assert.equal(afterSnap.meshCount, beforeSnap.meshCount, `${label}: base meshCount mutated`);
  assert.equal(afterSnap.vertexCount, beforeSnap.vertexCount, `${label}: base vertexCount mutated`);
  assert.equal(afterSnap.clonedGeoCount, 0, `${label}: fresh base model should not have _modCloned geometries`);
  assert.equal(afterSnap.positionBuffers.length, beforeSnap.positionBuffers.length, `${label}: position buffer count changed`);
  for (let i = 0; i < beforeSnap.positionBuffers.length; i++) {
    assert.equal(
      maxArrayDiff(afterSnap.positionBuffers[i], beforeSnap.positionBuffers[i]),
      0,
      `${label}: cached base position buffer[${i}] mutated`
    );
  }
  assert.equal(afterSnap.colorBuffers.length, beforeSnap.colorBuffers.length, `${label}: color buffer count changed`);
  for (let i = 0; i < beforeSnap.colorBuffers.length; i++) {
    assert.equal(
      maxArrayDiff(afterSnap.colorBuffers[i], beforeSnap.colorBuffers[i]),
      0,
      `${label}: cached base color buffer[${i}] mutated`
    );
  }
  assert.equal(materialColorDifference(beforeSnap, afterSnap), 0, `${label}: shared material color mutated`);
}

function registerHybrid(Z, aId, bId) {
  const SP = Z.DATA.animals.reduce((acc, d) => { acc[d.id] = d; return acc; }, {});
  assert.ok(SP[aId], `Parent A ${aId} should exist`);
  assert.ok(SP[bId], `Parent B ${bId} should exist`);
  const preview = Z.Sim.research.previewHybrid(aId, bId);
  assert.ok(preview && preview.hybrid, `previewHybrid(${aId}, ${bId}) should return hybrid def`);
  Z.Sim.forceNext('hybrid', 'success');
  Z.DNA.resolveHybrid({
    id: 9001,
    kind: 'hybrid',
    a: aId,
    b: bId,
    staffId: 0,
    odds: { ok: 1, crit: 0 },
  });
  const registered = Z.DATA.animals.find(d => d.id === preview.id);
  assert.ok(registered, `Hybrid ${preview.id} should be registered in Z.DATA.animals`);
  return registered;
}

test('all 15 donor traits and vivid produce measurable visual differences on both adults and babies without mutating cached base geometry', () => {
  const ctx = createGameContext();
  const M = ctx.Z.Models;
  const species = 'tyrannosaurus';

  const baseSnapshots = {};
  for (const baby of [false, true]) {
    const base = M.createAnimal(species, { baby, sex: 'm', seed: 101 });
    assert.ok(base && base.group, `Base ${species} (baby=${baby}) should build`);
    baseSnapshots[baby] = snapshotModel(base);
  }

  for (const traitId of ALL_VISUAL_TRAITS) {
    for (const baby of [false, true]) {
      const baseSnap = baseSnapshots[baby];
      const modModel = M.createAnimal(species, { baby, sex: 'm', traits: [traitId], seed: 101 });
      assert.ok(modModel && modModel.group, `${traitId} (baby=${baby}) should build cleanly`);
      const modSnap = snapshotModel(modModel);

      const addedMeshes = modSnap.meshCount - baseSnap.meshCount;
      const addedVertices = modSnap.vertexCount - baseSnap.vertexCount;
      const vColorDiff = vertexColorDifference(baseSnap, modSnap).maxDiff;
      const matDiff = materialColorDifference(baseSnap, modSnap);
      const emissiveMax = maxEmissiveChannel(modSnap);
      const scaleDiff = Math.max(
        Math.abs(modSnap.rootScale[0] - baseSnap.rootScale[0]),
        Math.abs(modSnap.rootScale[1] - baseSnap.rootScale[1]),
        Math.abs(modSnap.rootScale[2] - baseSnap.rootScale[2])
      );

      const hasMeasurableDiff =
        addedMeshes > 0 ||
        addedVertices > 0 ||
        vColorDiff > 1e-4 ||
        matDiff > 1e-4 ||
        emissiveMax > 1e-4 ||
        scaleDiff > 1e-4;

      assert.ok(
        hasMeasurableDiff,
        `Trait ${traitId} (baby=${baby}) must produce measurable visual difference`
      );

      if (traitId === 'chameleon_skin') {
        assert.ok(matDiff > 1e-4, `chameleon_skin (baby=${baby}) should shift material colors`);
        modModel.update(5.0, { state: 'idle', speed: 0 });
        const shiftedSnap = snapshotModel(modModel);
        assert.ok(
          materialColorDifference(modSnap, shiftedSnap) > 1e-4,
          `chameleon_skin (baby=${baby}) should continue shifting hue over time`
        );
      } else if (traitId === 'vivid') {
        assert.ok(modSnap.clonedGeoCount > 0, `vivid (baby=${baby}) should clone geometries`);
        assert.ok(vColorDiff > 0.01, `vivid (baby=${baby}) should boost vertex colors`);
      } else if (traitId === 'glow_protein' || traitId === 'eel_organ') {
        assert.ok(
          modSnap.basicMeshCount > baseSnap.basicMeshCount,
          `${traitId} (baby=${baby}) should add unlit glow patch mesh`
        );
        assert.ok(emissiveMax > 0.01, `${traitId} (baby=${baby}) should apply emissive glow`);
      } else {
        assert.ok(addedMeshes > 0 && addedVertices > 0, `${traitId} (baby=${baby}) should add ornament mesh and vertices`);
      }

      if (traitId === 'ostrich_legs') {
        assert.ok(modSnap.rootScale[0] > baseSnap.rootScale[0], `ostrich_legs (baby=${baby}) should scale model`);
      }

      if (['frog_repair', 'fox_coat', 'croc_hide', 'bat_sonar', 'cheetah_sprint', 'seal_blubber', 'gull_hardy'].includes(traitId)) {
        assert.ok(matDiff > 1e-4, `${traitId} (baby=${baby}) should tint material colors`);
      }
    }
  }

  for (const baby of [false, true]) {
    const afterBase = M.createAnimal(species, { baby, sex: 'm', seed: 101 });
    assertBaseUnchanged(baseSnapshots[baby], snapshotModel(afterBase), `${species} baby=${baby}`);
  }
});

test('combined traits combine without clobbering or throwing on adults and babies', () => {
  const ctx = createGameContext();
  const M = ctx.Z.Models;
  const species = 'dryosaurus';

  for (const baby of [false, true]) {
    const base = M.createAnimal(species, { baby, sex: 'f', seed: 7 });
    const baseSnap = snapshotModel(base);

    // glow_protein + eel_organ: blended glow color, max glowK, glow patch mesh + emissive
    const modsGlow = M.modsFor(species, ['glow_protein', 'eel_organ']);
    assert.ok(modsGlow && Array.isArray(modsGlow.glow));
    assert.equal(modsGlow.glowK, 0.55);
    assert.ok(Math.abs(modsGlow.glow[0] - 0.375) < 1e-6);
    assert.ok(Math.abs(modsGlow.glow[1] - 0.9) < 1e-6);
    assert.ok(Math.abs(modsGlow.glow[2] - 0.825) < 1e-6);

    const dualGlow = M.createAnimal(species, { baby, sex: 'f', traits: ['glow_protein', 'eel_organ'], seed: 7 });
    assert.ok(dualGlow && dualGlow.group);
    const dualGlowSnap = snapshotModel(dualGlow);
    assert.ok(dualGlowSnap.basicMeshCount > baseSnap.basicMeshCount, `dual glow (baby=${baby}) adds glow mesh`);
    assert.ok(maxEmissiveChannel(dualGlowSnap) > 0.01, `dual glow (baby=${baby}) sets emissive`);

    // deer_legs + peacock_fan + vivid: head antlers + body tail fan + vivid vertex color boost
    const deerOnlySnap = snapshotModel(M.createAnimal(species, { baby, sex: 'f', traits: ['deer_legs'], seed: 7 }));
    const fanOnlySnap = snapshotModel(M.createAnimal(species, { baby, sex: 'f', traits: ['peacock_fan'], seed: 7 }));
    const combo = M.createAnimal(species, { baby, sex: 'f', traits: ['deer_legs', 'peacock_fan', 'vivid'], seed: 7 });
    assert.ok(combo && combo.group);
    const comboSnap = snapshotModel(combo);

    assert.ok(
      comboSnap.meshCount > deerOnlySnap.meshCount && comboSnap.meshCount > fanOnlySnap.meshCount,
      `combo (baby=${baby}) should keep both head antlers and body peacock fan meshes`
    );
    assert.ok(
      comboSnap.vertexCount > deerOnlySnap.vertexCount && comboSnap.vertexCount > fanOnlySnap.vertexCount,
      `combo (baby=${baby}) should include vertices from both add-ons`
    );
    assert.ok(comboSnap.clonedGeoCount > 0, `combo (baby=${baby}) should apply vivid geometry cloning`);
    assert.ok(
      vertexColorDifference(baseSnap, comboSnap).maxDiff > 0.01,
      `combo (baby=${baby}) should apply vivid vertex color boost`
    );
  }
});

test('land dinosaur hybrid swaps Parent B head and jaw, recolors body toward Parent B, adds ornaments on adults and babies, and preserves cached base geometries', () => {
  const ctx = createGameContext();
  const Z = ctx.Z;
  const M = Z.Models;

  const baseSnapshots = { tyrannosaurus: {}, triceratops: {} };
  const parentModels = { tyrannosaurus: {}, triceratops: {} };
  for (const id of ['tyrannosaurus', 'triceratops']) {
    for (const baby of [false, true]) {
      const m = M.createAnimal(id, { baby, sex: 'm', seed: 12 });
      parentModels[id][baby] = m;
      baseSnapshots[id][baby] = snapshotModel(m);
    }
  }

  const hyDef = registerHybrid(Z, 'tyrannosaurus', 'triceratops');
  const hyMods = M.modsFor(hyDef.id);
  assert.ok(hyMods && hyMods.hybBase === 'tyrannosaurus' && hyMods.hybPartner === 'triceratops');
  const hasOrnamentMod = !!(hyMods.crest || hyMods.frill || hyMods.spikes || hyMods.sail);
  assert.equal(hasOrnamentMod, true, 'hybrid mods should select a structural ornament');

  for (const baby of [false, true]) {
    const parentA = parentModels.tyrannosaurus[baby];
    const parentB = parentModels.triceratops[baby];
    const parentASnap = baseSnapshots.tyrannosaurus[baby];

    const hybrid = M.createAnimal(hyDef.id, { baby, sex: 'm', seed: 12 });
    assert.ok(hybrid && hybrid.group && hybrid._I, `Land hybrid (baby=${baby}) should build`);
    const hySnap = snapshotModel(hybrid);

    // 1. Head & jaw swapped to Parent B (triceratops)
    assert.ok(hybrid._I.head && hybrid._I.head.userData.hybridHead, `baby=${baby}: hybridHead metadata should be set`);
    assert.equal(hybrid._I.head.userData.hybridHead.id, 'triceratops');
    const SB = M.kit.dinoSpec('triceratops');
    assert.ok(
      Math.abs(hybrid._I.jaw.position.y - SB.head.jaw[0]) < 1e-6 &&
      Math.abs(hybrid._I.jaw.position.z - SB.head.jaw[1]) < 1e-6,
      `baby=${baby}: jaw position should match Parent B`
    );
    const parentBJawVerts = parentB._I.jaw.children[0].geometry.attributes.position.count;
    const hybridJawVerts = hybrid._I.jaw.children[0].geometry.attributes.position.count;
    assert.equal(hybridJawVerts, parentBJawVerts, `baby=${baby}: jaw mesh should come from Parent B`);

    // 2. Parent A's body vertex colors recolored significantly toward Parent B's palette
    assert.equal(hybrid._I.bodyM.geometry.userData._modCloned, true, `baby=${baby}: body geometry should be cloned`);
    const bodyColA = parentA._I.bodyM.geometry.attributes.color.array;
    const bodyColHy = hybrid._I.bodyM.geometry.attributes.color.array;
    assert.equal(bodyColHy.length, bodyColA.length);
    let bodySumDiff = 0;
    let bodyMaxDiff = 0;
    for (let i = 0; i < bodyColA.length; i++) {
      const d = Math.abs(bodyColHy[i] - bodyColA[i]);
      bodySumDiff += d;
      if (d > bodyMaxDiff) bodyMaxDiff = d;
    }
    const bodyMeanDiff = bodySumDiff / bodyColA.length;
    assert.ok(bodyMeanDiff > 0.02 && bodyMaxDiff > 0.05, `baby=${baby}: body colors should shift significantly toward Parent B (mean=${bodyMeanDiff}, max=${bodyMaxDiff})`);

    // 3. Hybrid ornament geometry added on both adults and babies
    const bodyOrnamentChildren = hybrid._I.body.children.filter(c => c.isMesh && c !== hybrid._I.bodyM);
    const headBaseMeshCount = parentB._I.head.children.filter(c => c.isMesh).length;
    const headExtraMeshes = hybrid._I.head.children.filter(c => c.isMesh).length - headBaseMeshCount;
    assert.ok(
      bodyOrnamentChildren.length > 0 || headExtraMeshes > 0,
      `baby=${baby}: hybrid should attach ornament mesh to body or head`
    );
    assert.ok(
      hySnap.meshCount > parentASnap.meshCount,
      `baby=${baby}: hybrid total meshCount should exceed Parent A`
    );
  }

  // 4. Cached base geometries of Parent A and Parent B are NOT mutated
  for (const id of ['tyrannosaurus', 'triceratops']) {
    for (const baby of [false, true]) {
      const after = M.createAnimal(id, { baby, sex: 'm', seed: 12 });
      assertBaseUnchanged(baseSnapshots[id][baby], snapshotModel(after), `${id} baby=${baby}`);
    }
  }
});

test('sea hybrid (mosasaurus x elasmosaurus) and air hybrid (pteranodon x quetzalcoatlus) recolor body and add ornaments on adults and babies', () => {
  const ctx = createGameContext();
  const Z = ctx.Z;
  const M = Z.Models;

  const pairs = [
    ['mosasaurus', 'elasmosaurus', 'sea'],
    ['pteranodon', 'quetzalcoatlus', 'air'],
  ];

  for (const [aId, bId, realm] of pairs) {
    const baseA = {};
    const baseB = {};
    for (const baby of [false, true]) {
      baseA[baby] = snapshotModel(M.createAnimal(aId, { baby, sex: 'm', seed: 33 }));
      baseB[baby] = snapshotModel(M.createAnimal(bId, { baby, sex: 'm', seed: 33 }));
    }

    const hyDef = registerHybrid(Z, aId, bId);
    assert.equal(hyDef.realm, realm);

    for (const baby of [false, true]) {
      const hybrid = M.createAnimal(hyDef.id, { baby, sex: 'm', seed: 33 });
      assert.ok(hybrid && hybrid.group, `${realm} hybrid ${hyDef.id} (baby=${baby}) should build`);
      const hySnap = snapshotModel(hybrid);

      assert.ok(
        hySnap.meshCount > baseA[baby].meshCount,
        `${realm} hybrid (baby=${baby}) should add ornament mesh(es)`
      );
      assert.ok(
        hySnap.vertexCount > baseA[baby].vertexCount,
        `${realm} hybrid (baby=${baby}) should add ornament vertices`
      );
      assert.ok(hySnap.clonedGeoCount > 0, `${realm} hybrid (baby=${baby}) should clone vertex color geometries`);

      const colDiff = vertexColorDifference(baseA[baby], hySnap);
      assert.ok(
        colDiff.meanDiff > 0.01 && colDiff.maxDiff > 0.04,
        `${realm} hybrid (baby=${baby}) should recolor body toward Parent B (mean=${colDiff.meanDiff}, max=${colDiff.maxDiff})`
      );
    }

    for (const baby of [false, true]) {
      assertBaseUnchanged(baseA[baby], snapshotModel(M.createAnimal(aId, { baby, sex: 'm', seed: 33 })), `${aId} baby=${baby}`);
      assertBaseUnchanged(baseB[baby], snapshotModel(M.createAnimal(bId, { baby, sex: 'm', seed: 33 })), `${bId} baby=${baby}`);
    }
  }
});

test('Z.Models.modsFor and Z.DATA.traits expose distinct visual looks for all donor traits, vivid, and hybrids', () => {
  const ctx = createGameContext();
  const Z = ctx.Z;
  const M = Z.Models;

  // All expected donor traits + vivid exist in Z.DATA.traits with look objects
  const byId = new Map(Z.DATA.traits.map(t => [t.id, t]));
  for (const id of ALL_VISUAL_TRAITS) {
    const t = byId.get(id);
    assert.ok(t, `Trait ${id} should exist in Z.DATA.traits`);
    assert.ok(t.look && typeof t.look === 'object' && Object.keys(t.look).length > 0, `Trait ${id} should have a non-empty look object`);
  }
  for (const t of Z.DATA.traits) {
    if (t.donor) {
      assert.ok(t.look && typeof t.look === 'object' && Object.keys(t.look).length > 0, `Donor trait ${t.id} should have a look object`);
    }
  }
  for (const d of Z.DATA.donors) {
    const t = byId.get(d.gene);
    assert.ok(t && t.look, `Donor ${d.id} gene ${d.gene} should exist in Z.DATA.traits with look`);
  }

  // Unspliced base species has no mods
  assert.equal(M.modsFor('dryosaurus'), null);
  assert.equal(M.modsFor('dryosaurus', []), null);

  // modsFor returns distinct mods for each donor trait + vivid
  const seenModSigs = new Map();
  for (const id of ALL_VISUAL_TRAITS) {
    const mods = M.modsFor('dryosaurus', [id]);
    assert.ok(mods && typeof mods === 'object', `modsFor should return object for ${id}`);
    const sig = JSON.stringify(mods);
    assert.ok(!seenModSigs.has(sig), `modsFor(${id}) collided with ${seenModSigs.get(sig)}: ${sig}`);
    seenModSigs.set(sig, id);
  }

  // Hybrids have distinct mods from base species and from other hybrids, and combine with traits
  const hyLand = registerHybrid(Z, 'tyrannosaurus', 'triceratops');
  const hySea = registerHybrid(Z, 'mosasaurus', 'elasmosaurus');
  const mLand = M.modsFor(hyLand.id);
  const mSea = M.modsFor(hySea.id);
  assert.ok(mLand && mLand.hybBase === 'tyrannosaurus' && mLand.hybPartner === 'triceratops' && mLand.hybPalette);
  assert.ok(mSea && mSea.hybBase === 'mosasaurus' && mSea.hybPartner === 'elasmosaurus' && mSea.hybPalette);
  assert.notEqual(JSON.stringify(mLand), JSON.stringify(mSea));

  const mLandVivid = M.modsFor(hyLand.id, ['vivid', 'glow_protein']);
  assert.equal(mLandVivid.hybBase, 'tyrannosaurus');
  assert.equal(mLandVivid.vivid, 1);
  assert.ok(Array.isArray(mLandVivid.glow));
  assert.ok(M.speciesIds().includes(hyLand.id), 'speciesIds() should include registered hybrid');
  assert.ok(M.speciesIds().includes(hySea.id), 'speciesIds() should include registered sea hybrid');
});
