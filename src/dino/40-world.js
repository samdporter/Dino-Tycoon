// ===== 40-world.js =====
window.Z = window.Z || {};
(function () {
'use strict';
var RENDER = Z.WorldRendererShared;

/* ======================================================================
   Z.World - three.js scene, camera, picking, overlays.  See CONTRACT.md.
   ====================================================================== */

var N = Z.N || 56, T = Z.TILE || 2, W = N * T, D = {}, CH = 8, NCH = Math.ceil(N / CH), builtN = 0;
var SRGB = false; // linear output: matches how Z.Models colours were authored (plain hex colours)
var PI = Math.PI, TAU = PI * 2;

/* ---------------------------------------------------------------- utils */
function isFin(v) { return typeof v === 'number' && isFinite(v); }
function fin(v, fb) { return isFin(v) ? v : fb; }
function clamp(v, a, b) { if (!isFin(v)) return a; return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function sstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
function h2(ix, iy) {
  var n = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177); n ^= n >>> 16;
  return (n >>> 0) / 4294967296;
}
function h3(a, b, c) { return h2(Math.imul(a | 0, 31) + (c | 0) * 7919, b | 0); }
function vnoise(x, y) {
  var ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  var a = h2(ix, iy), b = h2(ix + 1, iy), c = h2(ix, iy + 1), d = h2(ix + 1, iy + 1);
  return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
}
function fbm(x, y, o) {
  var s = 0, a = 0.5, f = 1, n = 0;
  for (var k = 0; k < o; k++) { s += a * vnoise(x * f, y * f); n += a; a *= 0.5; f *= 2.03; }
  return s / n;
}
function rng32(seed) {
  return function () {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function s2l(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
function hex3(h) {
  if (typeof h === 'string') h = parseInt(h.replace('#', ''), 16);
  if (!(h >= 0)) h = 0x888888;
  return [(h >> 16 & 255) / 255, (h >> 8 & 255) / 255, (h & 255) / 255];
}
function lin3(h) { var c = hex3(h); return SRGB ? [s2l(c[0]), s2l(c[1]), s2l(c[2])] : c; }
function tcol(h) { var l = lin3(h); return new THREE.Color().setRGB(l[0], l[1], l[2]); }
function mix3(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
function mul3(a, k) { return [a[0] * k, a[1] * k, a[2] * k]; }
function wrapPI(a) { if (!isFin(a)) return 0; a = (a + PI) % TAU; if (a < 0) a += TAU; return a - PI; }
function mkCanvas(w, h) { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

/* --------------------------------------------------- merged geometry builder */
function MB() { this.p = []; this.n = []; this.c = []; this.u = []; this.i = []; }
MB.prototype.vtx = function (x, y, z, nx, ny, nz, col, u, v) {
  var k = this.p.length / 3;
  this.p.push(x, y, z); this.n.push(nx, ny, nz); this.c.push(col[0], col[1], col[2]); this.u.push(u || 0, v || 0);
  return k;
};
MB.prototype.tri = function (a, b, c) { this.i.push(a, b, c); };
// quad p0..p3 counter-clockwise seen from the normal side; uv maps p0->(u0,v0) p1->(u1,v0) p2->(u1,v1) p3->(u0,v1)
MB.prototype.quad = function (p0, p1, p2, p3, nx, ny, nz, col, u0, v0, u1, v1) {
  u0 = u0 || 0; v0 = v0 || 0; if (u1 === undefined) u1 = 1; if (v1 === undefined) v1 = 1;
  var a = this.vtx(p0[0], p0[1], p0[2], nx, ny, nz, col, u0, v0);
  var b = this.vtx(p1[0], p1[1], p1[2], nx, ny, nz, col, u1, v0);
  var c = this.vtx(p2[0], p2[1], p2[2], nx, ny, nz, col, u1, v1);
  var d = this.vtx(p3[0], p3[1], p3[2], nx, ny, nz, col, u0, v1);
  this.i.push(a, b, c, a, c, d);
};
var _q0 = [0, 0, 0], _q1 = [0, 0, 0], _q2 = [0, 0, 0], _q3 = [0, 0, 0];
function q4(a, b, c) { a[0] = b; a[1] = c; }
// axis aligned box; shade: darkens sides/bottom a bit for fake AO
MB.prototype.box = function (x0, y0, z0, x1, y1, z1, col, noBottom) {
  var c = col, cs = [col[0] * 0.86, col[1] * 0.86, col[2] * 0.86], cb = [col[0] * 0.6, col[1] * 0.6, col[2] * 0.6];
  // top
  this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], 0, 1, 0, c);
  // +z
  this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], 0, 0, 1, cs);
  // -z
  this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], 0, 0, -1, cs);
  // +x
  this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], 1, 0, 0, cs);
  // -x
  this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], -1, 0, 0, cs);
  if (!noBottom) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], 0, -1, 0, cb);
};
// append a THREE geometry (flat shaded) with matrix and colour fn
var _m4 = null, _v3 = null;
MB.prototype.addGeo = function (geo, mat, col, vary) {
  var g = geo.index ? geo.toNonIndexed() : geo;
  var pa = g.attributes.position, cnt = pa.count;
  var nm = new THREE.Matrix3().getNormalMatrix(mat);
  var a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  for (var t = 0; t < cnt; t += 3) {
    a.fromBufferAttribute(pa, t).applyMatrix4(mat);
    b.fromBufferAttribute(pa, t + 1).applyMatrix4(mat);
    c.fromBufferAttribute(pa, t + 2).applyMatrix4(mat);
    e1.subVectors(b, a); e2.subVectors(c, a); n.crossVectors(e1, e2).normalize();
    var k = vary ? vary(a, b, c, n) : 1, cc = [col[0] * k, col[1] * k, col[2] * k];
    var i0 = this.vtx(a.x, a.y, a.z, n.x, n.y, n.z, cc, 0, 0);
    var i1 = this.vtx(b.x, b.y, b.z, n.x, n.y, n.z, cc, 0, 0);
    var i2 = this.vtx(c.x, c.y, c.z, n.x, n.y, n.z, cc, 0, 0);
    this.i.push(i0, i1, i2);
  }
};
MB.prototype.addSmoothGeo = function (geo, mat, col, vary) {
  var g = geo.index ? geo.toNonIndexed() : geo;
  var pa = g.attributes.position, na = g.attributes.normal, cnt = pa.count;
  var nm = new THREE.Matrix3().getNormalMatrix(mat);
  var v = new THREE.Vector3(), n = new THREE.Vector3();
  for (var t = 0; t < cnt; t += 3) {
    var ids = [];
    for (var k = 0; k < 3; k++) {
      v.fromBufferAttribute(pa, t + k).applyMatrix4(mat);
      if (na) n.fromBufferAttribute(na, t + k).applyMatrix3(nm).normalize(); else n.set(0, 1, 0);
      var vk = vary ? vary(v, n) : clamp(0.90 + 0.12 * n.y, 0.78, 1.04);
      ids.push(this.vtx(v.x, v.y, v.z, n.x, n.y, n.z, [col[0] * vk, col[1] * vk, col[2] * vk], 0, 0));
    }
    this.i.push(ids[0], ids[1], ids[2]);
  }
};
MB.prototype.geometry = function () {
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.p), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.n), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.c), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.u), 2));
  var big = this.p.length / 3 > 65000;
  g.setIndex(new THREE.BufferAttribute(big ? new Uint32Array(this.i) : new Uint16Array(this.i), 1));
  g.computeBoundingSphere(); g.computeBoundingBox();
  return g;
};
MB.prototype.empty = function () { return this.i.length === 0; };

/* ------------------------------------------------------------- global state */
var G = { inited: false, t: 0, frameNo: 0, time: 0.5, daylight: 1, night: 0, sunE: 1, speed: 1, shadows: true, detail: 2, impostors: false };
var renderer, scene, camera, root;
var maxAniso = 4;
var TEX = {};
var MAT = {};

/* ------------------------------------------------------ shared textures */
function texFrom(c, rep, srgb) { return RENDER.canvasTexture(THREE, SRGB, maxAniso, c, rep, srgb); }
function makeSignTex() {
  var c = mkCanvas(512, 192), x = c.getContext('2d');
  var g = x.createLinearGradient(0, 0, 0, 192); g.addColorStop(0, '#1d6a6a'); g.addColorStop(1, '#0f3b3a');
  x.fillStyle = g; x.fillRect(0, 0, 512, 192);
  x.strokeStyle = '#f3e3b0'; x.lineWidth = 9; x.strokeRect(11, 11, 490, 170);
  x.strokeStyle = '#d9a441'; x.lineWidth = 3; x.strokeRect(22, 22, 468, 148);
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = 'bold 34px Georgia, "Times New Roman", serif'; x.fillStyle = '#f3e3b0'; x.fillText('A M B E R   A C R E S', 256, 48);
  x.font = 'bold 84px Georgia, "Times New Roman", serif';
  x.fillStyle = 'rgba(0,0,0,0.35)'; x.fillText('PARK', 260, 124);
  x.fillStyle = '#ffb81f'; x.fillText('PARK', 256, 119);
  x.fillStyle = '#f3e3b0'; x.beginPath(); x.arc(70, 120, 7, 0, TAU); x.arc(442, 120, 7, 0, TAU); x.fill();
  return texFrom(c, false);
}

/* --------------------------------------------------------- atmosphere owner */
var ATM = null;
function createAtmosphere() {
  ATM = RENDER.createAtmosphere({ THREE: THREE, Z: Z, scene: scene, materials: MAT, graphics: G, clouds: clouds,
    srgb: SRGB, width: W, view: view, streetView: SV, camera: camera, rng32: rng32,
    fogRange: { near: 1.3, far: 3.5 } });
  ATM.buildLighting();
}

function buildMaterials() {
  var white = new THREE.Color(1, 1, 1);
  var sharedTextures = RENDER.createWorldTextures({ THREE: THREE, srgb: SRGB, anisotropy: maxAniso, createCanvas: mkCanvas, rng32: rng32, tau: TAU }).build();
  TEX.grain = sharedTextures.grain; TEX.path = sharedTextures.path; TEX.chain = sharedTextures.chain; TEX.blob = sharedTextures.blob;
  TEX.glow = sharedTextures.glow; TEX.tile = sharedTextures.tile;
  MAT.terrain = new THREE.MeshLambertMaterial({ map: TEX.grain, vertexColors: true });
  MAT.outer = new THREE.MeshLambertMaterial({ map: TEX.grain, vertexColors: true });
  MAT.path = new THREE.MeshLambertMaterial({ map: TEX.path, vertexColors: true });
  MAT.solid = new THREE.MeshLambertMaterial({ vertexColors: true });
  MAT.chain = new THREE.MeshLambertMaterial({ map: TEX.chain, vertexColors: true, transparent: true, depthWrite: false });
  MAT.glass = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.22, depthWrite: false });
  MAT.glass.emissive = tcol('#3a5a66'); MAT.glass.emissiveIntensity = 0.5;
  MAT.shadow = new THREE.MeshBasicMaterial({ map: TEX.blob, transparent: true, depthWrite: false, opacity: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  MAT.shadow.color = new THREE.Color(0x000000);
  MAT.chain.polygonOffset = false;
}

function init(container) {
  if (G.inited) return;
  D = Z.DATA || {};
  N = Z.N || 56; T = Z.TILE || 2; W = N * T; NCH = Math.ceil(N / CH); builtN = N;
  G.container = container || document.body;
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.outputEncoding = SRGB ? THREE.sRGBEncoding : THREE.LinearEncoding;
  renderer.setClearColor(0x8fb6d8, 1);
  if (renderer.shadowMap) {
    renderer.shadowMap.enabled = !!G.shadows;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }
  maxAniso = Math.min(4, renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1);
  var dom = renderer.domElement;
  dom.style.display = 'block'; dom.style.width = '100%'; dom.style.height = '100%'; dom.style.touchAction = 'none';
  dom.style.outline = 'none';
  dom.addEventListener('webglcontextlost', function (e) { e.preventDefault(); G.lost = true; }, false);
  dom.addEventListener('webglcontextrestored', function () { G.lost = false; if (renderer) resize(); }, false);
  G.container.appendChild(dom);
  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xb8dcf5, 150, 430);
  camera = new THREE.PerspectiveCamera(42, 1, 0.5, 1100);
  root = new THREE.Group(); scene.add(root);
  createAtmosphere();
  buildMaterials();
  ATM.buildSky();
  buildTerrain();
  buildOuter();
  buildSurroundings();
  buildPathsFences();
  buildObjectsSystem();
  buildEntitySystem();
  buildOverlays();
  buildPreview();
  ATM.buildRain(rng32);
  buildCameraSystem();
  hookBus();
  G.inited = true;
  resetAll();
  resize();
  ATM.updateAtmosphere();
}

function resize() {
  if (!renderer) return;
  var c = G.container, w = (c && c.clientWidth) || window.innerWidth, h = (c && c.clientHeight) || window.innerHeight;
  w = Math.max(2, w); h = Math.max(2, h);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, G.prCap || 2));
  renderer.setSize(w, h, false);
  G.w = w; G.h = h;
  camera.aspect = w / h;
  G.baseFov = camera.fov = w / h < 0.8 ? 52 : (w / h < 1.2 ? 46 : 40);
  camera.updateProjectionMatrix();
}

/* ---------------------------------------------------------------- terrain */
var SEAM = null, SEAPREV = null, SEA_SAND = null, SEA_DEEP = null;
var S2, TH, TE, tBase, WLT, WLV, WLS, tGeo, tPos, tNor, tCol, tUV, tMesh, TC = [], waterIdx = -1, terrDirty = null;
var AMP = { grass: 0.07, savannah: 0.06, dirt: 0.08, sand: 0.035, snow: 0.025, rainforest: 0.08, forest: 0.08, rock: 0.13, water: 0.03 };
var WATER_Y = -0.1, DEPTH_MAX = 0.42;
var waterMesh = null;
var ESTEP = 0.5, elevTouched = false;
var ROCK = null;
function mapB() {
  var s = Z.state, m = s && s.map;
  if (!m || typeof m.i0 !== 'number') return { i0: 0, j0: 0, i1: N - 1, j1: N - 1 };
  return m;
}
function inMapT(i, j) { var m = mapB(); return i >= m.i0 && i <= m.i1 && j >= m.j0 && j <= m.j1; }
function elevAt(i, j) {
  var s = Z.state, e = s && s.elev; if (!e) return 0;
  i = i < 0 ? 0 : i > N ? N : i; j = j < 0 ? 0 : j > N ? N : j;
  return e[i + j * (N + 1)] * ESTEP;
}

function setupTerrainTables() {
  var ts = (D.terrain && D.terrain.length) ? D.terrain : [{ id: 'grass', colour: '#6fae4a' }];
  TC = []; waterIdx = -1;
  ts.forEach(function (t, k) {
    var a = AMP[t.id];
    TC.push({ id: t.id, c: lin3(t.colour), amp: a === undefined ? 0.06 : a });
    if (t.id === 'water') waterIdx = k;
  });
  if (waterIdx >= 0) TC[waterIdx].c = lin3('#4f7a72');
}
function buildTerrain() {
  if (tMesh) { root.remove(tMesh); if (tGeo) tGeo.dispose(); tMesh = null; tGeo = null; }
  setupTerrainTables();
  S2 = 2 * N + 1;
  var nv = S2 * S2;
  TH = new Float32Array(nv); TE = new Float32Array(nv); tBase = new Float32Array(nv * 3);
  ESTEP = Z.ELEV_STEP || 0.5; ROCK = lin3('#8f8674');
  tPos = new Float32Array(nv * 3); tNor = new Float32Array(nv * 3); tCol = new Float32Array(nv * 3); tUV = new Float32Array(nv * 2);
  var idxLen = (S2 - 1) * (S2 - 1) * 6;
  var idx = nv > 65535 ? new Uint32Array(idxLen) : new Uint16Array(idxLen), p = 0;
  for (var b = 0; b < S2 - 1; b++) for (var a = 0; a < S2 - 1; a++) {
    var v = a + b * S2;
    idx[p++] = v; idx[p++] = v + S2; idx[p++] = v + 1;
    idx[p++] = v + 1; idx[p++] = v + S2; idx[p++] = v + S2 + 1;
  }
  tGeo = new THREE.BufferGeometry();
  tGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3).setUsage(THREE.DynamicDrawUsage));
  tGeo.setAttribute('normal', new THREE.BufferAttribute(tNor, 3).setUsage(THREE.DynamicDrawUsage));
  tGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3).setUsage(THREE.DynamicDrawUsage));
  tGeo.setAttribute('uv', new THREE.BufferAttribute(tUV, 2));
  tGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  tGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(W / 2, 1.5, W / 2), W);
  tGeo.boundingBox = new THREE.Box3(new THREE.Vector3(0, -3, 0), new THREE.Vector3(W, 8, W));
  tMesh = new THREE.Mesh(tGeo, MAT.terrain);
  tMesh.frustumCulled = false;
  tMesh.receiveShadow = true;
  root.add(tMesh);
  for (b = 0; b < S2; b++) for (a = 0; a < S2; a++) {
    var q = a + b * S2;
    tUV[q * 2] = a * T * 0.5 / 9; tUV[q * 2 + 1] = b * T * 0.5 / 9;
    tPos[q * 3] = a * T * 0.5; tPos[q * 3 + 2] = b * T * 0.5; tNor[q * 3 + 1] = 1;
  }
}
function calcVertex(a, b) {
  var s = Z.state, ter = s && s.terrain, v = a + b * S2;
  var x = a * T * 0.5, z = b * T * 0.5;
  var i0, i1, j0, j1;
  if (a & 1) { i0 = i1 = (a - 1) >> 1; } else { i0 = (a >> 1) - 1; i1 = a >> 1; }
  if (b & 1) { j0 = j1 = (b - 1) >> 1; } else { j0 = (b >> 1) - 1; j1 = b >> 1; }
  var r = 0, g = 0, bl = 0, ws = 0, wat = 0, amp = 0, outW = 0, mp = mapB(), seaW = 0;
  for (var j = j0; j <= j1; j++) for (var i = i0; i <= i1; i++) {
    if (i < 0 || j < 0 || i >= N || j >= N) continue;
    var tid = ter ? ter[i + j * N] : 0, tc = TC[tid] || TC[0];
    var w = 0.7 + 0.6 * h2(i * 7 + a, j * 13 + b);
    if (SEAM && tid === waterIdx && SEAM[i + j * N]) {
      // sea bed: pale sand in the shallows fading to deep teal (seen through the translucent water)
      var sdp = clamp(-(elevAt(i, j) + elevAt(i + 1, j + 1) + elevAt(i + 1, j) + elevAt(i, j + 1)) / 4 / 1.6, 0, 1), sk = sstep(0, 1, sdp);
      r += (SEA_SAND[0] + (SEA_DEEP[0] - SEA_SAND[0]) * sk) * w; g += (SEA_SAND[1] + (SEA_DEEP[1] - SEA_SAND[1]) * sk) * w; bl += (SEA_SAND[2] + (SEA_DEEP[2] - SEA_SAND[2]) * sk) * w;
      ws += w; amp += 0.02 * w; wat += w; seaW += w;
      continue;
    }
    r += tc.c[0] * w; g += tc.c[1] * w; bl += tc.c[2] * w; ws += w; amp += tc.amp * w;
    if (tid === waterIdx) wat += w;
    if (i < mp.i0 || i > mp.i1 || j < mp.j0 || j > mp.j1) outW += w;
  }
  if (ws === 0) { var tc0 = TC[0]; r = tc0.c[0]; g = tc0.c[1]; bl = tc0.c[2]; ws = 1; amp = tc0.amp; }
  r /= ws; g /= ws; bl /= ws; amp /= ws;
  var fr = wat / ws, fsea = seaW / ws, ffr = (wat - seaW) / ws;
  // elevation: bilinear over tile corners (even a,b sit exactly on corners)
  var ia = a >> 1, ib = b >> 1, fa = (a & 1) ? 0.5 : 0, fb = (b & 1) ? 0.5 : 0, el;
  if (fa === 0 && fb === 0) el = elevAt(ia, ib);
  else el = (elevAt(ia, ib) * (1 - fa) + elevAt(ia + 1, ib) * fa) * (1 - fb) + (elevAt(ia, ib + 1) * (1 - fa) + elevAt(ia + 1, ib + 1) * fa) * fb;
  var hgt = el - DEPTH_MAX * sstep(0.3, 0.9, ffr);
  if (fsea > 0) hgt = lerp(hgt, Math.min(el, -0.25), sstep(0.3, 0.9, fsea));
  if (fr > 0.05 && fr < 0.95) {
    var wet = sstep(0.08, 0.5, fr) * (1 - 0.5 * sstep(0.7, 1.0, fr));
    r = lerp(r, 0.36, wet * 0.28); g = lerp(g, 0.33, wet * 0.28); bl = lerp(bl, 0.26, wet * 0.28);
  }
  var mv = Z.MoatsWorld ? Z.MoatsWorld.vtx(a, b) : null;   // moats package: trenches cut into the mesh
  var rv = Z.RealmsWorld ? Z.RealmsWorld.vtx(a, b, hgt) : null;   // realms package: sunk tank basins, sea-bed trenches under tunnels
  if (rv && (!mv || rv.drop >= mv.drop)) mv = rv;
  if (mv) hgt -= mv.drop;
  var n1 = fbm(x * 0.11 + 3.1, z * 0.11 + 9.7, 3) - 0.5, n2 = h2(a * 3 + 1, b * 7 + 5) - 0.5, n3 = fbm(x * 0.45, z * 0.45, 2) - 0.5;
  var m = 1 + amp * (n1 * 2.2 + n2 * 0.9 + n3 * 1.2);
  var hue = 1 + amp * n1 * 0.9;
  r = r * m * (2 - hue); g = g * m * hue; bl = bl * m;
  if (outW > 0) {
    // land the player does not own: duller, darker, wilder
    var o = outW / ws * (1 - fsea), lum = 0.3 * r + 0.59 * g + 0.11 * bl;
    var wr = lum * 0.74 + 0.01, wg = lum * 0.88 + 0.02, wb = lum * 0.58;
    r = lerp(r, wr * 0.82, 0.78 * o); g = lerp(g, wg * 0.82, 0.78 * o); bl = lerp(bl, wb * 0.82, 0.78 * o);
  }
  if (mv) { r = lerp(r, mv.r, mv.k); g = lerp(g, mv.g, mv.k); bl = lerp(bl, mv.b, mv.k); }
  tBase[v * 3] = r; tBase[v * 3 + 1] = g; tBase[v * 3 + 2] = bl;
  tCol[v * 3] = r; tCol[v * 3 + 1] = g; tCol[v * 3 + 2] = bl;
  TE[v] = el; TH[v] = hgt;
  tPos[v * 3] = x; tPos[v * 3 + 1] = hgt; tPos[v * 3 + 2] = z;
}
function calcNormals(a0, a1, b0, b1) {
  var hs = T * 0.5;
  for (var b = b0; b <= b1; b++) for (var a = a0; a <= a1; a++) {
    var v = a + b * S2;
    var aE = Math.min(S2 - 1, a + 1), aW = Math.max(0, a - 1), bS = Math.min(S2 - 1, b + 1), bN = Math.max(0, b - 1);
    var hx = (TH[aE + b * S2] - TH[aW + b * S2]) / ((aE - aW) * hs);
    var hz = (TH[a + bS * S2] - TH[a + bN * S2]) / ((bS - bN) * hs);
    var l = Math.sqrt(hx * hx + 1 + hz * hz), ny = 1 / l;
    tNor[v * 3] = -hx / l; tNor[v * 3 + 1] = ny; tNor[v * 3 + 2] = -hz / l;
    // slope shading: steep faces read as exposed rock/earth; dips darker, crests lighter
    var cr = TH[v] - 0.25 * (TH[aE + b * S2] + TH[aW + b * S2] + TH[a + bS * S2] + TH[a + bN * S2]);
    var k = 1 + clamp(cr * 0.45, -0.14, 0.1);
    var rt = sstep(0.0, 1.0, clamp((0.965 - ny) / 0.13, 0, 1));
    var br = tBase[v * 3] * k, bg = tBase[v * 3 + 1] * k, bb = tBase[v * 3 + 2] * k;
    if (rt > 0.001) {
      var st = 0.82 + 0.3 * (0.5 + 0.5 * Math.sin(TH[v] * 13 + h2(a, b) * 1.2)) + 0.1 * (h2(a * 5 + 3, b * 11 + 1) - 0.5);
      br = lerp(br, ROCK[0] * st, rt * 0.92); bg = lerp(bg, ROCK[1] * st, rt * 0.92); bb = lerp(bb, ROCK[2] * st, rt * 0.92);
    }
    tCol[v * 3] = br; tCol[v * 3 + 1] = bg; tCol[v * 3 + 2] = bb;
  }
}
function refreshSea(box) {
  if (!SEA_SAND) { SEA_SAND = lin3('#d9c995'); SEA_DEEP = lin3('#2f6a7a'); }
  var sm = Z.Sim && Z.Sim.seaMask ? Z.Sim.seaMask(true) : null, k;
  if (sm && SEAPREV && box) {
    var a0 = N, b0 = N, a1 = -1, b1 = -1;
    for (k = 0; k < N * N; k++) if (sm[k] !== SEAPREV[k]) { var x = k % N, y = (k / N) | 0; if (x < a0) a0 = x; if (x > a1) a1 = x; if (y < b0) b0 = y; if (y > b1) b1 = y; }
    if (a1 >= 0) { box.i0 = Math.min(box.i0, a0 - 1); box.j0 = Math.min(box.j0, b0 - 1); box.i1 = Math.max(box.i1, a1 + 1); box.j1 = Math.max(box.j1, b1 + 1); }
  }
  SEAM = sm; SEAPREV = sm ? sm.slice() : null;
}
function terrainRange(i0, j0, i1, j1) {
  var bx = { i0: i0, j0: j0, i1: i1, j1: j1 }; refreshSea(bx);
  i0 = Math.max(0, bx.i0); j0 = Math.max(0, bx.j0); i1 = Math.min(N - 1, bx.i1); j1 = Math.min(N - 1, bx.j1);
  var a0 = clamp(2 * i0, 0, S2 - 1), a1 = clamp(2 * i1 + 2, 0, S2 - 1), b0 = clamp(2 * j0, 0, S2 - 1), b1 = clamp(2 * j1 + 2, 0, S2 - 1);
  for (var b = b0; b <= b1; b++) for (var a = a0; a <= a1; a++) calcVertex(a, b);
  calcNormals(Math.max(0, a0 - 1), Math.min(S2 - 1, a1 + 1), Math.max(0, b0 - 1), Math.min(S2 - 1, b1 + 1));
  var rb0 = Math.max(0, b0 - 1), rb1 = Math.min(S2 - 1, b1 + 1);
  var off = rb0 * S2 * 3, cnt = (rb1 - rb0 + 1) * S2 * 3;
  var at = tGeo.attributes;
  ['position', 'normal', 'color'].forEach(function (k) {
    at[k].updateRange.offset = off; at[k].updateRange.count = cnt; at[k].needsUpdate = true;
  });
  waterDirty = true;
  var full = i0 <= 0 && j0 <= 0 && i1 >= N - 1 && j1 >= N - 1;
  if (typeof outerSig !== 'undefined') {
    if (full) buildOuter(); else if (i0 <= 0 || j0 <= 0 || i1 >= N - 1 || j1 >= N - 1) refreshOuter();
    if (full) { rebuildWild(); rebuildWall(); }
    else if (wallNear(i0, j0, i1, j1)) rebuildWall();
  }
  if (elevTouched || full) { elevTouched = false; reseatWorld(); }
}
var waterDirty = false;
var SEA_Y = WATER_Y;   // sea surface: elev 0 + WATER_Y
function ensureWaterMat() {
  if (MAT.water) return MAT.water;
  MAT.water = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uTime: { value: 0 }, uLight: { value: 1 }, uSky: { value: new THREE.Color(0.6, 0.8, 1) },
      uDeep: { value: tcol('#1f6a8c') }, uShallow: { value: tcol('#58b6c0') }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunCol: { value: new THREE.Color(1, 1, 1) }, uSunI: { value: 1 }
    }]),
    vertexShader: [
      'attribute float aDepth; attribute float aSea; varying float vDepth; varying float vSea; varying vec3 vW; uniform float uTime;',
      '#include <fog_pars_vertex>',
      'void main(){ vDepth = aDepth; vSea = aSea; vec4 wp = modelMatrix*vec4(position,1.0);',
      ' float sw = (sin(wp.x*0.9+uTime*1.1+wp.z*0.35)+cos(wp.z*1.1-uTime*0.9))*0.035*aSea*smoothstep(0.1,0.6,aDepth);',
      ' wp.y += (sin(wp.x*1.9+uTime*1.4)+cos(wp.z*2.3+uTime*1.1))*0.012*smoothstep(0.0,0.2,aDepth) + sw;',
      ' vW = wp.xyz; vec4 mvPosition = viewMatrix*wp; gl_Position = projectionMatrix*mvPosition;',
      ' #include <fog_vertex>',
      '}'
    ].join('\n'),
    fragmentShader: [
      'uniform float uTime; uniform float uLight; uniform vec3 uSky; uniform vec3 uDeep; uniform vec3 uShallow; uniform vec3 uSunDir; uniform vec3 uSunCol; uniform float uSunI;',
      'varying float vDepth; varying float vSea; varying vec3 vW;',
      '#include <fog_pars_fragment>',
      'void main(){',
      ' vec3 V = normalize(cameraPosition - vW); float t = uTime; vec2 p = vW.xz;',
      ' float dx = cos(p.x*1.7+t*1.3)*0.5 + cos((p.x+p.y)*2.9-t*1.9)*0.35 + cos(p.y*4.1+t*2.3)*0.15;',
      ' float dz = cos(p.y*1.5-t*1.1)*0.5 + cos((p.x-p.y)*3.3+t*1.7)*0.35 + cos(p.x*3.7-t*2.0)*0.15;',
      ' float sw = 1.0 - vSea*0.35; dx += vSea*(cos(p.x*0.45+t*0.8)*0.6+cos((p.x-p.y)*0.7-t*0.6)*0.5); dz += vSea*(cos(p.y*0.5-t*0.7)*0.6+cos((p.x+p.y)*0.6+t*0.5)*0.5);',
      ' vec3 n = normalize(vec3(-dx*0.14*sw*0.7,1.0,-dz*0.14*sw*0.7));',
      ' float fres = pow(1.0-max(dot(n,V),0.0),3.0);',
      ' float dd = vDepth; float dm = mix(0.42, 1.1, vSea);',
      ' vec3 col = mix(uShallow,uDeep,smoothstep(0.0,dm,dd));',
      ' col = mix(col,uSky,clamp(0.10+fres*0.8,0.0,1.0));',
      ' vec3 R = reflect(-V,n); float sp = pow(max(dot(R,uSunDir),0.0),80.0)*uSunI;',
      ' float w1 = sin(p.x*2.3+sin(p.y*1.7+t*0.7)*1.6+t*0.6)*sin(p.y*2.1+sin(p.x*1.9-t*0.5)*1.6); float glint = smoothstep(0.55,1.0,w1)*0.09*(1.0-0.65*vSea);',
      ' col *= uLight; col += uSunCol*sp + vec3(glint)*uLight;',
      ' float foam = smoothstep(0.0,0.012,dd)*(1.0-smoothstep(0.012,0.07,dd));',
      ' float bankFoam = smoothstep(0.0,0.02,dd)*(1.0-smoothstep(0.03,0.18,dd))*(1.0-vSea)*0.35;',
      ' float wash = 0.5+0.5*sin(dd*34.0-t*1.6+p.x*0.4); float band = smoothstep(0.0,0.03,dd)*(1.0-smoothstep(0.05,0.2,dd))*wash*vSea;',
      ' col += vec3(0.55,0.62,0.6)*(foam*(0.6+0.4*sin(p.x*5.0+t*2.0))+bankFoam+band*0.55)*uLight;',
      ' float a = mix(smoothstep(0.0,0.10,dd)*0.84, 0.28+0.62*smoothstep(0.06,0.9,dd), vSea); a = max(a, max(sp*0.6, max(foam*0.55, max(bankFoam*0.45, band*0.5))));',
      ' gl_FragColor = vec4(col,a);',
      ' #include <encodings_fragment>',
      ' #include <fog_fragment>',
      '}'
    ].join('\n')
  });
  return MAT.water;
}
function rebuildWater() {
  waterDirty = false;
  var s = Z.state, ter = s && s.terrain, dt = s && s.ditch, any = false;
  if (!WLT) WLT = new Float32Array(N * N);
  WLT.fill(-99);
  if (ter && waterIdx >= 0) for (var k = 0; k < ter.length; k++) if (ter[k] === waterIdx) { any = true; break; }
  if (!any && Z.MoatsWorld && Z.MoatsWorld.hasWater()) any = true;
  if (waterMesh) { root.remove(waterMesh); waterMesh.geometry.dispose(); waterMesh = null; }
  if (!any) return;
  var sea = Z.Sim && Z.Sim.seaMask ? Z.Sim.seaMask(true) : new Uint8Array(N * N);
  function vtxHasOnlyPlainLand(aa, bb) {
    var i0 = (aa & 1) ? ((aa - 1) >> 1) : ((aa >> 1) - 1), i1 = (aa & 1) ? i0 : (aa >> 1);
    var j0 = (bb & 1) ? ((bb - 1) >> 1) : ((bb >> 1) - 1), j1 = (bb & 1) ? j0 : (bb >> 1);
    for (var jj = j0; jj <= j1; jj++) for (var ii = i0; ii <= i1; ii++) {
      if (ii < 0 || jj < 0 || ii >= N || jj >= N) continue;
      var nt = ii + jj * N;
      if (ter && waterIdx >= 0 && ter[nt] === waterIdx) return false;
      if (dt && dt[nt]) return false;
    }
    return true;
  }
  function isFreshInteriorVtx(aa, bb) {
    var i0 = (aa & 1) ? ((aa - 1) >> 1) : ((aa >> 1) - 1), i1 = (aa & 1) ? i0 : (aa >> 1);
    var j0 = (bb & 1) ? ((bb - 1) >> 1) : ((bb >> 1) - 1), j1 = (bb & 1) ? j0 : (bb >> 1);
    var anyF = false;
    for (var jj = j0; jj <= j1; jj++) for (var ii = i0; ii <= i1; ii++) {
      if (ii < 0 || jj < 0 || ii >= N || jj >= N) continue;
      var nt = ii + jj * N;
      if (!ter || ter[nt] !== waterIdx || sea[nt]) return false;
      anyF = true;
    }
    return anyF;
  }
  // connected (8-way) bodies of one kind: flat fresh bodies sit at min corner + WATER_Y, sloped ones grade per tile above the bed; sea sits at SEA_Y
  var lab = new Int16Array(N * N).fill(-1), stack = [], nb = 0, i, j, q, di, dj;
  if (!WLV) WLV = new Float32Array(S2 * S2);
  if (!WLS) WLS = new Uint8Array(S2 * S2);
  WLV.fill(1e9); WLS.fill(0);
  if (ter && waterIdx >= 0) for (q = 0; q < N * N; q++) {
    if (ter[q] !== waterIdx || lab[q] >= 0) continue;
    var tiles = [], mn = 1e9, isSea = sea[q] === 1;
    lab[q] = nb; stack.push(q);
    while (stack.length) {
      var t = stack.pop(); tiles.push(t);
      i = t % N; j = (t / N) | 0;
      var c0 = Math.min(Math.min(elevAt(i, j), elevAt(i + 1, j)), Math.min(elevAt(i, j + 1), elevAt(i + 1, j + 1)));
      if (c0 < mn) mn = c0;
      for (dj = -1; dj <= 1; dj++) for (di = -1; di <= 1; di++) {
        var ni = i + di, nj = j + dj; if (ni < 0 || nj < 0 || ni >= N || nj >= N) continue;
        var nq = ni + nj * N; if (ter[nq] === waterIdx && lab[nq] < 0 && (sea[nq] === 1) === isSea) { lab[nq] = nb; stack.push(nq); }
      }
    }
    for (var tt = 0; tt < tiles.length; tt++) {
      var ti = tiles[tt] % N, tj = (tiles[tt] / N) | 0;
      var tlvl;
      if (isSea) {
        tlvl = SEA_Y;
      } else {
        var e00 = elevAt(ti, tj), e10 = elevAt(ti + 1, tj), e01 = elevAt(ti, tj + 1), e11 = elevAt(ti + 1, tj + 1);
        var cMin = Math.min(Math.min(e00, e10), Math.min(e01, e11));
        var cAvg = 0.25 * (e00 + e10 + e01 + e11);
        tlvl = Math.max(mn + WATER_Y, cMin + WATER_Y, cAvg - DEPTH_MAX + 0.16);
      }
      WLT[tiles[tt]] = tlvl;
      var aLo = 2 * ti, aHi = 2 * ti + 2, bLo = 2 * tj, bHi = 2 * tj + 2;
      for (var bb = Math.max(0, bLo - 1); bb <= Math.min(S2 - 1, bHi + 1); bb++) {
        for (var aa = Math.max(0, aLo - 1); aa <= Math.min(S2 - 1, aHi + 1); aa++) {
          var vq = aa + bb * S2;
          if (aa >= aLo && aa <= aHi && bb >= bLo && bb <= bHi) {
            WLV[vq] = WLV[vq] > 1e8 ? tlvl : Math.max(WLV[vq], tlvl);
            if (isSea) WLS[vq] = 1;
          } else if (vtxHasOnlyPlainLand(aa, bb)) {
            if (tlvl < WLV[vq]) { WLV[vq] = tlvl; WLS[vq] = isSea ? 1 : 0; }
            else if (isSea && tlvl === WLV[vq]) WLS[vq] = 1;
          }
        }
      }
    }
    if (!isSea) {
      for (var tt2 = 0; tt2 < tiles.length; tt2++) {
        var ti2 = tiles[tt2] % N, tj2 = (tiles[tt2] / N) | 0;
        for (var bb2 = 2 * tj2; bb2 <= 2 * tj2 + 2; bb2++) for (var aa2 = 2 * ti2; aa2 <= 2 * ti2 + 2; aa2++) {
          if (isFreshInteriorVtx(aa2, bb2)) {
            var vq2 = aa2 + bb2 * S2;
            if (WLV[vq2] < TH[vq2] + 0.08) WLV[vq2] = TH[vq2] + 0.08;
          }
        }
      }
    }
    nb++;
  }
  if (Z.MoatsWorld) Z.MoatsWorld.water(WLV, WLS, WLT, S2, elevAt);   // moats package: wet ditches share the map water look
  var vmap = new Int32Array(S2 * S2).fill(-1), pos = [], dep = [], sf = [], idx = [];
  function gv(a, b) {
    var q = a + b * S2, m = vmap[q];
    if (m < 0) { m = pos.length / 3; vmap[q] = m; pos.push(a * T * 0.5, WLV[q], b * T * 0.5); dep.push(Math.max(0, WLV[q] - TH[q])); sf.push(WLS[q]); }
    return m;
  }
  for (var b = 0; b < S2 - 1; b++) for (var a = 0; a < S2 - 1; a++) {
    q = a + b * S2;
    var l0 = WLV[q], l1 = WLV[q + 1], l2 = WLV[q + S2], l3 = WLV[q + S2 + 1];
    if (l0 > 1e8 || l1 > 1e8 || l2 > 1e8 || l3 > 1e8) continue;
    if (TH[q] < l0 || TH[q + 1] < l1 || TH[q + S2] < l2 || TH[q + S2 + 1] < l3) {
      var v0 = gv(a, b), v1 = gv(a + 1, b), v2 = gv(a, b + 1), v3 = gv(a + 1, b + 1);
      idx.push(v0, v2, v1, v1, v2, v3);
    }
  }
  if (!idx.length) return;
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('aDepth', new THREE.BufferAttribute(new Float32Array(dep), 1));
  g.setAttribute('aSea', new THREE.BufferAttribute(new Float32Array(sf), 1));
  g.setIndex(idx);
  g.computeBoundingSphere();
  ensureWaterMat();
  waterMesh = new THREE.Mesh(g, MAT.water);
  waterMesh.renderOrder = 2; waterMesh.frustumCulled = false;
  root.add(waterMesh);
}
function groundY(x, z) {
  if (!TH) return 0;
  var hs = T * 0.5, fx = x / hs, fz = z / hs, mx = S2 - 1.00001;
  fx = fx < 0 ? 0 : fx > mx ? mx : fx; fz = fz < 0 ? 0 : fz > mx ? mx : fz;
  var a = fx | 0, b = fz | 0, u = fx - a, w = fz - b, v = a + b * S2;
  // matches the mesh triangulation (diagonal from (a+1,b) to (a,b+1))
  if (u + w <= 1) return TH[v] + u * (TH[v + 1] - TH[v]) + w * (TH[v + S2] - TH[v]);
  var h11 = TH[v + S2 + 1];
  return h11 + (1 - u) * (TH[v + S2] - h11) + (1 - w) * (TH[v + 1] - h11);
}
// water surface level at a world position (or -99 when the tile has no water)
function waterLvlAt(x, z) {
  var i = (x / T) | 0, j = (z / T) | 0;
  if (x < 0 || z < 0 || i >= N || j >= N) return -99;
  var t = i + j * N, wl = WLT ? WLT[t] : -99;
  if (wl > -50) return wl;
  var s = Z.state;
  if (s && s.tileEnc && s.enclosures) {
    var eid = s.tileEnc[t];
    if (eid) {
      for (var k = 0; k < s.enclosures.length; k++) {
        var enc = s.enclosures[k];
        if (enc.id === eid) return (enc.kind === 'tank' && enc.surf !== undefined) ? enc.surf : -99;
      }
    }
  }
  return -99;
}
// highest ground over a tile footprint's corners (buildings stand on the plateau)
function footBase(i, j, w, h) {
  var m = -99;
  for (var b = 0; b <= h; b++) for (var a = 0; a <= w; a++) { var y = groundY((i + a) * T, (j + b) * T); if (y > m) m = y; }
  return m;
}
// piers may overhang water: only corners touching a dry tile set the deck height
function pierWet(type, i, j, w, h) {
  var s = Z.state, bd = Z.DATA.buildings.find(function (q) { return q.id === type; });
  if (!s || !bd || !(bd.boats === 'guest' || bd.boats === 'service')) return null;
  var W = Z.DATA.terrain.findIndex(function (q) { return q.id === 'water'; }), wet = [], n = 0, a, b;
  for (b = 0; b < h; b++) for (a = 0; a < w; a++) { var v = s.terrain[(i + a) + (j + b) * Z.N] === W; wet.push(v); if (v) n++; }
  return n && n < w * h ? wet : null;
}
function landCorner(wet, w, h, a, b) {
  for (var db = -1; db <= 0; db++) for (var da = -1; da <= 0; da++) {
    var qa = a + da, qb = b + db;
    if (qa >= 0 && qb >= 0 && qa < w && qb < h && !wet[qa + qb * w]) return true;
  }
  return false;
}
function footBaseWet(i, j, w, h, wet) {
  var m = -99;
  for (var b = 0; b <= h; b++) for (var a = 0; a <= w; a++) { if (!landCorner(wet, w, h, a, b)) continue; var y = groundY((i + a) * T, (j + b) * T); if (y > m) m = y; }
  return m;
}
function footLow(i, j, w, h) {
  var m = 99;
  for (var b = 0; b <= h; b++) for (var a = 0; a <= w; a++) { var y = groundY((i + a) * T, (j + b) * T); if (y < m) m = y; }
  return m;
}

/* ------------------------------------------------- outside the zoo boundary */
var RING_D = [0, 1.5, 4, 8, 14, 22, 32, 45, 60, 80, 105, 135, 170, 210, 255, 310, 380, 480, 640];
var outerMesh, oceanMesh, horizonObjs = [];
var SEA_FLOOR = -1.6;
// seabed height outside the playable grid: continues the grid edge, then shelves down to the open-ocean floor
function floorH(x, z) {
  var dx = Math.max(-x, 0, x - W), dz = Math.max(-z, 0, z - W), d = Math.sqrt(dx * dx + dz * dz);
  var ex = clamp(x, 0, W - 0.01), ez = clamp(z, 0, W - 0.01), he = groundY(ex, ez);
  return lerp(he, SEA_FLOOR, sstep(0, 12, d));
}
function calcOuterSig() {
  var s = Z.state, e = s && s.elev, ter = s && s.terrain, dt = s && s.ditch, mp = mapB(), sg = (mp.i0 * 7 + mp.j0 * 13 + mp.i1 * 17 + mp.j1 * 19) | 0;
  if (!e) return sg;
  for (var k = 0; k <= N; k++) {
    sg = (sg * 31 + e[k] + 17) | 0; sg = (sg * 31 + e[k + N * (N + 1)] + 17) | 0;
    sg = (sg * 31 + e[k * (N + 1)] + 17) | 0; sg = (sg * 31 + e[N + k * (N + 1)] + 17) | 0;
  }
  for (k = 0; k < N; k++) {
    if (ter) {
      sg = (sg * 31 + ter[k] + 3) | 0; sg = (sg * 31 + ter[k + (N - 1) * N] + 3) | 0;
      sg = (sg * 31 + ter[k * N] + 3) | 0; sg = (sg * 31 + ter[(N - 1) + k * N] + 3) | 0;
    }
    if (dt) {
      sg = (sg * 31 + dt[k] + 5) | 0; sg = (sg * 31 + dt[k + (N - 1) * N] + 5) | 0;
      sg = (sg * 31 + dt[k * N] + 5) | 0; sg = (sg * 31 + dt[(N - 1) + k * N] + 5) | 0;
    }
  }
  return sg;
}
var outerSig = null, forestGeo = null, forestObjs = [], wildObjs = [], wallMesh = null, gateGrp = null, causeGrp = null, ferryGrp = null;
function refreshOuter() {
  var sg = calcOuterSig();
  if (sg === outerSig) return;
  buildOuter();
}
// rings around the playable grid: seabed (opaque, vertex coloured) + the open-ocean surface (water shader, same material as the lakes)
function buildOuter() {
  if (outerMesh) { root.remove(outerMesh); outerMesh.geometry.dispose(); outerMesh = null; }
  if (oceanMesh) { root.remove(oceanMesh); oceanMesh.geometry.dispose(); oceanMesh = null; }
  outerSig = calcOuterSig();
  var M = Math.max(56, 2 * N), rings = RING_D.length, pos = [], col = [], uv = [], nor = [], idx = [], wpos = [], wdep = [], wsea = [];
  var mapId = Z.state && Z.state.map && Z.state.map.id;
  var mapDef = mapId && D.maps ? D.maps.filter(function (m) { return m.id === mapId; })[0] : null;
  var mapBaseId = (Z.state && Z.state.map && Z.state.map.base) || (mapDef && mapDef.gen && mapDef.gen.base) || 'grass';
  var baseTer = (D.terrain || []).filter(function (t) { return t.id === mapBaseId; })[0] || (D.terrain && D.terrain[0]);
  var sand = lin3('#d9c995'), deepc = lin3('#2f6a7a'), gc = lin3((baseTer && baseTer.colour) || '#6fae4a');
  for (var r = 0; r < rings; r++) {
    var d = RING_D[r];
    var x0 = -d, z0 = -d, x1 = W + d, z1 = W + d;
    for (var s = 0; s < 4 * M; s++) {
      var side = Math.floor(s / M), f = (s % M) / M, x, z;
      if (side === 0) { x = lerp(x0, x1, f); z = z0; }
      else if (side === 1) { x = x1; z = lerp(z0, z1, f); }
      else if (side === 2) { x = lerp(x1, x0, f); z = z1; }
      else { x = x0; z = lerp(z1, z0, f); }
      var h = floorH(x, z);
      var c = mix3(sand, deepc, sstep(-0.3, -1.3, h));
      if (h > -0.05) c = mix3(c, gc, sstep(0.0, 0.5, h) * 0.8);
      var nn = 1 + (fbm(x * 0.09, z * 0.09, 2) - 0.5) * 0.25;
      var yOff = r === 0 ? 0 : -0.02;
      pos.push(x, h + yOff, z); col.push(c[0] * nn, c[1] * nn, c[2] * nn);
      uv.push(x / 9, z / 9); nor.push(0, 1, 0);
      wpos.push(x, SEA_Y, z); wdep.push(Math.max(0, SEA_Y - h)); wsea.push(1);
    }
  }
  for (r = 0; r < rings - 1; r++) for (s = 0; s < 4 * M; s++) {
    var a = r * 4 * M + s, b = r * 4 * M + (s + 1) % (4 * M), c2 = (r + 1) * 4 * M + s, d2 = (r + 1) * 4 * M + (s + 1) % (4 * M);
    idx.push(a, b, c2, b, d2, c2);
  }
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(W / 2, 0, W / 2), 900);
  outerMesh = new THREE.Mesh(g, MAT.outer);
  outerMesh.frustumCulled = false;
  root.add(outerMesh);
  var wg = new THREE.BufferGeometry();
  wg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(wpos), 3));
  wg.setAttribute('aDepth', new THREE.BufferAttribute(new Float32Array(wdep), 1));
  wg.setAttribute('aSea', new THREE.BufferAttribute(new Float32Array(wsea), 1));
  wg.setIndex(idx);
  wg.boundingSphere = new THREE.Sphere(new THREE.Vector3(W / 2, 0, W / 2), 900);
  oceanMesh = new THREE.Mesh(wg, ensureWaterMat());
  oceanMesh.renderOrder = 2; oceanMesh.frustumCulled = false;
  root.add(oceanMesh);
  if (!horizonObjs.length) buildHorizon();
}
function buildForest(lists) {
  var pb = new MB(), rb = new MB(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3();
  var needGeo = !forestGeo;
  var trunk = lin3('#5b3f28'), leaf1 = lin3('#2f6a35'), leaf2 = lin3('#3f8a3c'), leaf3 = lin3('#25582f');
  function M4(x, y, z, sx, sy, sz) { return m.compose(ps.set(x, y, z), q.set(0, 0, 0, 1), sc.set(sx, sy, sz)).clone(); }
  var vary = function (a, b, c, n) { return 0.82 + 0.3 * Math.max(0, n.y) + 0.06 * (h2(Math.round(a.x * 9), Math.round(a.y * 9 + a.z * 7)) - 0.5); };
  if (needGeo) {
    pb.addGeo(new THREE.CylinderGeometry(0.22, 0.34, 1.6, 5), M4(0, 0.8, 0, 1, 1, 1), trunk);
    pb.addGeo(new THREE.ConeGeometry(1.9, 3.0, 7), M4(0, 2.2, 0, 1, 1, 1), leaf3, vary);
    pb.addGeo(new THREE.ConeGeometry(1.5, 2.7, 7), M4(0, 3.7, 0, 1, 1, 1), leaf1, vary);
    pb.addGeo(new THREE.ConeGeometry(1.0, 2.3, 7), M4(0, 5.1, 0, 1, 1, 1), leaf3, vary);
    rb.addGeo(new THREE.CylinderGeometry(0.25, 0.4, 2.2, 5), M4(0, 1.1, 0, 1, 1, 1), trunk);
    rb.addGeo(new THREE.IcosahedronGeometry(1.9, 1), M4(0, 3.5, 0, 1, 0.9, 1), leaf2, vary);
    rb.addGeo(new THREE.IcosahedronGeometry(1.3, 1), M4(1.0, 2.8, 0.5, 1, 0.9, 1), leaf1, vary);
    rb.addGeo(new THREE.IcosahedronGeometry(1.2, 1), M4(-0.9, 3.0, -0.6, 1, 0.9, 1), leaf2, vary);
    forestGeo = { p: pb.geometry(), r: rb.geometry() };
  }
  function inst(geo, list) {
    if (!list || !list.length) return;
    var im = new THREE.InstancedMesh(geo, MAT.solid, list.length);
    var mm = new THREE.Matrix4(), cc = new THREE.Color();
    for (var k = 0; k < list.length; k++) {
      var t = list[k];
      mm.compose(ps.set(t.x, t.y, t.z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.r), sc.set(t.s, t.s * (0.9 + t.k2 * 0.2), t.s));
      im.setMatrixAt(k, mm);
      cc.setRGB(t.k * 1.0, t.k * t.k2, t.k * 0.95); im.setColorAt(k, cc);
    }
    im.frustumCulled = false; im.instanceMatrix.needsUpdate = true;
    root.add(im); forestObjs.push(im);
  }
  if (lists) { inst(forestGeo.p, lists.pines); inst(forestGeo.r, lists.rounds); }
}
// the view from the island: open sea to the horizon, a few islets and sea stacks, a hazy mainland to the south (where the causeway goes)
function buildHorizon() {
  horizonObjs.forEach(function (m) { root.remove(m); m.geometry && m.geometry.dispose(); }); horizonObjs.length = 0;
  forestObjs.forEach(function (m) { root.remove(m); m.dispose && m.dispose(); }); forestObjs.length = 0;
  var hb = new MB(), rnd = rng32(2024), pines = [], rounds = [], i, k;
  var rock = lin3('#8d8a80'), rock2 = lin3('#6f6d66'), sandc = lin3('#d4c493'), grass = lin3('#4d8a3a'), dark = lin3('#2f6a35');
  var ico = new THREE.IcosahedronGeometry(1, 1), cone = new THREE.ConeGeometry(1, 1, 6), mt = new THREE.Matrix4(), ps = new THREE.Vector3(), qq = new THREE.Quaternion(), sc = new THREE.Vector3();
  function put(geo, x, y, z, sx, sy, sz, c, lit) { mt.compose(ps.set(x, y, z), qq, sc.set(sx, sy, sz)); hb.addGeo(geo, mt.clone(), c, lit || function (a, b, cc, n) { return 0.72 + 0.3 * Math.max(0, n.y * 0.7 + 0.3) + 0.08 * (h2(Math.round(a.x * 5), Math.round(a.z * 5)) - 0.5); }); }
  // islets: sand skirt, grassy dome, a few trees (positions chosen clear of the causeway and the playable grid)
  var spots = [[-70, 40, 11], [-150, 120, 16], [-60, 190, 8], [190, -60, 14], [260, 90, 20], [150, 270, 12], [-230, -40, 24], [60, -140, 15], [330, 220, 18], [-120, -190, 20], [400, -20, 26]];
  for (i = 0; i < spots.length; i++) {
    var sp = spots[i], x = sp[0], z = sp[1], r = sp[2], ht = r * (0.35 + rnd() * 0.25);
    put(ico, x, -0.3, z, r * 1.15, 1.1, r * 1.0, sandc);
    put(ico, x, ht * 0.15, z, r * 0.82, ht, r * 0.72, grass);
    if (rnd() < 0.6) put(ico, x + r * 0.3, ht * 0.5, z - r * 0.15, r * 0.4, ht * 0.9, r * 0.38, rock);
    var nt = 2 + Math.floor(r / 4);
    for (k = 0; k < nt; k++) {
      var a = rnd() * TAU, rr = rnd() * r * 0.55, tx = x + Math.cos(a) * rr, tz = z + Math.sin(a) * rr * 0.9;
      var rec = { x: tx, y: ht * 0.75 * (1 - rr / (r * 1.1)) + 0.1, z: tz, s: 0.8 + rnd() * 0.8, r: rnd() * TAU, k: 0.8 + rnd() * 0.25, k2: 0.9 + rnd() * 0.2 };
      (rnd() < 0.6 ? pines : rounds).push(rec);
    }
  }
  // sea stacks near the coast
  [[-26, 60, 4.5, 11], [W + 34, 18, 5, 14], [W + 22, 96, 3.6, 9], [-30, 150, 4, 12], [W + 60, 150, 5, 13]].forEach(function (s0) {
    put(cone, s0[0], s0[3] * 0.5 - 1.2, s0[1], s0[2], s0[3], s0[2] * 0.9, rock, function (a, b, cc, n) { return 0.7 + 0.35 * Math.max(0, n.y * 0.4 + 0.5) + 0.12 * (h2(Math.round(a.y * 3), Math.round(a.x * 3)) - 0.5); });
    put(cone, s0[0] + s0[2] * 0.7, s0[3] * 0.3 - 1.2, s0[1] + s0[2] * 0.3, s0[2] * 0.6, s0[3] * 0.6, s0[2] * 0.55, rock2);
  });
  // mainland: a wide shore with low hills far to the south, fading into the haze (the causeway runs down to it)
  var mx0 = -520, mx1 = W + 520, mz0 = W + 178, mz1 = W + 520, nx = 34, nz = 12, mp = [], mc = [], mi = [], mn = [];
  for (var jz = 0; jz <= nz; jz++) for (var jx = 0; jx <= nx; jx++) {
    var fx = jx / nx, fz = jz / nz, px = lerp(mx0, mx1, fx), pz = lerp(mz0, mz1, fz) + (fbm(px * 0.02, 3, 2) - 0.5) * 16 * (jz === 0 ? 1 : 0.4);
    var inland = fz, hh;
    var bay = 1 - sstep(0, 60, Math.abs(px - W / 2));
    if (jz === 0) hh = -0.8; else hh = (0.9 + sstep(0.05, 0.5, inland) * (8 + fbm(px * 0.012, pz * 0.012, 3) * 60) + fbm(px * 0.04, pz * 0.04, 2) * 4) * (1 - 0.8 * bay * (1 - sstep(0.1, 0.5, inland)));
    if (jz === 1) hh = 1.0 - 0.0 * bay;
    mp.push(px, hh, pz);
    var cc = mix3(sandc, mix3(grass, dark, sstep(6, 40, hh)), sstep(0.5, 3.2, hh));
    if (hh > 36) cc = mix3(cc, rock, sstep(36, 55, hh) * 0.7);
    var nv = 1 + (fbm(px * 0.05, pz * 0.05, 2) - 0.5) * 0.3;
    mc.push(cc[0] * nv, cc[1] * nv, cc[2] * nv); mn.push(0, 1, 0);
  }
  for (jz = 0; jz < nz; jz++) for (jx = 0; jx < nx; jx++) { var q0 = jx + jz * (nx + 1); mi.push(q0, q0 + nx + 1, q0 + 1, q0 + 1, q0 + nx + 1, q0 + nx + 2); }
  var mg = new THREE.BufferGeometry();
  mg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(mp), 3)); mg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(mc), 3));
  mg.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(mn), 3)); mg.setIndex(mi); mg.computeVertexNormals();
  var mm2 = new THREE.Mesh(mg, new THREE.MeshLambertMaterial({ vertexColors: true })); mm2.frustumCulled = false; root.add(mm2); horizonObjs.push(mm2);
  var hm = new THREE.Mesh(hb.geometry(), MAT.solid); hm.frustumCulled = false; root.add(hm); horizonObjs.push(hm);
  buildForest({ pines: pines, rounds: rounds });
}

/* ----------------------------------------- wild land outside the map bounds */
function rebuildWild() {
  wildObjs.forEach(function (m) { root.remove(m); m.dispose && m.dispose(); }); wildObjs.length = 0;
  var mp = mapB();
  if (!forestGeo || (mp.i0 <= 0 && mp.j0 <= 0 && mp.i1 >= N - 1 && mp.j1 >= N - 1)) return;
  var ter = Z.state && Z.state.terrain, rnd = rng32(4242), pines = [], rounds = [], i, j, tot = 0;
  for (j = 0; j < N; j++) for (i = 0; i < N; i++) {
    if (i >= mp.i0 && i <= mp.i1 && j >= mp.j0 && j <= mp.j1) continue;
    if (ter && ter[i + j * N] === waterIdx) continue;
    var fo = fbm(i * 0.11 + 5, j * 0.11 + 9, 3), p = clamp((fo - 0.3) * 2.0, 0.05, 0.8);
    if (rnd() > p || tot > 1700) continue;
    var x = (i + 0.15 + rnd() * 0.7) * T, z = (j + 0.15 + rnd() * 0.7) * T;
    var rec = { x: x, y: groundY(x, z) - 0.05, z: z, s: 0.75 + rnd() * 0.55, r: rnd() * TAU, k: 0.8 + rnd() * 0.25, k2: 0.9 + rnd() * 0.2 };
    (rnd() < 0.5 ? pines : rounds).push(rec); tot++;
  }
  var ps = new THREE.Vector3(), sc = new THREE.Vector3(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), mm = new THREE.Matrix4(), cc = new THREE.Color();
  function inst(geo, list) {
    if (!list.length) return;
    var im = new THREE.InstancedMesh(geo, MAT.solid, list.length);
    for (var k = 0; k < list.length; k++) {
      var t = list[k];
      mm.compose(ps.set(t.x, t.y, t.z), q.setFromAxisAngle(up, t.r), sc.set(t.s, t.s * (0.9 + t.k2 * 0.2), t.s));
      im.setMatrixAt(k, mm); cc.setRGB(t.k * 0.9, t.k * t.k2 * 0.95, t.k * 0.85); im.setColorAt(k, cc);
    }
    im.frustumCulled = false; im.instanceMatrix.needsUpdate = true; root.add(im); wildObjs.push(im);
  }
  inst(forestGeo.p, pines); inst(forestGeo.r, rounds);
}

/* ------------------------------------------------ perimeter wall (map bounds) */
function wallNear(i0, j0, i1, j1) {
  var m = mapB();
  return !(i1 < m.i0 - 2 || i0 > m.i1 + 2 || j1 < m.j0 - 2 || j0 > m.j1 + 2) &&
    (i0 <= m.i0 + 1 || j0 <= m.j0 + 1 || i1 >= m.i1 - 1 || j1 >= m.j1 - 1);
}
// island maps: no wall. Marker buoys (sea) and posts (land) show where the owned bounds end.
function rebuildBuoys() {
  var mp = mapB(), mb = new MB(), red = lin3('#d9503a'), white = lin3('#f0ece4'), wood = lin3('#7a4e2c'), ter = Z.state && Z.state.terrain, X0 = mp.i0 * T, X1 = (mp.i1 + 1) * T, Z0 = mp.j0 * T, Z1 = (mp.j1 + 1) * T;
  var ico = new THREE.IcosahedronGeometry(0.34, 0), cone = new THREE.ConeGeometry(0.2, 0.5, 6), mt = new THREE.Matrix4(), ps = new THREE.Vector3(), qq = new THREE.Quaternion(), sc = new THREE.Vector3(1, 1, 1);
  function mark(x, z) {
    var i = clamp(Math.floor(x / T), 0, N - 1), j = clamp(Math.floor(z / T), 0, N - 1), land = ter && ter[i + j * N] !== waterIdx;
    if (land) { var g = groundY(x, z); mb.box(x - 0.1, g - 0.2, z - 0.1, x + 0.1, g + 0.9, z + 0.1, wood); mb.box(x - 0.12, g + 0.7, z - 0.12, x + 0.12, g + 0.9, z + 0.12, red, true); return; }
    var y = Math.max(SEA_Y, groundY(x, z)) + 0.05;
    mb.addGeo(ico, mt.compose(ps.set(x, y + 0.08, z), qq, sc).clone(), red, function (a, b, c, n) { return 0.8 + 0.3 * n.y; });
    mb.addGeo(cone, mt.compose(ps.set(x, y + 0.5, z), qq, sc).clone(), white, function (a, b, c, n) { return 0.85 + 0.25 * n.y; });
  }
  var k, n;
  n = Math.max(1, Math.round((X1 - X0) / 14)); for (k = 0; k <= n; k++) mark(lerp(X0, X1, k / n), Z0);
  n = Math.max(1, Math.round((Z1 - Z0) / 14)); for (k = 0; k <= n; k++) { mark(X0, lerp(Z0, Z1, k / n)); mark(X1, lerp(Z0, Z1, k / n)); }
  n = Math.max(1, Math.round((X1 - X0) / 14)); for (k = 0; k <= n; k++) { var bx = lerp(X0, X1, k / n); if (Math.abs(bx - W / 2) > 24) mark(bx, Z1 - 0.2); }
  wallMesh = new THREE.Mesh(mb.geometry(), MAT.solid); wallMesh.frustumCulled = false; root.add(wallMesh);
}
function setGateY() {
  var gy = Math.max(0, groundY(W / 2, W - 0.5));
  if (gateGrp) gateGrp.position.y = gy;
  if (causeGrp) causeGrp.position.y = gy - CAUSE_Y;
}
function rebuildWall() {
  if (wallMesh) { root.remove(wallMesh); wallMesh.geometry.dispose(); wallMesh = null; }
  if (mapB().island) { rebuildBuoys(); setGateY(); return; }
  var wb = new MB(), stone = lin3('#b3a38b'), stoneD = lin3('#8e8068'), cap = lin3('#cdbfa5'), mp = mapB();
  var X0 = mp.i0 * T, X1 = (mp.i1 + 1) * T, Z0 = mp.j0 * T, Z1 = (mp.j1 + 1) * T, cx = W / 2, PW = 1.0;
  var gateI0 = Math.floor(N / 2) - 1, gx0 = gateI0 * T, gx1 = (gateI0 + 2) * T;
  function wallSeg(x0, z0, x1, z1, side) {
    var len = Math.max(x1 - x0, z1 - z0), segs = Math.max(1, Math.round(len / 2));
    for (var k = 0; k < segs; k++) {
      var f0 = k / segs, f1 = (k + 1) / segs, k2 = 0.93 + 0.14 * h2(Math.round(x0 * 3 + k), Math.round(z0 * 5 + k * 3));
      var ax0, ax1, az0, az1;
      if (side === 'n' || side === 's') { ax0 = lerp(x0, x1, f0); ax1 = lerp(x0, x1, f1); az0 = z0; az1 = z1; }
      else { az0 = lerp(z0, z1, f0); az1 = lerp(z0, z1, f1); ax0 = x0; ax1 = x1; }
      var g0 = groundY(ax0, az0), g1 = groundY(ax1, az1), gm = groundY((ax0 + ax1) / 2, (az0 + az1) / 2);
      var yt = Math.max(g0, g1, gm), yb = Math.min(g0, g1, gm) - 0.35;
      wb.box(ax0, yb, az0, ax1, yt + 1.45, az1, mul3(stone, k2));
      var gx = side === 'n' || side === 's' ? 0.07 : 0, gz = side === 'e' || side === 'w' ? 0.07 : 0;
      wb.box(ax0 - gx, yt + 1.45, az0 - gz, ax1 + gx, yt + 1.6, az1 + gz, mul3(cap, k2), true);
      wb.box(ax0 - gx * 0.5, yb, az0 - gz * 0.5, ax1 + gx * 0.5, yt + 0.35, az1 + gz * 0.5, mul3(stoneD, k2), true);
    }
  }
  function pillar(x, z, h) {
    var g = groundY(x, z), y0 = g - 0.4;
    wb.box(x - 0.4, y0, z - 0.4, x + 0.4, g + h, z + 0.4, mul3(stone, 0.96));
    wb.box(x - 0.5, g + h, z - 0.5, x + 0.5, g + h + 0.14, z + 0.5, cap, true);
    wb.box(x - 0.3, g + h + 0.14, z - 0.3, x + 0.3, g + h + 0.34, z + 0.3, mul3(cap, 0.95), true);
  }
  var e = 0.5;
  wallSeg(X0 - e, Z0 - e, X1 + e, Z0, 'n');
  wallSeg(X0 - e, Z1, gx0 - PW - 0.6, Z1 + e, 's');
  wallSeg(gx1 + PW + 0.6, Z1, X1 + e, Z1 + e, 's');
  wallSeg(X0 - e, Z0, X0, Z1, 'w');
  wallSeg(X1, Z0, X1 + e, Z1, 'e');
  var nx = Math.max(1, Math.round((X1 - X0) / 8)), nz = Math.max(1, Math.round((Z1 - Z0) / 8)), p;
  for (p = 0; p <= nx; p++) {
    var px = lerp(X0, X1, p / nx);
    pillar(px, Z0 - 0.25, 1.95);
    if (Math.abs(px - cx) > 4.4) pillar(px, Z1 + 0.25, 1.95);
  }
  for (p = 0; p <= nz; p++) { var pz = lerp(Z0, Z1, p / nz); pillar(X0 - 0.25, pz, 1.95); pillar(X1 + 0.25, pz, 1.95); }
  wallMesh = new THREE.Mesh(wb.geometry(), MAT.solid); wallMesh.frustumCulled = false; root.add(wallMesh);
  setGateY();
}

/* ------------------------------------- perimeter wall, gate, road, clouds */
var clouds = [], CAUSE_Y = 1.0;
function buildSurroundings() {
  var wb = new MB(), stone = lin3('#b3a38b'), stoneD = lin3('#8e8068'), cap = lin3('#cdbfa5');
  var PW = 1.0;
  gateGrp = new THREE.Group(); root.add(gateGrp);
  // gate pillars
  var cx = W / 2, gz = W + 0.25, wood = lin3('#7a4e2c');
  [cx - 2.9, cx + 2.9].forEach(function (x) {
    wb.box(x - 0.7, -1.2, gz - 0.7, x + 0.7, 0.5, gz + 0.7, mul3(stoneD, 1.0));
    wb.box(x - 0.55, 0.5, gz - 0.55, x + 0.55, 5.3, gz + 0.55, mul3(stone, 1.0));
    wb.box(x - 0.68, 5.3, gz - 0.68, x + 0.68, 5.5, gz + 0.68, cap, true);
    wb.box(x - 0.5, 5.5, gz - 0.5, x + 0.5, 5.65, gz + 0.5, mul3(cap, 0.95), true);
    var gm = new THREE.Matrix4().compose(new THREE.Vector3(x, 6.05, gz), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1));
    wb.addGeo(new THREE.IcosahedronGeometry(0.4, 1), gm, lin3('#d9a441'), function (a, b, c, n) { return 0.8 + 0.3 * n.y; });
  });
  // arch: wooden arc segments
  var arcN = 14, R = 2.9, cyA = 4.2;
  for (var k = 0; k < arcN; k++) {
    var a0 = PI * k / arcN, a1 = PI * (k + 1) / arcN, am = (a0 + a1) / 2;
    var mx = cx + Math.cos(am) * R, my = cyA + Math.sin(am) * R;
    var segL = R * (a1 - a0) * 1.12;
    var mat = new THREE.Matrix4().compose(new THREE.Vector3(mx, my, gz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), am + PI / 2), new THREE.Vector3(segL, 0.62, 0.9));
    wb.addGeo(new THREE.BoxGeometry(1, 1, 1), mat, wood, function (a, b, c, n) { return 0.78 + 0.22 * Math.abs(n.y) + 0.18 * Math.abs(n.z); });
  }
  // iron-ish gate leaves folded open + little lamps
  [cx - 2.35, cx + 2.35].forEach(function (x) { wb.box(x - 0.12, 0, gz - 0.12, x + 0.12, 3.6, gz + 0.12, lin3('#3d3a38')); });
  var wg = wb.geometry(), wm = new THREE.Mesh(wg, MAT.solid); wm.frustumCulled = false; gateGrp.add(wm);
  // sign board
  TEX.sign = makeSignTex();
  var sm = new THREE.MeshLambertMaterial({ map: TEX.sign, side: THREE.FrontSide });
  sm.emissive = new THREE.Color(1, 1, 1); sm.emissiveMap = TEX.sign; sm.emissiveIntensity = 0.0; G.signMat = sm;
  var sg = new THREE.PlaneGeometry(5.6, 2.1);
  var s1 = new THREE.Mesh(sg, sm); s1.position.set(cx, 8.35, gz + 0.12); gateGrp.add(s1);
  var s2 = new THREE.Mesh(sg, sm); s2.position.set(cx, 8.35, gz - 0.12); s2.rotation.y = PI; gateGrp.add(s2);
  var frame = new MB(), fc = lin3('#6b4423'), sy0 = 7.2, sy1 = 9.5;
  frame.box(cx - 2.95, sy0 - 0.05, gz - 0.16, cx + 2.95, sy0 + 0.05, gz + 0.16, fc); frame.box(cx - 2.95, sy1 - 0.05, gz - 0.16, cx + 2.95, sy1 + 0.05, gz + 0.16, fc);
  frame.box(cx - 2.95, sy0 - 0.05, gz - 0.16, cx - 2.85, sy1 + 0.05, gz + 0.16, fc); frame.box(cx + 2.85, sy0 - 0.05, gz - 0.16, cx + 2.95, sy1 + 0.05, gz + 0.16, fc);
  frame.box(cx - 2.6, 6.6, gz - 0.1, cx - 2.4, sy0, gz + 0.1, fc); frame.box(cx + 2.4, 6.6, gz - 0.1, cx + 2.6, sy0, gz + 0.1, fc);
  frame.box(cx - 0.1, 7.0, gz - 0.1, cx + 0.1, sy0, gz + 0.1, fc);
  var fm = new THREE.Mesh(frame.geometry(), MAT.solid); gateGrp.add(fm);

  // quay + causeway across the sea to the mainland (deck at CAUSE_Y in causeGrp-local space; the group is lifted to the gate ground level)
  causeGrp = new THREE.Group(); root.add(causeGrp);
  var rb = new MB(), sb = new MB(), PY = CAUSE_Y + 0.03, DY = CAUSE_Y;
  function cell(k) { return [k * 0.25 + 0.004, k * 0.25 + 0.246]; }
  function tileQ(x0, z0, k, c) { var u = cell(k); rb.quad([x0, PY, z0 + T], [x0 + T, PY, z0 + T], [x0 + T, PY, z0], [x0, PY, z0], 0, 1, 0, c, u[0], 0.01, u[1], 0.99); }
  var asph = lin3('#5a5d63'), plaza = lin3('#d6cdbb'), plaza2 = lin3('#c4b9a4'), CZ1 = W + 196, QZ1 = W + 18;
  // quay: stone platform out beyond the gate, paved like the plaza
  sb.box(cx - 12, -2.6, W, cx + 12, DY - 0.02, QZ1 + 0.5, mul3(stoneD, 1.0));
  sb.box(cx - 12.2, DY - 0.3, W, cx + 12.2, DY + 0.22, W + 0.3, mul3(cap, 1.0), true);
  sb.box(cx - 12.2, DY - 0.3, W, cx - 11.8, DY + 0.5, QZ1 + 0.7, mul3(stone, 1.0)); sb.box(cx + 11.8, DY - 0.3, W, cx + 12.2, DY + 0.5, QZ1 + 0.7, mul3(stone, 1.0));
  sb.box(cx - 12.2, DY - 0.3, QZ1 + 0.4, cx - 4.4, DY + 0.5, QZ1 + 0.8, mul3(stone, 1.0)); sb.box(cx + 4.4, DY - 0.3, QZ1 + 0.4, cx + 12.2, DY + 0.5, QZ1 + 0.8, mul3(stone, 1.0));
  for (var pz = W + 0.0; pz < QZ1; pz += T) for (var px = cx - 12; px < cx + 12; px += T) {
    var inRoad = Math.abs(px + 1 - cx) < 4 && pz > W + 12;
    if (!inRoad) tileQ(px, pz, 1, mul3(((px / T + pz / T) & 1) ? plaza : plaza2, 0.94 + 0.1 * h2(px, pz)));
  }
  // causeway: asphalt deck on stone piers with low parapets and a centre line
  for (var rz = QZ1 - 8; rz < CZ1; rz += T) for (var rx = cx - 4; rx < cx + 4; rx += T) tileQ(rx, rz, 3, mul3(asph, 0.9 + 0.2 * h2(rx, rz)));
  sb.box(cx - 4.4, DY - 0.9, QZ1 - 8, cx + 4.4, DY - 0.02, CZ1, mul3(stoneD, 0.95));
  sb.box(cx - 4.5, DY - 0.1, QZ1 + 0.4, cx - 4.1, DY + 0.55, CZ1, mul3(stone, 1.0)); sb.box(cx + 4.1, DY - 0.1, QZ1 + 0.4, cx + 4.5, DY + 0.55, CZ1, mul3(stone, 1.0));
  sb.box(cx - 4.55, DY + 0.55, QZ1 + 0.4, cx - 4.05, DY + 0.7, CZ1, mul3(cap, 1.0), true); sb.box(cx + 4.05, DY + 0.55, QZ1 + 0.4, cx + 4.55, DY + 0.7, CZ1, mul3(cap, 1.0), true);
  for (var pr = QZ1 + 6; pr < CZ1 - 4; pr += 12) {
    sb.box(cx - 3.9, -2.8, pr - 0.9, cx - 2.3, DY - 0.9, pr + 0.9, mul3(stoneD, 0.9)); sb.box(cx + 2.3, -2.8, pr - 0.9, cx + 3.9, DY - 0.9, pr + 0.9, mul3(stoneD, 0.9));
    sb.box(cx - 4.2, DY - 1.3, pr - 1.1, cx + 4.2, DY - 0.9, pr + 1.1, mul3(stone, 0.92), true);
    sb.box(cx - 4.7, DY + 0.7, pr - 0.3, cx - 3.9, DY + 1.0, pr + 0.3, mul3(cap, 1.0), true); sb.box(cx + 3.9, DY + 0.7, pr - 0.3, cx + 4.7, DY + 1.0, pr + 0.3, mul3(cap, 1.0), true);
  }
  for (var dz = QZ1 + 2; dz < CZ1 - 4; dz += 7) rb.quad([cx - 0.12, PY + 0.004, dz + 3], [cx + 0.12, PY + 0.004, dz + 3], [cx + 0.12, PY + 0.004, dz], [cx - 0.12, PY + 0.004, dz], 0, 1, 0, lin3('#e8e4d0'), 0.5, 0.5, 0.52, 0.52);
  // ferry pier beside the quay: timber jetty with bollards, and a little ferry moored alongside
  var pw = lin3('#8a6238'), pw2 = lin3('#6f4c2a'), jx0 = cx + 12.2, jx1 = cx + 46, jz0 = W + 5.5, jz1 = W + 9.5;
  sb.box(jx0, DY - 0.35, jz0, jx1, DY - 0.1, jz1, pw2);
  for (var jp = jx0; jp < jx1; jp += 1.2) sb.box(jp, DY - 0.1, jz0, jp + 1.08, DY, jz1, mul3(pw, 0.9 + 0.2 * h2(jp, 7)), true);
  for (var jq = jx0 + 2; jq <= jx1; jq += 5) { [jz0 + 0.1, jz1 - 0.5].forEach(function (zz) { sb.box(jq - 0.2, -2.4, zz, jq + 0.2, DY + 0.7, zz + 0.4, pw2); }); sb.box(jq - 0.28, DY + 0.7, jz0 - 0.05, jq + 0.28, DY + 0.78, jz0 + 0.55, pw, true); }
  // sculpted island ferry moored alongside the timber jetty (uses Z.Models.kit.B when available)
  ferryGrp = new THREE.Group(); ferryGrp.position.set(jx0 + 20, 0, jz1 + 2.3); ferryGrp.rotation.y = 0;
  var kit = M().kit;
  if (kit && kit.B) {
    var fb = kit.B();
    var cHull = 0x2f5d86, cCream = 0xe8e4d6, cWhite = 0xf2efe4, cRed = 0xc4553a, cDeck = 0xb88b58, cGlass = 0x70accb, cDark = 0x2c323b;
    var hullPoly = [[8.05, 0], [6.8, 0.56], [5.1, 1.15], [3.2, 1.42], [-4.6, 1.42], [-6.35, 1.12], [-6.75, 0.72], [-6.75, -0.72], [-6.35, -1.12], [-4.6, -1.42], [3.2, -1.42], [5.1, -1.15], [6.8, -0.56]];
    var cabPoly = [[3.55, 0], [3.3, 0.65], [2.65, 1.04], [-4.35, 1.04], [-4.65, 0.72], [-4.65, -0.72], [-4.35, -1.04], [2.65, -1.04], [3.3, -0.65]];
    // tapered pointed bow & raked stern hull, waterline stripe, flared sheer & teak deck
    fb.extrude(hullPoly, 1.04, 0, 0.02, 0, null, cHull, { axis: 'y', taper: 0.72, bev: 0.06 });
    fb.extrude(hullPoly, 0.10, 0, 0.49, 0, null, cRed, { axis: 'y', sx: 1.01, sz: 1.02, taper: 0.98, bev: 0.015 });
    fb.extrude(hullPoly, 0.22, 0, 0.63, 0, null, cCream, { axis: 'y', sx: 1.02, sz: 1.03, taper: 0.96, bev: 0.03 });
    fb.extrude(hullPoly, 0.06, 0, 0.75, 0, null, cDeck, { axis: 'y', sx: 0.94, sz: 0.88, bev: 0.01 });
    // curved white passenger cabin, segmented windows & sun-deck roof overhang
    fb.extrude(cabPoly, 1.38, 0, 1.46, 0, null, cWhite, { axis: 'y', bev: 0.05 });
    fb.extrude(cabPoly, 0.50, 0, 1.46, 0, null, cGlass, { axis: 'y', sx: 1.015, sz: 1.025, bev: 0.01 });
    for (var mx = -3.6; mx <= 2.2; mx += 1.45) fb.bevelBox(0.11, 0.54, 2.12, 0.015, mx, 1.46, 0, cWhite);
    fb.extrude(cabPoly, 0.14, 0, 2.21, 0, null, cRed, { axis: 'y', sx: 1.06, sz: 1.08, bev: 0.03 });
    // forward-raked wheelhouse bridge, wrap windows, visor roof & bridge wings
    fb.extrude([[0.0, 2.28], [2.75, 2.28], [3.08, 3.14], [0.22, 3.14]], 1.62, 0, 0, 0, null, cWhite, { axis: 'z', bev: 0.04 });
    fb.extrude([[0.32, 2.52], [2.85, 2.52], [3.04, 3.00], [0.40, 3.00]], 1.66, 0, 0, 0, null, cGlass, { axis: 'z', bev: 0.01 });
    fb.extrude([[-0.12, 3.13], [3.34, 3.13], [3.22, 3.27], [-0.04, 3.27]], 1.84, 0, 0, 0, null, cRed, { axis: 'z', bev: 0.025 });
    fb.bevelBox(0.58, 0.14, 2.20, 0.03, 1.85, 2.34, 0, cWhite);
    // twin angled smokestacks with red collars & dark exhaust rims
    for (var fs = -1; fs <= 1; fs += 2) {
      var fz = fs * 0.45;
      fb.cyl(0.18, 0.22, 1.02, -1.66, 2.74, fz, cWhite, { seg: 8, rot: [0, 0, 0.24] });
      fb.cyl(0.185, 0.195, 0.22, -1.80, 3.32, fz, cRed, { seg: 8, rot: [0, 0, 0.24] });
      fb.cyl(0.15, 0.17, 0.12, -1.84, 3.48, fz, cDark, { seg: 8, rot: [0, 0, 0.24] });
    }
    // sloped radar mast, yardarm & scanner bar
    fb.tube([[1.36, 3.24, 0], [1.06, 3.92, 0], [0.86, 4.42, 0]], [0.06, 0.044, 0.024], cCream, { seg: 6, steps: 2 });
    fb.cyl(0.02, 0.02, 1.12, 1.02, 3.96, 0, cCream, { seg: 6, rot: [PI * 0.5, 0, 0] });
    fb.bevelBox(0.14, 0.08, 0.84, 0.02, 1.10, 4.04, 0, cWhite);
    // bow, stern & sun-deck railings
    var bowRail = [[3.4, 1.08, -1.35], [5.15, 1.08, -1.08], [6.68, 1.10, -0.52], [7.62, 1.12, 0], [6.68, 1.10, 0.52], [5.15, 1.08, 1.08], [3.4, 1.08, 1.35]];
    var sternRail = [[-4.55, 1.08, -1.35], [-6.15, 1.08, -1.04], [-6.58, 1.08, -0.55], [-6.58, 1.08, 0.55], [-6.15, 1.08, 1.04], [-4.55, 1.08, 1.35]];
    fb.tube(bowRail, 0.026, cWhite, { seg: 5, steps: 1, smooth: false });
    fb.tube(sternRail, 0.026, cWhite, { seg: 5, steps: 1, smooth: false });
    for (var ri = 0; ri < bowRail.length; ri++) fb.cyl(0.022, 0.022, 0.36, bowRail[ri][0], 0.90, bowRail[ri][2], cWhite, { seg: 5 });
    for (var rj = 0; rj < sternRail.length; rj++) fb.cyl(0.022, 0.022, 0.36, sternRail[rj][0], 0.90, sternRail[rj][2], cWhite, { seg: 5 });
    for (var rs = -1; rs <= 1; rs += 2) {
      var rz = rs * 1.06;
      fb.tube([[-4.35, 2.54, rz], [-0.08, 2.54, rz]], 0.024, cWhite, { seg: 5, steps: 1, smooth: false });
      for (var rx = -4.3; rx <= -0.1; rx += 1.05) fb.cyl(0.02, 0.02, 0.28, rx, 2.40, rz, cWhite, { seg: 5 });
    }
    // bow & stern mooring bollards + bow jackstaff
    for (var bs = -1; bs <= 1; bs += 2) {
      fb.cyl(0.065, 0.08, 0.26, 5.45, 0.90, bs * 0.55, cDark, { seg: 6 });
      fb.cyl(0.065, 0.08, 0.26, -5.75, 0.90, bs * 0.80, cDark, { seg: 6 });
    }
    fb.cyl(0.026, 0.036, 0.92, 7.25, 1.22, 0, cCream, { seg: 6 });
    // lifebuoy rings mounted along port & starboard cabin walls
    var lbPts = [];
    for (var li = 0; li <= 8; li++) {
      var la = (li % 8) / 8 * TAU;
      lbPts.push([Math.cos(la) * 0.17, Math.sin(la) * 0.17, 0]);
    }
    for (var lside = -1; lside <= 1; lside += 2) {
      for (var lx = -2.85; lx <= -0.75; lx += 2.0) {
        var ring = [];
        for (var lp = 0; lp < lbPts.length; lp++) ring.push([lx + lbPts[lp][0], 1.52 + lbPts[lp][1], lside * 1.08]);
        fb.tube(ring, 0.048, function (px) { return Math.abs(px - lx) < 0.07 ? cWhite : 0xe65232; }, { seg: 5, steps: 1, smooth: false, cap0: false, cap1: false });
      }
    }
    // bridge wing navigation light housings
    fb.bevelBox(0.16, 0.14, 0.14, 0.02, 1.92, 2.94, -0.96, cDark);
    fb.bevelBox(0.16, 0.14, 0.14, 0.02, 1.92, 2.94, 0.96, cDark);
    ferryGrp.add(new THREE.Mesh(fb.build(), MAT.solid));
    // navigation lights (port red, starboard green, masthead & stern white)
    var nb = new MB(), lgGeo = new THREE.SphereGeometry(0.065, 6, 4);
    addPartGeo(nb, lgGeo, 1, 1, 1, 1.94, 2.96, -1.03, 0, [1.0, 0.22, 0.18]);
    addPartGeo(nb, lgGeo, 1, 1, 1, 1.94, 2.96, 1.03, 0, [0.20, 0.95, 0.38]);
    addPartGeo(nb, lgGeo, 1, 1, 1, 0.85, 4.47, 0, 0, [1.0, 0.96, 0.78]);
    addPartGeo(nb, lgGeo, 1, 1, 1, -4.62, 2.34, 0, 0, [1.0, 0.96, 0.78]);
    ferryGrp.add(new THREE.Mesh(nb.geometry(), new THREE.MeshBasicMaterial({ vertexColors: true })));
  } else {
    var fbFallback = new MB(), hull = lin3('#e8e4d6'), hull2 = lin3('#2f5d86'), red = lin3('#c4553a'), glass = lin3('#8fc3dd');
    fbFallback.box(-6.5, -0.45, -1.4, 6.5, 0.55, 1.4, hull2); fbFallback.box(-6.5, 0.55, -1.4, 6.5, 0.7, 1.4, mul3(hull, 0.95), true);
    fbFallback.box(7.2, -0.3, -0.7, 8.0, 0.55, 0.7, hull2, true);
    fbFallback.box(-4.5, 0.7, -1.05, 3.5, 2.1, 1.05, hull); fbFallback.box(-4.4, 1.1, -1.1, 3.4, 1.7, 1.1, glass, true); fbFallback.box(-4.7, 2.1, -1.2, 3.7, 2.25, 1.2, red, true);
    fbFallback.box(-1.2, 2.25, -0.35, 0.0, 3.5, 0.35, hull); fbFallback.box(-1.25, 3.2, -0.4, 0.05, 3.5, 0.4, red, true);
    fbFallback.box(4.0, 0.7, -0.3, 4.2, 1.7, 0.3, mul3(hull, 0.9), true);
    ferryGrp.add(new THREE.Mesh(fbFallback.geometry(), MAT.solid));
  }
  causeGrp.add(ferryGrp);
  causeGrp.add(new THREE.Mesh(sb.geometry(), MAT.solid));
  // plaza planters: four little hedge boxes with flowers, on the quay
  var pl = lin3('#2f6b2a'), fl = lin3('#e0527a'), fl2 = lin3('#f4c84a');
  [[cx - 9.5, W + 3.4], [cx + 9.5, W + 3.4], [cx - 9.5, W + 13], [cx + 9.5, W + 13]].forEach(function (p, k) {
    rb.box(p[0] - 1.2, PY, p[1] - 1.2, p[0] + 1.2, PY + 0.5, p[1] + 1.2, lin3('#9a8a70'));
    rb.box(p[0] - 1.05, PY + 0.5, p[1] - 1.05, p[0] + 1.05, PY + 0.62, p[1] + 1.05, pl, true);
    for (var f = 0; f < 9; f++) rb.box(p[0] - 0.9 + (f % 3) * 0.9, PY + 0.62, p[1] - 0.9 + Math.floor(f / 3) * 0.9, p[0] - 0.6 + (f % 3) * 0.9, PY + 0.8, p[1] - 0.6 + Math.floor(f / 3) * 0.9, ((f + k) & 1) ? fl : fl2, true);
  });
  var rm = new THREE.Mesh(rb.geometry(), MAT.path); rm.frustumCulled = false; causeGrp.add(rm);

  // clouds
  var cb = new MB(), mat = new THREE.Matrix4(), rr = rng32(99);
  var cg = new THREE.IcosahedronGeometry(1, 1);
  for (var c = 0; c < 9; c++) {
    var b = new MB(), blobs = 4 + Math.floor(rr() * 3);
    for (var k2 = 0; k2 < blobs; k2++) {
      var s = 5 + rr() * 5;
      mat.compose(new THREE.Vector3((k2 - blobs / 2) * 6 + rr() * 3, rr() * 2.5, rr() * 5 - 2.5), new THREE.Quaternion(), new THREE.Vector3(s * 1.3, s * 0.55, s));
      b.addGeo(cg, mat.clone(), [1, 1, 1], function (a, bb, cc, n) { return 0.78 + 0.22 * Math.max(0, n.y * 0.8 + 0.3); });
    }
    var cm = new THREE.Mesh(b.geometry(), new THREE.MeshLambertMaterial({ vertexColors: true, emissive: new THREE.Color(0.18, 0.18, 0.2), fog: true }));
    cm.position.set(-200 + rr() * 460, 70 + rr() * 30, -200 + rr() * 420);
    cm.userData.sp = 1.2 + rr() * 1.6; cm.frustumCulled = false;
    cm.scale.setScalar(0.8 + rr() * 0.7);
    root.add(cm); clouds.push(cm);
  }
}

/* ------------------------------------------------------- paths and fences */
var PY = 0.045;
var pathGroup, fenceGroup, pathMeshes = [], fenceMeshes = [], pathDirty, fenceDirty, PCOL = [];
function buildPathsFences() {
  pathGroup = new THREE.Group(); fenceGroup = new THREE.Group(); root.add(pathGroup); root.add(fenceGroup);
  pathDirty = new Uint8Array(NCH * NCH); fenceDirty = new Uint8Array(NCH * NCH);
  for (var k = 0; k < NCH * NCH; k++) { pathMeshes.push(null); fenceMeshes.push(null); }
  PCOL = (D.paths || []).map(function (p) { return lin3(p.colour); });
}
function markRect(arr, i0, j0, i1, j1, pad) {
  var c0 = Math.floor(clamp(i0 - pad, 0, N) / CH), c1 = Math.floor(clamp(i1 + pad, 0, N) / CH);
  var r0 = Math.floor(clamp(j0 - pad, 0, N) / CH), r1 = Math.floor(clamp(j1 + pad, 0, N) / CH);
  c1 = Math.min(c1, NCH - 1); r1 = Math.min(r1, NCH - 1);
  for (var r = r0; r <= r1; r++) for (var c = c0; c <= c1; c++) arr[r * NCH + c] = 1;
}
function disposeMesh(m) { if (m) { if (m.parent) m.parent.remove(m); if (m.geometry) m.geometry.dispose(); } }

function pathKind(pt, pv) {
  var id = pt && pt.id;
  if (id === 'dirt_path') return 0; if (id === 'paved') return 1; if (id === 'cobble') return 2;
  return (pv - 1) % 3;
}
// ground-draped path pieces: a tile is 2x2 quads that follow the terrain mesh triangulation exactly
var _tn = [0, 1, 0];
function terrNormal(x, z) {
  var hs = T * 0.5, a = clamp(Math.round(x / hs), 0, S2 - 1), b = clamp(Math.round(z / hs), 0, S2 - 1), v = (a + b * S2) * 3;
  _tn[0] = tNor[v]; _tn[1] = tNor[v + 1]; _tn[2] = tNor[v + 2]; return _tn;
}
var _pv = [0, 0, 0, 0, 0, 0, 0, 0, 0];
function pathTile(mb, x0, z0, c, u0, u1) {
  var hs = T * 0.5, aa, bb, k = 0;
  for (bb = 0; bb < 3; bb++) for (aa = 0; aa < 3; aa++) {
    var x = x0 + aa * hs, z = z0 + bb * hs, n = terrNormal(x, z);
    _pv[k++] = mb.vtx(x, groundY(x, z) + PY, z, n[0], n[1], n[2], c, u0 + (u1 - u0) * aa * 0.5, 0.99 - 0.98 * bb * 0.5);
  }
  for (bb = 0; bb < 2; bb++) for (aa = 0; aa < 2; aa++) {
    var q = aa + bb * 3;
    mb.tri(_pv[q], _pv[q + 3], _pv[q + 1]); mb.tri(_pv[q + 1], _pv[q + 3], _pv[q + 4]);
  }
}
function pathStrip(mb, x0, z1, x1, z0, c) {
  var y = PY + 0.014;
  mb.quad([x0, groundY(x0, z1) + y, z1], [x1, groundY(x1, z1) + y, z1], [x1, groundY(x1, z0) + y, z0], [x0, groundY(x0, z0) + y, z0], 0, 1, 0, c, 0.1, 0.1, 0.2, 0.2);
}
function pathKerb(mb, x0, z0, x1, z1, c) {
  var hh = 0.055, yb = PY, cs = mul3(c, 0.86);
  var gA = groundY(x0, z0), gB = groundY(x1, z0), gC = groundY(x1, z1), gD = groundY(x0, z1);
  var lA = gA - 0.06, lB = gB - 0.06, lC = gC - 0.06, lD = gD - 0.06;
  var tA = gA + yb + hh, tB = gB + yb + hh, tC = gC + yb + hh, tD = gD + yb + hh;
  mb.quad([x0, tD, z1], [x1, tC, z1], [x1, tB, z0], [x0, tA, z0], 0, 1, 0, c);
  mb.quad([x0, lD, z1], [x1, lC, z1], [x1, tC, z1], [x0, tD, z1], 0, 0, 1, cs);
  mb.quad([x1, lB, z0], [x0, lA, z0], [x0, tA, z0], [x1, tB, z0], 0, 0, -1, cs);
  mb.quad([x1, lC, z1], [x1, lB, z0], [x1, tB, z0], [x1, tC, z1], 1, 0, 0, cs);
  mb.quad([x0, lA, z0], [x0, lD, z1], [x0, tD, z1], [x0, tA, z0], -1, 0, 0, cs);
}
function buildPathChunk(ci, cj) {
  var key = cj * NCH + ci;
  disposeMesh(pathMeshes[key]); pathMeshes[key] = null;
  var s = Z.state, pth = s && s.path;
  if (!pth) return;
  var mb = new MB(), types = D.paths || [], any = false;
  var i0 = ci * CH, j0 = cj * CH, i1 = Math.min(N, i0 + CH), j1 = Math.min(N, j0 + CH);
  function has(i, j) { return i >= 0 && j >= 0 && i < N && j < N && pth[i + j * N] > 0; }
  for (var j = j0; j < j1; j++) for (var i = i0; i < i1; i++) {
    var pv = pth[i + j * N]; if (!pv) continue;
    if (Z.MoatsWorld && Z.MoatsWorld.isBridge(i, j)) continue;   // moats package draws its own bridge decks
    if (D.paths[pv - 1] && D.paths[pv - 1].pontoon) continue;   // boats package draws floating pontoons
    if (Z.RealmsWorld && Z.RealmsWorld.isWalk(i, j)) continue;   // realms package draws tunnels, mesh walks, piers and skywalks itself
    any = true;
    var pt = types[pv - 1] || types[0], kind = pathKind(pt, pv);
    var base = PCOL[pv - 1] || PCOL[0] || [0.5, 0.5, 0.5];
    var k = 0.93 + 0.14 * h2(i * 3 + 1, j * 5 + 2);
    var c = [base[0] * k, base[1] * k, base[2] * k];
    var x0 = i * T, z0 = j * T, x1 = x0 + T, z1 = z0 + T;
    var u0 = kind * 0.25 + 0.004, u1 = kind * 0.25 + 0.246;
    pathTile(mb, x0, z0, c, u0, u1);
    var kc = mul3(c, kind === 0 ? 0.78 : 0.8);
    if (kind === 0) {
      var w = 0.3;
      if (!has(i, j - 1)) pathStrip(mb, x0, z0 + w, x1, z0, kc);
      if (!has(i, j + 1)) pathStrip(mb, x0, z1, x1, z1 - w, kc);
      if (!has(i - 1, j)) pathStrip(mb, x0, z1, x0 + w, z0, kc);
      if (!has(i + 1, j)) pathStrip(mb, x1 - w, z1, x1, z0, kc);
    } else {
      var kw = 0.17;
      if (!has(i, j - 1)) pathKerb(mb, x0, z0 - 0.02, x1, z0 + kw, kc);
      if (!has(i, j + 1)) pathKerb(mb, x0, z1 - kw, x1, z1 + 0.02, kc);
      if (!has(i - 1, j)) pathKerb(mb, x0 - 0.02, z0, x0 + kw, z1, kc);
      if (!has(i + 1, j)) pathKerb(mb, x1 - kw, z0, x1, z1, kc);
    }
  }
  if (!any) return;
  var m = new THREE.Mesh(mb.geometry(), MAT.path);
  m.receiveShadow = true;
  pathMeshes[key] = m; pathGroup.add(m);
}

/* fences */
var FC = {
  wood: { post: '#6a4222', rail: '#a06f3d', cap: '#4f3118' }, rail: { post: '#7d5d3b', rail: '#b38d5e' },
  chain: { post: '#8e969e' }, chainR: { post: '#454c53' }, glass: { post: '#b8c1c8' }, concrete: { wall: '#bcb8ae', cap: '#d3cfc5', plinth: '#9a968c' },
  hedge: { a: '#2c6a2b', b: '#3b8a37' }
};
var FCL = null;
function fcl() {
  if (FCL) return FCL;
  FCL = {};
  Object.keys(FC).forEach(function (k) { FCL[k] = {}; Object.keys(FC[k]).forEach(function (kk) { FCL[k][kk] = lin3(FC[k][kk]); }); });
  FCL.glassPane = lin3('#a8e0ee');
  FCL.gildedPost = lin3('#d4af37');
  FCL.marblePost = lin3('#f0ead6');
  FCL.crystalPane = lin3('#c6efff');
  FCL.hazRed = lin3('#e83028');
  FCL.hazAmb = lin3('#ffaa14');
  FCL.hazDark = lin3('#242629');
  return FCL;
}
// quad auto oriented to a desired normal
function quadN(mb, a, b, c, d, n, col, u0, v0, u1, v1) {
  var ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  var cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
  if (cx * n[0] + cy * n[1] + cz * n[2] < 0) mb.quad(a, d, c, b, n[0], n[1], n[2], col, u0, v1, u1, v0);
  else mb.quad(a, b, c, d, n[0], n[1], n[2], col, u0, v0, u1, v1);
}
function fenceEdge(set, axis, i, j, f, contNext, broken) {
  var C = fcl(), h = f.height || 1.2, st = f.style, ox = i * T, oz = j * T, solid = set.solid;
  var jit = h2(i * 17 + (axis === 'x' ? 0 : 5), j * 29 + 3);
  // ground heights at the two ends of the edge; everything is sheared to follow the slope
  var gA = groundY(ox, oz), gB = axis === 'x' ? groundY(ox + T, oz) : groundY(ox, oz + T);
  function P(s, y, t) { var yy = y + gA + (gB - gA) * (s / T); return axis === 'x' ? [ox + s, yy, oz + t] : [ox + t, yy, oz + s]; }
  function bx(mb, s0, y0, t0, s1, y1, t1, col, nb) {
    if (y0 < 0.1) y0 -= 0.2;
    var cs = mul3(col, 0.86), up = [0, 1, 0];
    var a0 = P(s0, y0, t0), b0 = P(s1, y0, t0), c0 = P(s1, y0, t1), d0 = P(s0, y0, t1);
    var a1 = P(s0, y1, t0), b1 = P(s1, y1, t0), c1 = P(s1, y1, t1), d1 = P(s0, y1, t1);
    var nt = axis === 'x' ? [0, 0, 1] : [1, 0, 0], ns = axis === 'x' ? [1, 0, 0] : [0, 0, 1];
    var ntm = [-nt[0], 0, -nt[2]], nsm = [-ns[0], 0, -ns[2]];
    quadN(mb, a1, b1, c1, d1, up, col);
    quadN(mb, a0, b0, b1, a1, ntm, cs); quadN(mb, d0, c0, c1, d1, nt, cs);
    quadN(mb, a0, d0, d1, a1, nsm, cs); quadN(mb, b0, c0, c1, b1, ns, cs);
    if (!nb) quadN(mb, a0, b0, c0, d0, [0, -1, 0], mul3(col, 0.6));
  }
  function tiltedBx(mb, s0, y0, t0, s1, y1, t1, ds0, dy0, ds1, dy1, col, mapFn) {
    var mp = mapFn || P, cs = mul3(col, 0.84);
    var a0 = mp(s0, y0, t0), b0 = mp(s1, y0 + dy0, t0), c0 = mp(s1, y0 + dy0, t1), d0 = mp(s0, y0, t1);
    var a1 = mp(s0 + ds0, y1, t0), b1 = mp(s1 + ds1, y1 + dy1, t0), c1 = mp(s1 + ds1, y1 + dy1, t1), d1 = mp(s0 + ds0, y1, t1);
    var nt = axis === 'x' ? [0, 0, 1] : [1, 0, 0], ns = axis === 'x' ? [1, 0, 0] : [0, 0, 1];
    quadN(mb, a1, b1, c1, d1, [0, 1, 0], col);
    quadN(mb, a0, b0, b1, a1, [-nt[0], 0, -nt[2]], cs); quadN(mb, d0, c0, c1, d1, nt, cs);
    quadN(mb, a0, d0, d1, a1, [-ns[0], 0, -ns[2]], cs); quadN(mb, b0, c0, c1, b1, ns, cs);
    quadN(mb, a0, b0, c0, d0, [0, -1, 0], mul3(col, 0.6));
  }
  function flatDebris(mb, sc, tc, len, wid, hgt, ang, y0, col, mapFn) {
    var mp = mapFn || P, ca = Math.cos(ang), sa = Math.sin(ang), hl = len * 0.5, hw = wid * 0.5, cs = mul3(col, 0.82);
    function rp(ds, dt, yy) { return mp(sc + ds * ca - dt * sa, yy, tc + ds * sa + dt * ca); }
    var a0 = rp(-hl, -hw, y0), b0 = rp(hl, -hw, y0), c0 = rp(hl, hw, y0), d0 = rp(-hl, hw, y0);
    var a1 = rp(-hl, -hw, y0 + hgt), b1 = rp(hl, -hw, y0 + hgt), c1 = rp(hl, hw, y0 + hgt), d1 = rp(-hl, hw, y0 + hgt);
    var nt = axis === 'x' ? [-sa, 0, ca] : [ca, 0, -sa], ns = axis === 'x' ? [ca, 0, sa] : [sa, 0, ca];
    quadN(mb, a1, b1, c1, d1, [0, 1, 0], col);
    quadN(mb, a0, b0, b1, a1, [-nt[0], 0, -nt[2]], cs); quadN(mb, d0, c0, c1, d1, nt, cs);
    quadN(mb, a0, d0, d1, a1, [-ns[0], 0, -ns[2]], cs); quadN(mb, b0, c0, c1, b1, ns, cs);
  }
  function hazardEnds(yBase, mapFn) {
    var mp = mapFn || P, ph = Math.min(0.62, Math.max(0.45, h * 0.45));
    for (var hi = 0; hi < 2; hi++) {
      var hs = hi ? T * 0.77 : T * 0.23;
      tiltedBx(solid, hs - 0.055, yBase - 0.04, -0.055, hs + 0.055, yBase + ph * 0.34, 0.055, 0, 0, 0, 0, C.hazRed, mp);
      tiltedBx(solid, hs - 0.055, yBase + ph * 0.34, -0.055, hs + 0.055, yBase + ph * 0.68, 0.055, 0, 0, 0, 0, C.hazAmb, mp);
      tiltedBx(solid, hs - 0.06, yBase + ph * 0.68, -0.06, hs + 0.06, yBase + ph, 0.06, 0, 0, 0, 0, C.hazRed, mp);
      flatDebris(solid, hs, 0.22, 0.22, 0.09, 0.05, hi ? -0.35 : 0.35, yBase + 0.01, C.hazAmb, mp);
      flatDebris(solid, hs, -0.22, 0.22, 0.09, 0.05, hi ? 0.35 : -0.35, yBase + 0.01, C.hazRed, mp);
    }
  }
  function panel(mb, s0, s1, y0, y1, col, ru, rv) {
    var nf = axis === 'x' ? [0, 0, 1] : [1, 0, 0], nb = axis === 'x' ? [0, 0, -1] : [-1, 0, 0];
    var a = P(s0, y0, 0), b = P(s1, y0, 0), c = P(s1, y1, 0), d = P(s0, y1, 0);
    quadN(mb, a, b, c, d, nf, col, 0, 0, ru, rv); quadN(mb, a, b, c, d, nb, col, 0, 0, ru, rv);
  }
  function posts(w, ph, col, capCol) {
    var ss = contNext ? [0] : [0, T];
    for (var k = 0; k < ss.length; k++) {
      var s = ss[k];
      bx(solid, s - w, -0.05, -w, s + w, ph, w, col);
      if (capCol) bx(solid, s - w * 1.3, ph, -w * 1.3, s + w * 1.3, ph + 0.05, w * 1.3, capCol, true);
    }
  }
  if (st === 'wood') {
    var c = C.wood;
    if (broken) {
      posts(0.07, h * 0.45, c.post);
      tiltedBx(solid, 0.04, h * 0.22, -0.035, T * 0.26, h * 0.33, 0.035, 0, -0.14, 0, -0.14, c.rail);
      tiltedBx(solid, T * 0.74, h * 0.22 - 0.12, -0.035, T - 0.04, h * 0.33 - 0.12, 0.035, 0, 0.12, 0, 0.12, c.rail);
      flatDebris(solid, T * 0.44, 0.26, 0.68, 0.11, 0.06, 0.42, 0.01, c.rail);
      flatDebris(solid, T * 0.56, -0.24, 0.62, 0.10, 0.06, -0.55, 0.01, c.post);
      flatDebris(solid, T * 0.36, -0.16, 0.44, 0.09, 0.05, 1.15, 0.03, c.rail);
      hazardEnds(0);
    } else {
      posts(0.07, h, c.post, c.cap);
      for (var r = 0; r < 3; r++) { var y = h * (0.2 + 0.33 * r); bx(solid, 0.06, y, -0.035, T - 0.06, y + 0.12, 0.035, c.rail); }
    }
  } else if (st === 'rail') {
    var c2 = C.rail;
    if (broken) {
      posts(0.06, h * 0.44, c2.post);
      tiltedBx(solid, 0.04, h * 0.38, -0.035, T * 0.25, h * 0.49, 0.035, 0, -0.22, 0, -0.22, c2.rail);
      tiltedBx(solid, T * 0.75, h * 0.18, -0.035, T - 0.04, h * 0.29, 0.035, 0, 0.20, 0, 0.20, c2.rail);
      flatDebris(solid, T * 0.46, 0.24, 0.72, 0.10, 0.06, -0.38, 0.01, c2.rail);
      flatDebris(solid, T * 0.58, -0.22, 0.56, 0.09, 0.05, 0.64, 0.01, mul3(c2.rail, 0.85));
      hazardEnds(0);
    } else {
      posts(0.06, h, c2.post);
      var y2 = h * 0.8; bx(solid, 0.05, y2, -0.04, T - 0.05, y2 + 0.13, 0.04, c2.rail);
      bx(solid, 0.05, h * 0.42, -0.025, T - 0.05, h * 0.42 + 0.07, 0.025, mul3(c2.rail, 0.85));
    }
  } else if (st === 'chain') {
    var heavy = f.strength >= 5, c3 = heavy ? C.chainR : C.chain, pw = heavy ? 0.055 : 0.04;
    if (broken) {
      posts(pw, h * 0.46, c3.post);
      tiltedBx(solid, 0, h * 0.38, -0.025, T * 0.25, h * 0.44, 0.025, 0, -0.22, 0, -0.22, c3.post);
      tiltedBx(solid, T * 0.75, h * 0.16, -0.025, T, h * 0.22, 0.025, 0, 0.22, 0, 0.22, c3.post);
      panel(set.chain, 0.02, T * 0.24, 0.05, h * 0.36, heavy ? [0.55, 0.58, 0.6] : [0.9, 0.93, 0.95], T * 0.22, h * 0.3);
      panel(set.chain, T * 0.76, T - 0.02, 0.05, h * 0.36, heavy ? [0.55, 0.58, 0.6] : [0.9, 0.93, 0.95], T * 0.22, h * 0.3);
      flatDebris(solid, T * 0.48, 0.22, 0.68, 0.08, 0.05, 0.28, 0.01, c3.post);
      flatDebris(solid, T * 0.52, -0.25, 0.48, 0.18, 0.04, -0.45, 0.01, mul3(c3.post, 0.8));
      hazardEnds(0);
    } else {
      posts(pw, h, c3.post);
      bx(solid, 0, h - 0.06, -0.03, T, h, 0.03, c3.post);
      bx(solid, 0, 0, -0.025, T, 0.07, 0.025, c3.post);
      if (heavy) bx(solid, 0, h * 0.5, -0.03, T, h * 0.5 + 0.05, 0.03, c3.post);
      panel(set.chain, 0, T, 0.07, h - 0.06, heavy ? [0.55, 0.58, 0.6] : [0.9, 0.93, 0.95], T, (h - 0.13));
    }
  } else if (st === 'glass') {
    var c4 = C.glass, isGilded = f.id === 'gilded_glass', isMarble = f.id === 'royal_marble';
    var gPost = isGilded ? C.gildedPost : isMarble ? C.marblePost : c4.post;
    var gRail = isGilded ? C.gildedPost : isMarble ? C.gildedPost : c4.post;
    var gCap = (isGilded || isMarble) ? C.gildedPost : null;
    var gPane = (isGilded || isMarble) ? C.crystalPane : C.glassPane;
    var gPw = isMarble ? 0.11 : isGilded ? 0.055 : 0.04;
    var gBase = isMarble ? 0.24 : 0.1;
    if (broken) {
      posts(gPw, h * 0.45, gPost);
      bx(solid, 0, 0, isMarble ? -0.09 : -0.05, T * 0.26, gBase, isMarble ? 0.09 : 0.05, mul3(gPost, 0.92));
      bx(solid, T * 0.74, 0, isMarble ? -0.09 : -0.05, T, gBase, isMarble ? 0.09 : 0.05, mul3(gPost, 0.92));
      panel(set.glass, 0.02, T * 0.23, gBase, h * 0.40, gPane, 1, 1);
      panel(set.glass, T * 0.77, T - 0.02, gBase, h * 0.40, gPane, 1, 1);
      flatDebris(set.glass, T * 0.42, 0.22, 0.34, 0.22, 0.03, 0.55, 0.01, gPane);
      flatDebris(set.glass, T * 0.58, -0.18, 0.30, 0.20, 0.03, -0.75, 0.01, gPane);
      flatDebris(set.glass, T * 0.50, 0.08, 0.26, 0.16, 0.03, 1.1, 0.02, gPane);
      flatDebris(solid, T * 0.48, -0.26, 0.55, 0.07, 0.05, -0.25, 0.01, gPost);
      hazardEnds(0);
    } else {
      posts(gPw, h, gPost, gCap);
      bx(solid, 0, h - 0.09, -0.045, T, h, 0.045, gRail);
      bx(solid, 0, 0, isMarble ? -0.09 : -0.05, T, gBase, isMarble ? 0.09 : 0.05, isMarble ? gPost : mul3(gRail, 0.9));
      panel(set.glass, 0.02, T - 0.02, gBase, h - 0.09, gPane, 1, 1);
    }
  } else if (st === 'concrete') {
    var c5 = C.concrete, k5 = 0.94 + 0.12 * jit;
    if (broken) {
      bx(solid, 0, 0, -0.17, T * 0.25, 0.22, 0.17, mul3(c5.plinth, k5));
      bx(solid, 0, 0.22, -0.14, T * 0.24, h * 0.45, 0.14, mul3(c5.wall, k5));
      bx(solid, T * 0.75, 0, -0.17, T, 0.22, 0.17, mul3(c5.plinth, k5));
      bx(solid, T * 0.76, 0.22, -0.14, T, h * 0.48, 0.14, mul3(c5.wall, k5));
      bx(solid, -0.2, 0, -0.2, 0.2, h * 0.55, 0.2, mul3(c5.wall, 0.92 * k5));
      if (!contNext) bx(solid, T - 0.2, 0, -0.2, T + 0.2, h * 0.55, 0.2, mul3(c5.wall, 0.92 * k5));
      flatDebris(solid, T * 0.42, 0.28, 0.42, 0.28, 0.16, 0.4, 0.0, mul3(c5.wall, k5));
      flatDebris(solid, T * 0.60, -0.26, 0.38, 0.26, 0.14, -0.6, 0.0, mul3(c5.cap, k5));
      flatDebris(solid, T * 0.50, 0.10, 0.28, 0.22, 0.11, 1.0, 0.0, mul3(c5.plinth, k5));
      hazardEnds(0);
    } else {
      bx(solid, 0, 0, -0.17, T, 0.22, 0.17, mul3(c5.plinth, k5));
      bx(solid, 0, 0.22, -0.14, T, h - 0.12, 0.14, mul3(c5.wall, k5));
      bx(solid, -0.02, h - 0.12, -0.2, T + 0.02, h, 0.2, mul3(c5.cap, k5), true);
      bx(solid, -0.2, 0, -0.2, 0.2, h + 0.03, 0.2, mul3(c5.wall, 0.92 * k5));
      if (!contNext) bx(solid, T - 0.2, 0, -0.2, T + 0.2, h + 0.03, 0.2, mul3(c5.wall, 0.92 * k5));
      // panel seam shadow lines
      bx(solid, T * 0.5 - 0.015, 0.22, -0.145, T * 0.5 + 0.015, h - 0.12, 0.145, mul3(c5.wall, 0.8 * k5), true);
    }
  } else if (st === 'hedge') {
    var c6 = C.hedge, hh = h * (0.95 + 0.1 * jit), kk = 0.88 + 0.24 * h2(i * 3 + 9, j * 7 + 1);
    if (broken) {
      bx(solid, -0.10, 0, -0.36, T * 0.24, hh * 0.42, 0.36, mul3(c6.a, kk));
      bx(solid, T * 0.76, 0, -0.36, T + 0.10, hh * 0.44, 0.36, mul3(c6.b, kk));
      flatDebris(solid, T * 0.42, 0.25, 0.42, 0.24, 0.14, 0.5, 0.0, mul3(c6.a, kk));
      flatDebris(solid, T * 0.58, -0.22, 0.36, 0.22, 0.12, -0.7, 0.0, mul3(c6.b, kk));
      flatDebris(solid, T * 0.50, 0.04, 0.48, 0.08, 0.06, 0.25, 0.01, C.wood.post);
      hazardEnds(0);
    } else {
      var prof = [[-0.46, 0], [-0.52, 0.45], [-0.4, 0.82], [-0.22, 1], [0.22, 1], [0.4, 0.82], [0.52, 0.45], [0.46, 0]];
      var s0 = -0.12, s1 = T + 0.12;
      for (var k = 0; k < prof.length - 1; k++) {
        var p = prof[k], q = prof[k + 1], dt = q[0] - p[0], dy = (q[1] - p[1]) * hh;
        var l = Math.sqrt(dt * dt + dy * dy) || 1, nt = -dy / l, ny = dt / l;
        var n = axis === 'x' ? [0, ny, nt] : [nt, ny, 0];
        var up = (p[1] + q[1]) * 0.5;
        var col = mix3(mul3(c6.a, kk), mul3(c6.b, kk), clamp(up * 1.1, 0, 1));
        var a = P(s0, p[1] * hh, p[0]), b = P(s1, p[1] * hh, p[0]), c = P(s1, q[1] * hh, q[0]), d = P(s0, q[1] * hh, q[0]);
        quadN(solid, a, b, c, d, n, col, 0, 0, 1, 1);
      }
      var capn = axis === 'x' ? [1, 0, 0] : [0, 0, 1], capn2 = axis === 'x' ? [-1, 0, 0] : [0, 0, -1];
      [[s0, capn2], [s1, capn]].forEach(function (e) {
        var ids = []; var cc = mul3(c6.a, kk * 0.9);
        for (var m = 0; m < prof.length; m++) { var pp = P(e[0], prof[m][1] * hh, prof[m][0]); ids.push(solid.vtx(pp[0], pp[1], pp[2], e[1][0], e[1][1], e[1][2], cc, 0, 0)); }
        for (m = 1; m < ids.length - 1; m++) {
          var A_ = [solid.p[ids[0] * 3], solid.p[ids[0] * 3 + 1], solid.p[ids[0] * 3 + 2]], B_ = [solid.p[ids[m] * 3], solid.p[ids[m] * 3 + 1], solid.p[ids[m] * 3 + 2]], C_ = [solid.p[ids[m + 1] * 3], solid.p[ids[m + 1] * 3 + 1], solid.p[ids[m + 1] * 3 + 2]];
          var cx = (B_[1] - A_[1]) * (C_[2] - A_[2]) - (B_[2] - A_[2]) * (C_[1] - A_[1]), cy = (B_[2] - A_[2]) * (C_[0] - A_[0]) - (B_[0] - A_[0]) * (C_[2] - A_[2]), cz = (B_[0] - A_[0]) * (C_[1] - A_[1]) - (B_[1] - A_[1]) * (C_[0] - A_[0]);
          if (cx * e[1][0] + cy * e[1][1] + cz * e[1][2] >= 0) solid.tri(ids[0], ids[m], ids[m + 1]); else solid.tri(ids[0], ids[m + 1], ids[m]);
        }
      });
    }
  } else if (st === 'net') {   // realms package: floats on the surface, a mesh curtain hanging to the sea bed; strength 4+ is steel with a rail, 5 is an armoured barrier
    var yW = -0.1, bedY = Math.min(gA, gB), hang = Math.max(0.5, yW - bedY + 0.1), heavyN = f.strength >= 4, armN = f.strength >= 5;
    function PA(sv, y, tv) { return axis === 'x' ? [ox + sv, y, oz + tv] : [ox + tv, y, oz + sv]; }
    function boxA(sa, ya, ta, sb, yb, tb, col) {
      var a0 = PA(sa, ya, ta), b0 = PA(sb, ya, ta), c0 = PA(sb, ya, tb), d0 = PA(sa, ya, tb), a1 = PA(sa, yb, ta), b1 = PA(sb, yb, ta), c1 = PA(sb, yb, tb), d1 = PA(sa, yb, tb), cs = mul3(col, 0.82);
      var nt = axis === 'x' ? [0, 0, 1] : [1, 0, 0], ns = axis === 'x' ? [1, 0, 0] : [0, 0, 1];
      quadN(solid, a1, b1, c1, d1, [0, 1, 0], col); quadN(solid, a0, b0, b1, a1, [-nt[0], 0, -nt[2]], cs); quadN(solid, d0, c0, c1, d1, nt, cs); quadN(solid, a0, d0, d1, a1, [-ns[0], 0, -ns[2]], cs); quadN(solid, b0, c0, c1, b1, ns, cs);
    }
    var fl = armN ? [0.55, 0.58, 0.62] : heavyN ? [0.95, 0.5, 0.12] : [0.96, 0.78, 0.2], rope = armN ? [0.3, 0.33, 0.36] : [0.82, 0.8, 0.74];
    var nfv = axis === 'x' ? [0, 0, 1] : [1, 0, 0], nbv = [-nfv[0], 0, -nfv[2]];
    if (broken) {
      var nCol = armN ? [0.45, 0.5, 0.55] : heavyN ? [0.42, 0.5, 0.55] : [0.62, 0.7, 0.62];
      quadN(set.chain, PA(0, yW - hang, 0), PA(T * 0.24, yW - hang, 0), PA(T * 0.24, yW + 0.16, 0), PA(0, yW + 0.16, 0), nfv, nCol, 0, 0, T * 0.24, hang + 0.2);
      quadN(set.chain, PA(0, yW - hang, 0), PA(T * 0.24, yW - hang, 0), PA(T * 0.24, yW + 0.16, 0), PA(0, yW + 0.16, 0), nbv, nCol, 0, 0, T * 0.24, hang + 0.2);
      quadN(set.chain, PA(T * 0.76, yW - hang, 0), PA(T, yW - hang, 0), PA(T, yW + 0.16, 0), PA(T * 0.76, yW + 0.16, 0), nfv, nCol, 0, 0, T * 0.24, hang + 0.2);
      quadN(set.chain, PA(T * 0.76, yW - hang, 0), PA(T, yW - hang, 0), PA(T, yW + 0.16, 0), PA(T * 0.76, yW + 0.16, 0), nbv, nCol, 0, 0, T * 0.24, hang + 0.2);
      boxA(0, yW + 0.14, -0.03, T * 0.25, yW + 0.20, 0.03, rope);
      boxA(T * 0.75, yW + 0.14, -0.03, T, yW + 0.20, 0.03, rope);
      if (!contNext) boxA(-0.05, yW - 0.1, -0.08, 0.05, yW + 0.35, 0.08, rope);
      boxA(T - 0.05, yW - 0.1, -0.08, T + 0.05, yW + 0.35, 0.08, rope);
      flatDebris(solid, T * 0.40, 0.24, 0.26, 0.16, 0.12, 0.4, yW - 0.04, fl, PA);
      flatDebris(solid, T * 0.60, -0.22, 0.44, 0.07, 0.06, -0.5, yW - 0.02, rope, PA);
      hazardEnds(yW, PA);
    } else {
      var nb0 = PA(0, yW - hang, 0), nb1 = PA(T, yW - hang, 0), nt1 = PA(T, yW + (armN ? 0.5 : 0.25), 0), nt0 = PA(0, yW + (armN ? 0.5 : 0.25), 0);
      quadN(set.chain, nb0, nb1, nt1, nt0, nfv, armN ? [0.45, 0.5, 0.55] : heavyN ? [0.42, 0.5, 0.55] : [0.62, 0.7, 0.62], 0, 0, T, hang + 0.4);
      quadN(set.chain, nb0, nb1, nt1, nt0, nbv, armN ? [0.45, 0.5, 0.55] : heavyN ? [0.42, 0.5, 0.55] : [0.62, 0.7, 0.62], 0, 0, T, hang + 0.4);
      boxA(0, yW + (armN ? 0.5 : 0.22), -0.03, T, yW + (armN ? 0.58 : 0.27), 0.03, rope);
      var nfl = armN ? 3 : 2; for (var q2 = 0; q2 < nfl; q2++) { var sc2 = (q2 + 0.5) / nfl * T; boxA(sc2 - 0.1, yW - 0.07, -0.1, sc2 + 0.1, yW + 0.2, 0.1, fl); }
      if (!contNext) { boxA(-0.05, yW - 0.1, -0.08, 0.05, yW + (armN ? 0.75 : 0.5), 0.08, rope); }
      boxA(T - 0.05, yW - 0.1, -0.08, T + 0.05, yW + (armN ? 0.75 : 0.5), 0.08, rope);
    }
  } else if (st === 'electric') {   // power package: live wires pale and bright, dead wires dull grey
    var live = Z.Power ? Z.Power.fenceLive(i, j) : true, heavyE = f.strength >= 5, pwE = heavyE ? 0.07 : 0.04, ins = [0.92, 0.9, 0.82];
    var wc = live ? [0.78, 0.9, 1] : [0.36, 0.38, 0.4], pc = heavyE ? [0.3, 0.33, 0.36] : [0.62, 0.64, 0.6], nW = heavyE ? 5 : 3;
    if (broken) {
      posts(pwE, h * 0.48, pc);
      for (var bw = 0; bw < 2; bw++) {
        var wyB = 0.20 + bw * 0.18;
        tiltedBx(solid, 0, wyB, -0.02, T * 0.24, wyB + 0.025, 0.02, 0, -0.16, 0, -0.16, [0.36, 0.38, 0.4]);
        tiltedBx(solid, T * 0.76, wyB - 0.14, -0.02, T, wyB - 0.115, 0.02, 0, 0.14, 0, 0.14, [0.36, 0.38, 0.4]);
      }
      flatDebris(solid, T * 0.44, 0.22, 0.58, 0.06, 0.04, 0.48, 0.01, pc);
      flatDebris(solid, T * 0.58, -0.22, 0.52, 0.04, 0.03, -0.62, 0.01, wc);
      flatDebris(solid, T * 0.35, -0.12, 0.12, 0.10, 0.08, 0.2, 0.0, ins);
      hazardEnds(0);
    } else {
      posts(pwE, h, pc);
      for (var wI = 0; wI < nW; wI++) {
        var wy = 0.18 + (h - 0.3) * wI / (nW - 1);
        bx(solid, 0, wy, -0.012 - (heavyE ? 0.05 : 0), T, wy + 0.025, 0.012 + (heavyE ? 0.05 : 0), wc, true);
        if (!contNext || wI === 0) bx(solid, -0.03, wy - 0.02, -0.07, 0.03, wy + 0.04, 0.07, ins, true);
      }
      if (heavyE) { bx(solid, 0, h, -0.14, T, h + 0.05, 0.14, pc, true); bx(solid, T * 0.5 - 0.1, h * 0.45, -0.06, T * 0.5 + 0.1, h * 0.45 + 0.2, 0.06, live ? [0.95, 0.8, 0.15] : [0.5, 0.45, 0.2], true); }
    }
  } else if (st === 'gate') {   // safari package: the airlock gate is drawn by 46-world-safari.js (posts, chamber, sliding doors)
  } else {
    if (broken) {
      posts(0.06, h * 0.45, [0.4, 0.3, 0.2]);
      tiltedBx(solid, 0, h * 0.32, -0.03, T * 0.25, h * 0.42, 0.03, 0, -0.18, 0, -0.18, [0.5, 0.4, 0.3]);
      tiltedBx(solid, T * 0.75, h * 0.14, -0.03, T, h * 0.24, 0.03, 0, 0.18, 0, 0.18, [0.5, 0.4, 0.3]);
      flatDebris(solid, T * 0.48, 0.20, 0.62, 0.10, 0.06, 0.4, 0.01, [0.5, 0.4, 0.3]);
      hazardEnds(0);
    } else {
      posts(0.06, h, [0.4, 0.3, 0.2]); bx(solid, 0, h * 0.7, -0.03, T, h * 0.7 + 0.1, 0.03, [0.5, 0.4, 0.3]);
    }
  }
}
function buildFenceChunk(ci, cj) {
  var key = cj * NCH + ci, old = fenceMeshes[key];
  if (old) { old.forEach(disposeMesh); }
  fenceMeshes[key] = null;
  var s = Z.state; if (!s || !s.fenceX || !s.fenceZ) return;
  var types = D.fences || [], fx = s.fenceX, fz = s.fenceZ;
  var brokenMap = {};
  if (s.enclosures) {
    for (var bk = 0; bk < s.enclosures.length; bk++) {
      var be = s.enclosures[bk];
      if (be && be.breach > 0 && be.breachEdge) {
        brokenMap[be.breachEdge.axis + ':' + be.breachEdge.i + ':' + be.breachEdge.j] = 1;
      }
    }
  }
  var set = { solid: new MB(), chain: new MB(), glass: new MB() }, any = false;
  var i0 = ci * CH, j0 = cj * CH, i1 = Math.min(N, i0 + CH), j1 = Math.min(N, j0 + CH);
  var iEnd = ci === NCH - 1 ? N : i1 - 1, jEnd = cj === NCH - 1 ? N : j1 - 1;
  var i, j, v, f;
  for (j = j0; j <= jEnd; j++) for (i = i0; i < i1; i++) {   // fenceX: along north side of (i,j)
    v = fx[i + j * N]; if (!v) continue;
    f = types[v - 1]; if (!f) continue; any = true;
    fenceEdge(set, 'x', i, j, f, i + 1 < N && fx[i + 1 + j * N] === v, !!brokenMap['x:' + i + ':' + j]);
  }
  for (j = j0; j < j1; j++) for (i = i0; i <= iEnd; i++) {   // fenceZ: along west side of (i,j)
    v = fz[i + j * (N + 1)]; if (!v) continue;
    f = types[v - 1]; if (!f) continue; any = true;
    fenceEdge(set, 'z', i, j, f, j + 1 < N && fz[i + (j + 1) * (N + 1)] === v, !!brokenMap['z:' + i + ':' + j]);
  }
  if (!any) return;
  var meshes = [];
  if (!set.solid.empty()) { var m1 = new THREE.Mesh(set.solid.geometry(), MAT.solid); m1.castShadow = true; m1.receiveShadow = true; meshes.push(m1); }
  if (!set.chain.empty()) { var m2 = new THREE.Mesh(set.chain.geometry(), MAT.chain); m2.renderOrder = 3; m2.receiveShadow = true; meshes.push(m2); }
  if (!set.glass.empty()) { var m3 = new THREE.Mesh(set.glass.geometry(), MAT.glass); m3.renderOrder = 4; m3.receiveShadow = true; meshes.push(m3); }
  meshes.forEach(function (m) { fenceGroup.add(m); });
  fenceMeshes[key] = meshes;
}
function processChunks() {
  var n = 0, k, ci, cj;
  for (k = 0; k < pathDirty.length && n < 14; k++) if (pathDirty[k]) { pathDirty[k] = 0; buildPathChunk(k % NCH, (k / NCH) | 0); n++; }
  n = 0;
  for (k = 0; k < fenceDirty.length && n < 14; k++) if (fenceDirty[k]) { fenceDirty[k] = 0; buildFenceChunk(k % NCH, (k / NCH) | 0); n++; }
}

/* -------------------------------------------------- fallback primitives */
var fbMats = {}, fbGeos = {};
function fbMat(hex) {
  if (!fbMats[hex]) fbMats[hex] = new THREE.MeshLambertMaterial({ color: tcol(hex) });
  return fbMats[hex];
}
function fbBox(g, w, h, d, hex, x, y, z) {
  var m = new THREE.Mesh(fbGeos.box || (fbGeos.box = new THREE.BoxGeometry(1, 1, 1)), fbMat(hex));
  m.scale.set(w, h, d); m.position.set(x, y, z); g.add(m); return m;
}
function fbCone(g, r, h, hex, x, y, z) {
  var m = new THREE.Mesh(fbGeos.cone || (fbGeos.cone = new THREE.ConeGeometry(1, 1, 7)), fbMat(hex));
  m.scale.set(r, h, r); m.position.set(x, y, z); g.add(m); return m;
}
function fbBall(g, r, hex, x, y, z) {
  var m = new THREE.Mesh(fbGeos.ball || (fbGeos.ball = new THREE.SphereGeometry(1, 10, 8)), fbMat(hex));
  m.scale.setScalar(r); m.position.set(x, y, z); g.add(m); return m;
}
function fbCapsule(g, rx, ry, rz, hex, x, y, z) {
  var m = new THREE.Mesh(fbGeos.ball || (fbGeos.ball = new THREE.SphereGeometry(1, 10, 8)), fbMat(hex));
  m.scale.set(rx, ry, rz); m.position.set(x, y, z); g.add(m); return m;
}
function hashHex(str, l) {
  var h = 0; for (var k = 0; k < str.length; k++) h = (h * 31 + str.charCodeAt(k)) | 0;
  var c = new THREE.Color().setHSL(((h >>> 0) % 360) / 360, 0.45, l || 0.5);
  return '#' + c.getHexString();
}
function findIn(arr, id) { if (arr) for (var k = 0; k < arr.length; k++) if (arr[k].id === id) return arr[k]; return null; }
function fallbackScenery(id) {
  var g = new THREE.Group(), m = findIn(D.scenery, id) || { kind: 'deco' };
  if (m.kind === 'tree') { fbBox(g, 0.3, 1.6, 0.3, '#6b4a2b', 0, 0.8, 0); fbBall(g, 1.3, hashHex(id, 0.35), 0, 2.4, 0); }
  else if (m.kind === 'bush') fbBall(g, 0.6, hashHex(id, 0.35), 0, 0.45, 0);
  else if (m.kind === 'rock') { var r = fbBall(g, 0.7, '#8a8680', 0, 0.35, 0); r.scale.y = 0.6; }
  else if (m.kind === 'shelter') { fbBox(g, 1.6, 1.0, 1.6, '#8a6a44', 0, 0.5, 0); fbCone(g, 1.4, 0.8, '#6a4a2c', 0, 1.4, 0); }
  else fbBox(g, 0.7, 0.7, 0.7, hashHex(id, 0.55), 0, 0.35, 0);
  return g;
}
function fallbackBuilding(id) {
  var g = new THREE.Group(), b = findIn(D.buildings, id) || { w: 1, h: 1 };
  var w = (b.w || 1) * T * 0.82, d = (b.h || 1) * T * 0.82, col = hashHex(id, 0.6);
  fbBox(g, w, 1.8, d, col, 0, 0.9, 0); fbBox(g, w * 1.1, 0.25, d * 1.1, '#9c4a3a', 0, 1.95, 0);
  return g;
}
function fallbackAnimal(sp, opts) {
  var g = new THREE.Group(), m = findIn(D.animals, sp) || { size: 1 }, s = (m.size || 1) * (opts && opts.baby ? 0.5 : 1), col = hashHex(sp, 0.5);
  fbCapsule(g, s * 0.28, s * 0.28, s * 0.54, col, 0, s * 0.72, 0);
  fbCapsule(g, s * 0.16, s * 0.20, s * 0.16, col, 0, s * 0.96, s * 0.42);
  fbCapsule(g, s * 0.17, s * 0.16, s * 0.22, col, 0, s * 1.05, s * 0.56);
  fbCapsule(g, s * 0.11, s * 0.10, s * 0.14, col, 0, s * 1.01, s * 0.72);
  fbCapsule(g, s * 0.07, s * 0.08, s * 0.34, col, 0, s * 0.68, -s * 0.66);
  fbCapsule(g, s * 0.09, s * 0.28, s * 0.09, col, s * 0.16, s * 0.28, s * 0.26);
  fbCapsule(g, s * 0.09, s * 0.28, s * 0.09, col, -s * 0.16, s * 0.28, s * 0.26);
  fbCapsule(g, s * 0.09, s * 0.28, s * 0.09, col, s * 0.16, s * 0.28, -s * 0.28);
  fbCapsule(g, s * 0.09, s * 0.28, s * 0.09, col, -s * 0.16, s * 0.28, -s * 0.28);
  return { group: g, update: function () { }, height: s * 1.3 };
}
function fallbackGuest(seed) {
  var g = new THREE.Group(), col = hashHex('g' + seed, 0.5);
  fbCapsule(g, 0.21, 0.32, 0.13, col, 0, 1.06, 0);
  fbCapsule(g, 0.08, 0.36, 0.09, '#33384a', 0.09, 0.38, 0);
  fbCapsule(g, 0.08, 0.36, 0.09, '#33384a', -0.09, 0.38, 0);
  fbCapsule(g, 0.05, 0.26, 0.05, col, 0.25, 1.08, 0);
  fbCapsule(g, 0.05, 0.26, 0.05, col, -0.25, 1.08, 0);
  fbBall(g, 0.16, '#e8b88a', 0, 1.54, 0);
  return { group: g, update: function () { }, height: 1.7 };
}
function fallbackStaff(type) {
  var g = new THREE.Group(), col = hashHex('s' + type, 0.4);
  fbCapsule(g, 0.22, 0.34, 0.14, col, 0, 1.08, 0);
  fbCapsule(g, 0.085, 0.37, 0.095, '#33384a', 0.095, 0.38, 0);
  fbCapsule(g, 0.085, 0.37, 0.095, '#33384a', -0.095, 0.38, 0);
  fbCapsule(g, 0.055, 0.27, 0.055, col, 0.26, 1.10, 0);
  fbCapsule(g, 0.055, 0.27, 0.055, col, -0.26, 1.10, 0);
  fbBall(g, 0.17, '#e8b88a', 0, 1.56, 0);
  fbCapsule(g, 0.24, 0.04, 0.24, col, 0, 1.70, 0);
  return { group: g, update: function () { }, height: 1.75 };
}
function M() { return Z.Models || {}; }

/* ------------------------------------------------------ objects system */
var objGroup, objRecs = new Map(), pools = {}, instCache = {}, objDirty = true, shMesh, shCap = 0, shList = [];
var lampList = [], lampPoints, lampLights = [], lampPosAttr, lampMats = [], lampTimer = 0, bldList = [];
var _mat = new THREE.Matrix4();

function buildObjectsSystem() {
  objGroup = new THREE.Group(); root.add(objGroup);
  var shGeo = new THREE.PlaneGeometry(2, 2); shGeo.rotateX(-PI / 2);
  G.shGeo = shGeo;
  growShadowMesh(64);
  // lamps: additive glow points + a few pooled point lights
  var pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * 64), 3));
  pg.setDrawRange(0, 0);
  var pm = new THREE.PointsMaterial({ size: 3.4, map: TEX.glow, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true, opacity: 0, fog: false });
  pm.color = new THREE.Color(1, 0.92, 0.7);
  lampPoints = new THREE.Points(pg, pm); lampPoints.frustumCulled = false; lampPoints.renderOrder = 6; lampPoints.visible = false;
  root.add(lampPoints);
  for (var k = 0; k < 3; k++) {
    var pl = new THREE.PointLight(0xffc880, 0, 16, 2); pl.position.set(0, 3, 0); scene.add(pl); lampLights.push(pl);
  }
}
function growShadowMesh(cap) {
  if (shMesh) { root.remove(shMesh); }
  shCap = cap;
  shMesh = new THREE.InstancedMesh(G.shGeo, MAT.shadow, cap);
  shMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); shMesh.frustumCulled = false; shMesh.renderOrder = 1; shMesh.count = 0;
  root.add(shMesh);
}
function getInst(id) {
  if (instCache[id] !== undefined) return instCache[id];
  var r = false;
  try {
    var f = M().sceneryInstancing;
    var v = f && f.call(M(), id);
    if (v && v.geometry && v.material) {
      if (!v.geometry.boundingBox) v.geometry.computeBoundingBox();
      r = v;
    }
  } catch (e) { r = false; }
  instCache[id] = r; return r;
}
function sceneryMeta(id) { return findIn(D.scenery, id) || { kind: 'deco' }; }
function buildingMeta(id) { return findIn(D.buildings, id) || { w: 1, h: 1 }; }
function isSeaBuilding(type, i, j, w, h) {
  var bm = buildingMeta(type), s = Z.state;
  if (!bm || !bm.allowSea || !s || !s.terrain || waterIdx < 0 || !Z.Sim || !Z.Sim.isSea) return false;
  for (var b = 0; b < h; b++) for (var a = 0; a < w; a++) {
    var ii = i + a, jj = j + b;
    if (!Z.inb(ii, jj) || s.terrain[ii + jj * N] !== waterIdx || !Z.Sim.isSea(ii, jj)) return false;
  }
  return true;
}

function makeSceneryGroup(id) {
  try { var g = M().createScenery && M().createScenery(id); if (g && g.isObject3D) return g; } catch (e) { }
  return fallbackScenery(id);
}
function makeBuildingGroup(id, opts) {
  try { var g = M().createBuilding && M().createBuilding(id, opts); if (g && g.isObject3D) return g; } catch (e) { }
  return fallbackBuilding(id);
}
function collectLampMats(g) {
  g.traverse(function (o) {
    if (!o.isMesh) return;
    var ms = Array.isArray(o.material) ? o.material : [o.material];
    ms.forEach(function (m) {
      if (!m) return;
      var em = m.emissive && m.emissive.getHex() > 0, nm = /bulb|lamp|glow|light/i.test(m.name || '');
      if ((em || nm) && lampMats.indexOf(m) < 0) {
        if (m.userData._ei === undefined) m.userData._ei = m.emissiveIntensity === undefined ? 1 : m.emissiveIntensity;
        lampMats.push(m);
      }
    });
  });
}
function removeRec(rec) {
  if (rec.group) { objGroup.remove(rec.group); }
  if (rec.skirt) { objGroup.remove(rec.skirt); rec.skirt = null; }
  if (rec.posts) { objGroup.remove(rec.posts); rec.posts = null; }
}
// buildings stand on the highest corner of their (nearly flat) footprint, with a stone foundation filling the gap
var skirtMat = null, skirtGeo = null, pierPostMat = null;
function enableShadows(obj, cast, recv) {
  if (!obj) return;
  obj.traverse(function (o) {
    if (o.isMesh) {
      if (cast !== undefined) o.castShadow = cast;
      if (recv !== undefined) o.receiveShadow = recv;
    }
  });
}
function placeBuilding(rec) {
  var o = rec.obj;
  if (rec.sea || isSeaBuilding(o.type, o.i, o.j, rec.w, rec.h)) {
    rec.y = SEA_Y; rec.group.position.y = SEA_Y;
    if (rec.skirt) { objGroup.remove(rec.skirt); rec.skirt = null; }
    if (rec.posts) { objGroup.remove(rec.posts); rec.posts = null; }
    return;
  }
  var wet = pierWet(o.type, o.i, o.j, rec.w, rec.h);
  var base = wet ? footBaseWet(o.i, o.j, rec.w, rec.h, wet) : footBase(o.i, o.j, rec.w, rec.h), low = footLow(o.i, o.j, rec.w, rec.h);
  rec.y = base; rec.group.position.y = base;
  if (rec.skirt) { objGroup.remove(rec.skirt); rec.skirt = null; }
  if (rec.posts) { objGroup.remove(rec.posts); rec.posts = null; }
  if (wet) {   // deck on pilings over the water strip instead of a solid skirt
    if (!skirtGeo) { skirtGeo = new THREE.BoxGeometry(1, 1, 1); skirtMat = new THREE.MeshLambertMaterial({ color: tcol('#8e877a') }); }
    var pm = pierPostMat || (pierPostMat = new THREE.MeshLambertMaterial({ color: tcol('#6b4a2b') })), pg = new THREE.Group(), pa, pb;
    for (pb = 0; pb <= rec.h; pb++) for (pa = 0; pa <= rec.w; pa++) {
      if (landCorner(wet, rec.w, rec.h, pa, pb)) continue;
      var px = (o.i + pa) * T, pz = (o.j + pb) * T, fl = Math.min(groundY(px, pz), base - 0.3), ph = base - fl + 0.05;
      var post = new THREE.Mesh(skirtGeo, pm); post.scale.set(0.22, ph, 0.22); post.position.set(px, base - ph / 2 - 0.05, pz);
      post.castShadow = true; pg.add(post);
    }
    objGroup.add(pg); rec.posts = pg;
    return;
  }
  if (base - low > 0.03) {
    if (!skirtGeo) { skirtGeo = new THREE.BoxGeometry(1, 1, 1); skirtMat = new THREE.MeshLambertMaterial({ color: tcol('#8e877a') }); }
    var hgt = base - low + 0.35, m = new THREE.Mesh(skirtGeo, skirtMat);
    m.scale.set(rec.w * T + 0.12, hgt, rec.h * T + 0.12); m.position.set(rec.x, base - hgt / 2 - 0.01, rec.z);
    m.castShadow = true; m.receiveShadow = true;
    objGroup.add(m); rec.skirt = m;
  }
}
// ground changed: re-seat everything that stands on it
function reseatWorld() {
  if (!objGroup) return;
  var pools_ = false;
  objRecs.forEach(function (r) {
    if (r.kind === 'building') { if (r.group) placeBuilding(r); return; }
    var y = groundY(r.x, r.z);
    if (Math.abs(y - r.y) < 1e-4) return;
    r.y = y;
    if (r.group) r.group.position.y = y; else if (r.inst) pools_ = true;
  });
  if (pools_) rebuildPools();
  rebuildLamps(); G.shDirty = true; G.poopSig = -1; G.litterSig = -1;
  if (pv.tiles) { if (pv.spec) setPreview(pv.spec); if (pv.encId) rebuildEncHighlight(); }
}
function syncObjects() {
  objDirty = false;
  var s = Z.state, arr = (s && s.objects) || [];
  var gen = ++G.objGen;
  var poolsDirty = false;
  for (var k = 0; k < arr.length; k++) {
    var o = arr[k], rec = objRecs.get(o.id);
    var rot = (o.rot | 0) & 3;
    var seaB = false, w = 1, h = 1;
    if (o.kind === 'building') {
      var bm = buildingMeta(o.type); w = bm.w || 1; h = bm.h || 1;
      if ((rot & 1) && w !== h) { var t0 = w; w = h; h = t0; }
      seaB = isSeaBuilding(o.type, o.i, o.j, w, h);
    }
    var key = o.kind + '|' + o.type + '|' + o.i + '|' + o.j + '|' + (o.rot | 0) + (seaB ? '|sea' : '');
    if (rec && rec.key === key) { rec.obj = o; rec.gen = gen; continue; }
    if (rec) { removeRec(rec); if (rec.inst) poolsDirty = true; objRecs.delete(o.id); }
    rec = { id: o.id, key: key, obj: o, kind: o.kind, type: o.type, gen: gen, group: null, inst: null, upd: null, lamp: false, sea: seaB };
    if (o.kind === 'building') {
      rec.w = w; rec.h = h;
      rec.x = (o.i + w / 2) * T; rec.z = (o.j + h / 2) * T; rec.y = 0;
      var g = makeBuildingGroup(o.type, seaB ? { sea: true } : undefined);
      enableShadows(g, true, true);
      g.position.set(rec.x, 0, rec.z); g.rotation.y = rot * PI / 2;
      objGroup.add(g); rec.group = g;
      placeBuilding(rec);
      if (g.userData && typeof g.userData.update === 'function') rec.upd = g.userData.update;
      rec.shR = Math.max(w, h) * T * 0.62; rec.shK = 0.9;
    } else {
      var sm = sceneryMeta(o.type), kd = sm.kind || 'deco';
      var jit = (kd === 'tree' || kd === 'bush' || kd === 'rock') ? 0.55 : 0;
      rec.x = (o.i + 0.5) * T + (h2(o.i * 3 + 1, o.j * 5 + 2) - 0.5) * jit;
      rec.z = (o.j + 0.5) * T + (h2(o.i * 7 + 3, o.j * 11 + 4) - 0.5) * jit;
      rec.y = groundY(rec.x, rec.z);
      var rnd = kd === 'tree' || kd === 'bush' || kd === 'rock' || kd === 'toy';
      rec.rot = rnd ? h2(o.i * 13 + 5, o.j * 17 + 9) * TAU : rot * PI / 2;
      rec.sc = rnd ? 0.9 + 0.25 * h2(o.i * 19 + 7, o.j * 23 + 1) : 1;
      rec.tint = 0.92 + 0.16 * h2(o.i * 29 + 2, o.j * 31 + 6);
      rec.shR = kd === 'tree' ? 1.5 : kd === 'bush' ? 0.8 : kd === 'rock' ? 0.8 : kd === 'shelter' ? 1.3 : kd === 'toy' ? 0.7 : 0.45;
      if (o.type === 'flower_bed' || o.type === 'ball' || o.type === 'tall_grass') rec.shR = 0;
      rec.shR *= rec.sc; rec.shK = kd === 'tree' ? 0.8 : 0.9;
      var inst = o.type === 'lamp' ? false : getInst(o.type);
      if (inst) { rec.inst = inst; poolsDirty = true; }
      else {
        var g2 = makeSceneryGroup(o.type);
        enableShadows(g2, !(o.type === 'flower_bed' || o.type === 'tall_grass'), true);
        g2.position.set(rec.x, rec.y, rec.z); g2.rotation.y = rec.rot; g2.scale.multiplyScalar(rec.sc);
        objGroup.add(g2); rec.group = g2;
        if (g2.userData && typeof g2.userData.update === 'function') rec.upd = g2.userData.update;
      }
      rec.lamp = o.type === 'lamp' || !!(rec.group && rec.group.userData && rec.group.userData.isLamp);
      if (rec.lamp) {
        if (rec.group) {
          var bb = new THREE.Box3().setFromObject(rec.group); rec.lampY = isFinite(bb.max.y) && bb.max.y > 0.5 ? bb.max.y * 0.95 : 3;
          collectLampMats(rec.group);
        } else rec.lampY = (rec.inst.geometry.boundingBox.max.y || 3) * 0.95 * rec.sc;
      }
    }
    objRecs.set(o.id, rec);
  }
  // remove stale
  var stale = [];
  objRecs.forEach(function (r, id) { if (r.gen !== gen) stale.push(id); });
  for (k = 0; k < stale.length; k++) { var r = objRecs.get(stale[k]); removeRec(r); if (r.inst) poolsDirty = true; objRecs.delete(stale[k]); }
  if (poolsDirty || stale.length || true) rebuildPools();
  // static shadows, lamps, building list
  shList.length = 0; lampList.length = 0; bldList.length = 0;
  objRecs.forEach(function (r) {
    if (r.shR > 0) shList.push(r);
    if (r.lamp) lampList.push(r);
    if (r.upd) bldList.push(r);
  });
  rebuildLamps();
  G.shDirty = true;
}
G.objGen = 0;
function rebuildPools() {
  var need = {};
  objRecs.forEach(function (r) { if (r.inst) need[r.type] = (need[r.type] || 0) + 1; });
  var type, p;
  for (type in need) {
    p = pools[type];
    if (!p || p.cap < need[type]) {
      var cap = Math.max(16, 1 << Math.ceil(Math.log2(need[type] + 1)));
      if (p) { root.remove(p.mesh); }
      var inst = getInst(type);
      var mesh = new THREE.InstancedMesh(inst.geometry, inst.material, cap);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); mesh.setColorAt(0, new THREE.Color(1, 1, 1));
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.frustumCulled = false; root.add(mesh);
      p = pools[type] = { mesh: mesh, cap: cap, count: 0 };
    }
  }
  for (type in pools) { pools[type].count = 0; }
  objRecs.forEach(function (r) {
    if (!r.inst) return;
    var p = pools[r.type], n = p.count++, a = p.mesh.instanceMatrix.array, c = Math.cos(r.rot) * r.sc, s = Math.sin(r.rot) * r.sc, b = n * 16;
    a[b] = c; a[b + 1] = 0; a[b + 2] = -s; a[b + 3] = 0; a[b + 4] = 0; a[b + 5] = r.sc; a[b + 6] = 0; a[b + 7] = 0;
    a[b + 8] = s; a[b + 9] = 0; a[b + 10] = c; a[b + 11] = 0; a[b + 12] = r.x; a[b + 13] = r.y; a[b + 14] = r.z; a[b + 15] = 1;
    var ca = p.mesh.instanceColor.array; ca[n * 3] = r.tint; ca[n * 3 + 1] = r.tint; ca[n * 3 + 2] = r.tint;
  });
  for (type in pools) {
    p = pools[type]; p.mesh.count = p.count; p.mesh.visible = p.count > 0;
    p.mesh.instanceMatrix.needsUpdate = true; p.mesh.instanceColor.needsUpdate = true;
  }
}
function writeStaticShadows() {
  G.shDirty = false;
  if (shList.length > shCap) growShadowMesh(1 << Math.ceil(Math.log2(shList.length + 1)));
  var a = shMesh.instanceMatrix.array;
  for (var k = 0; k < shList.length; k++) {
    var r = shList[k], b = k * 16, s = r.shR;
    a[b] = s; a[b + 1] = 0; a[b + 2] = 0; a[b + 3] = 0; a[b + 4] = 0; a[b + 5] = 1; a[b + 6] = 0; a[b + 7] = 0;
    a[b + 8] = 0; a[b + 9] = 0; a[b + 10] = s; a[b + 11] = 0; a[b + 12] = r.x; a[b + 13] = r.y + 0.055; a[b + 14] = r.z; a[b + 15] = 1;
  }
  shMesh.count = shList.length; shMesh.instanceMatrix.needsUpdate = true;
  G.staticShadowCount = shList.length;
}
function rebuildLamps() {
  var pos = lampPoints.geometry.attributes.position;
  if (lampList.length * 3 > pos.array.length) {
    lampPoints.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(lampList.length * 3 * 2), 3));
    pos = lampPoints.geometry.attributes.position;
  }
  var lc = 0;
  for (var k = 0; k < lampList.length; k++) { var l = lampList[k]; if (Z.Power && !Z.Power.lit(l.x, l.z)) continue; pos.array[lc * 3] = l.x; pos.array[lc * 3 + 1] = l.y + l.lampY; pos.array[lc * 3 + 2] = l.z; lc++; }   // power package: unlit lamps are skipped
  pos.needsUpdate = true; lampPoints.geometry.setDrawRange(0, lc); lampPoints.userData.lit = lc;
  lampTimer = 0;
}
var lightT = 0, lightK = 1, lightS = 1;
function updateLamps(dt) {
  var n = G.night, i;
  if (Z.Power) { lightT -= dt; if (lightT <= 0) { lightT = 0.5; lightK = Z.Power.lightFrac(); } lightS += (lightK - lightS) * Math.min(1, dt * 3); n *= lightS; }   // power package: blackout dims the night lighting
  lampPoints.visible = n > 0.03 && lampList.length > 0 && lampPoints.userData.lit !== 0;
  lampPoints.material.opacity = clamp(n * 1.1, 0, 1);
  for (i = 0; i < lampMats.length; i++) { var m = lampMats[i]; if (m.emissiveIntensity !== undefined) m.emissiveIntensity = m.userData._ei * (0.35 + 2.2 * n); }
  if (G.signMat) G.signMat.emissiveIntensity = 0.55 * n;
  lampTimer -= dt;
  if (lampTimer <= 0) {
    lampTimer = 0.4;
    for (i = 0; i < lampLights.length; i++) {
      var best = -1, bd = 1e9;
      for (var k = 0; k < lampList.length; k++) {
        var l = lampList[k], dx = l.x - view.x, dz = l.z - view.z, d = dx * dx + dz * dz;
        if (d < bd && l._u !== G.frameNo && !(Z.Power && !Z.Power.lit(l.x, l.z))) { bd = d; best = k; }
      }
      var pl = lampLights[i];
      if (best >= 0 && n > 0.03 && bd < 70 * 70) {
        var lb = lampList[best]; lb._u = G.frameNo;
        pl.position.set(lb.x, lb.y + lb.lampY, lb.z); pl.userData.target = 1.5 * n;
      } else pl.userData.target = 0;
    }
  }
  for (i = 0; i < lampLights.length; i++) { var p = lampLights[i]; p.intensity += ((p.userData.target || 0) - p.intensity) * Math.min(1, dt * 6); }
}

/* ----------------------------------------------------------- entity system */
var ents = { animal: new Map(), guest: new Map(), staff: new Map() };
var entGroup, entShMesh, entShCap = 0, bubbleList = [], MAXB = 12;
var impG, impH, impA, visList = [], MESH_BUDGET = 2400, IMPOSTORS_ON = false;
var IMP_CLS = ['quad', 'biped', 'tall', 'aero'];
var IMP_MAP = {
  brachiosaurus: 'tall', diplodocus: 'tall',
  dryosaurus: 'biped', compsognathus: 'biped', leaellynasaura: 'biped', gallimimus: 'biped',
  pachycephalosaurus: 'biped', therizinosaurus: 'biped', velociraptor: 'biped',
  dilophosaurus: 'biped', cryolophosaurus: 'biped', baryonyx: 'biped',
  carnotaurus: 'biped', spinosaurus: 'biped', tyrannosaurus: 'biped',
  dimorphodon: 'aero', rhamphorhynchus: 'aero', pteranodon: 'aero', quetzalcoatlus: 'aero',
  seagull: 'aero', heron: 'aero',
  ichthyosaurus: 'aero', archelon: 'aero', elasmosaurus: 'aero', liopleurodon: 'aero',
  mosasaurus: 'aero', seal: 'aero', dolphin: 'aero', fish_shoal: 'aero'
};
function animalImpCls(sp) { return IMP_MAP[sp] || 'quad'; }
var KIND_ARR = { animal: 'animals', guest: 'guests', staff: 'staff' };
function mkImp(geo, mat, cap) {
  var im = new THREE.InstancedMesh(geo, mat, cap);
  im.setColorAt(0, new THREE.Color(1, 1, 1));
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.frustumCulled = false;
  im.castShadow = true; im.receiveShadow = true; im.count = 0; root.add(im); return im;
}
function addPartGeo(mb, geo, sx, sy, sz, px, py, pz, rx, col, ry, rz) {
  var m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(rx || 0, ry || 0, rz || 0);
  q.setFromEuler(e); m.compose(new THREE.Vector3(px, py, pz), q, new THREE.Vector3(sx, sy, sz));
  mb.addSmoothGeo(geo, m, col);
}
function buildGuestImpostorGeo() {
  var mbB = new MB(), mbH = new MB();
  var legC = [0.58, 0.58, 0.62], shoeC = [0.32, 0.32, 0.36], torsoC = [1, 1, 1], neckC = [0.92, 0.84, 0.78];
  var sph = new THREE.SphereGeometry(1, 10, 7), cyl = new THREE.CylinderGeometry(1, 1, 1, 10);
  var legCyl = new THREE.CylinderGeometry(0.085, 0.062, 0.74, 8), torCyl = new THREE.CylinderGeometry(0.21, 0.17, 0.56, 10);
  var armCyl = new THREE.CylinderGeometry(0.056, 0.04, 0.54, 8), neckCyl = new THREE.CylinderGeometry(0.056, 0.068, 0.12, 8);
  addPartGeo(mbB, sph, 0.075, 0.048, 0.125, 0.10, 0.048, 0.04, 0, shoeC);
  addPartGeo(mbB, sph, 0.075, 0.048, 0.125, -0.10, 0.048, 0.04, 0, shoeC);
  addPartGeo(mbB, legCyl, 1, 1, 1, 0.10, 0.41, 0, 0, legC);
  addPartGeo(mbB, legCyl, 1, 1, 1, -0.10, 0.41, 0, 0, legC);
  addPartGeo(mbB, sph, 0.21, 0.12, 0.14, 0, 0.78, 0, 0, [0.65, 0.65, 0.68]);
  addPartGeo(mbB, torCyl, 1.05, 1.0, 0.66, 0, 1.08, 0, 0, torsoC);
  addPartGeo(mbB, sph, 0.25, 0.10, 0.14, 0, 1.34, 0, 0, torsoC);
  addPartGeo(mbB, armCyl, 1, 1, 1, 0.26, 1.08, 0, 0, [0.95, 0.95, 0.95]);
  addPartGeo(mbB, armCyl, 1, 1, 1, -0.26, 1.08, 0, 0, [0.95, 0.95, 0.95]);
  addPartGeo(mbB, neckCyl, 1, 1, 1, 0, 1.43, 0, 0, neckC);
  var hairGeo = new THREE.SphereGeometry(0.174, 10, 6, 0, TAU, 0, PI * 0.56);
  addPartGeo(mbH, sph, 0.158, 0.172, 0.16, 0, 1.59, 0, 0, [0.92, 0.74, 0.58]);
  addPartGeo(mbH, hairGeo, 1, 1, 1, 0, 1.61, -0.01, 0, [0.35, 0.25, 0.18]);
  return { body: mbB.geometry(), head: mbH.geometry() };
}
function buildAnimalImpostorGeo(cls) {
  var mb = new MB();
  var sph = new THREE.SphereGeometry(1, 9, 6);
  if (cls === 'biped') {
    var bLeg = new THREE.CylinderGeometry(0.058, 0.036, 0.36, 6);
    var bNeck = new THREE.CylinderGeometry(0.075, 0.12, 0.32, 7);
    var bTailA = new THREE.CylinderGeometry(0.068, 0.13, 0.38, 7), bTailB = new THREE.CylinderGeometry(0.014, 0.065, 0.36, 6);
    var bArm = new THREE.CylinderGeometry(0.030, 0.020, 0.18, 5);
    addPartGeo(mb, sph, 0.20, 0.22, 0.30, 0, 0.58, 0.02, 0, [1, 1, 1]);
    addPartGeo(mb, sph, 0.17, 0.19, 0.18, 0, 0.61, 0.18, 0, [0.96, 0.96, 0.96]);
    addPartGeo(mb, sph, 0.19, 0.20, 0.18, 0, 0.56, -0.14, 0, [0.94, 0.94, 0.94]);
    addPartGeo(mb, bNeck, 1, 1, 1, 0, 0.76, 0.27, 0.42, [0.96, 0.96, 0.96]);
    addPartGeo(mb, sph, 0.10, 0.11, 0.16, 0, 0.92, 0.37, 0, [0.95, 0.95, 0.95]);
    addPartGeo(mb, sph, 0.07, 0.075, 0.13, 0, 0.89, 0.49, 0, [0.92, 0.92, 0.92]);
    addPartGeo(mb, sph, 0.095, 0.16, 0.12, 0.14, 0.43, -0.04, -0.25, [0.88, 0.88, 0.88]);
    addPartGeo(mb, sph, 0.095, 0.16, 0.12, -0.14, 0.43, -0.04, -0.25, [0.88, 0.88, 0.88]);
    addPartGeo(mb, bLeg, 1, 1, 1, 0.14, 0.19, -0.06, 0.18, [0.82, 0.82, 0.82]);
    addPartGeo(mb, bLeg, 1, 1, 1, -0.14, 0.19, -0.06, 0.18, [0.82, 0.82, 0.82]);
    addPartGeo(mb, sph, 0.07, 0.035, 0.11, 0.14, 0.035, 0.02, 0, [0.78, 0.78, 0.78]);
    addPartGeo(mb, sph, 0.07, 0.035, 0.11, -0.14, 0.035, 0.02, 0, [0.78, 0.78, 0.78]);
    addPartGeo(mb, bArm, 1, 1, 1, 0.13, 0.50, 0.20, 0.75, [0.86, 0.86, 0.86]);
    addPartGeo(mb, bArm, 1, 1, 1, -0.13, 0.50, 0.20, 0.75, [0.86, 0.86, 0.86]);
    addPartGeo(mb, bTailA, 1, 1, 1, 0, 0.57, -0.34, -1.50, [0.90, 0.90, 0.90]);
    addPartGeo(mb, bTailB, 1, 1, 1, 0, 0.59, -0.64, -1.54, [0.86, 0.86, 0.86]);
    return mb.geometry();
  }
  if (cls === 'tall') {
    var tLeg = new THREE.CylinderGeometry(0.052, 0.034, 0.38, 6);
    var tNeckA = new THREE.CylinderGeometry(0.075, 0.115, 0.32, 7), tNeckB = new THREE.CylinderGeometry(0.048, 0.075, 0.34, 7);
    var tTail = new THREE.CylinderGeometry(0.015, 0.065, 0.40, 6);
    addPartGeo(mb, sph, 0.20, 0.16, 0.28, 0, 0.38, -0.02, 0, [1, 1, 1]);
    addPartGeo(mb, sph, 0.18, 0.15, 0.16, 0, 0.40, 0.14, 0, [0.96, 0.96, 0.96]);
    addPartGeo(mb, tLeg, 1, 1, 1, 0.12, 0.19, 0.14, 0, [0.84, 0.84, 0.84]);
    addPartGeo(mb, tLeg, 1, 1, 1, -0.12, 0.19, 0.14, 0, [0.84, 0.84, 0.84]);
    addPartGeo(mb, tLeg, 1, 1, 1, 0.12, 0.19, -0.18, 0, [0.84, 0.84, 0.84]);
    addPartGeo(mb, tLeg, 1, 1, 1, -0.12, 0.19, -0.18, 0, [0.84, 0.84, 0.84]);
    addPartGeo(mb, tNeckA, 1, 1, 1, 0, 0.55, 0.22, 0.28, [0.96, 0.96, 0.96]);
    addPartGeo(mb, tNeckB, 1, 1, 1, 0, 0.81, 0.28, 0.12, [0.95, 0.95, 0.95]);
    addPartGeo(mb, sph, 0.075, 0.068, 0.11, 0, 0.96, 0.33, 0, [0.94, 0.94, 0.94]);
    addPartGeo(mb, sph, 0.048, 0.045, 0.08, 0, 0.94, 0.42, 0, [0.91, 0.91, 0.91]);
    addPartGeo(mb, tTail, 1, 1, 1, 0, 0.34, -0.36, -1.25, [0.88, 0.88, 0.88]);
    return mb.geometry();
  }
  if (cls === 'aero') {
    var aNeck = new THREE.CylinderGeometry(0.055, 0.085, 0.22, 7), aBeak = new THREE.CylinderGeometry(0.012, 0.045, 0.16, 6);
    var aTail = new THREE.CylinderGeometry(0.02, 0.07, 0.34, 6), aLeg = new THREE.CylinderGeometry(0.032, 0.020, 0.20, 5);
    addPartGeo(mb, sph, 0.16, 0.14, 0.34, 0, 0.52, 0, 0, [1, 1, 1]);
    addPartGeo(mb, aNeck, 1, 1, 1, 0, 0.57, 0.28, 1.25, [0.96, 0.96, 0.96]);
    addPartGeo(mb, sph, 0.075, 0.07, 0.11, 0, 0.60, 0.40, 0, [0.95, 0.95, 0.95]);
    addPartGeo(mb, aBeak, 1, 1, 1, 0, 0.59, 0.52, 1.57, [0.92, 0.92, 0.92]);
    addPartGeo(mb, aTail, 1, 1, 1, 0, 0.50, -0.36, -1.52, [0.88, 0.88, 0.88]);
    addPartGeo(mb, sph, 0.14, 0.022, 0.09, 0, 0.50, -0.50, 0, [0.86, 0.86, 0.86]);
    addPartGeo(mb, sph, 0.25, 0.032, 0.14, 0.28, 0.55, 0.03, 0, [0.94, 0.94, 0.94], -0.18, 0.10);
    addPartGeo(mb, sph, 0.25, 0.032, 0.14, -0.28, 0.55, 0.03, 0, [0.94, 0.94, 0.94], 0.18, -0.10);
    addPartGeo(mb, sph, 0.22, 0.022, 0.09, 0.54, 0.58, -0.06, 0, [0.88, 0.88, 0.88], -0.30, 0.16);
    addPartGeo(mb, sph, 0.22, 0.022, 0.09, -0.54, 0.58, -0.06, 0, [0.88, 0.88, 0.88], 0.30, -0.16);
    addPartGeo(mb, aLeg, 1, 1, 1, 0.08, 0.40, -0.18, -0.75, [0.82, 0.82, 0.82]);
    addPartGeo(mb, aLeg, 1, 1, 1, -0.08, 0.40, -0.18, -0.75, [0.82, 0.82, 0.82]);
    return mb.geometry();
  }
  var legCyl = new THREE.CylinderGeometry(0.068, 0.044, 0.48, 7);
  var neckCyl = new THREE.CylinderGeometry(0.10, 0.16, 0.34, 7), tailCyl = new THREE.CylinderGeometry(0.02, 0.075, 0.42, 6);
  addPartGeo(mb, sph, 0.25, 0.24, 0.38, 0, 0.56, -0.02, 0, [1, 1, 1]);
  addPartGeo(mb, sph, 0.22, 0.22, 0.20, 0, 0.58, 0.18, 0, [0.96, 0.96, 0.96]);
  addPartGeo(mb, sph, 0.22, 0.22, 0.20, 0, 0.53, -0.22, 0, [0.95, 0.95, 0.95]);
  addPartGeo(mb, neckCyl, 1, 1, 1, 0, 0.72, 0.31, 0.65, [0.96, 0.96, 0.96]);
  addPartGeo(mb, sph, 0.12, 0.12, 0.16, 0, 0.87, 0.43, 0, [0.95, 0.95, 0.95]);
  addPartGeo(mb, sph, 0.08, 0.08, 0.11, 0, 0.83, 0.54, 0, [0.92, 0.92, 0.92]);
  addPartGeo(mb, legCyl, 1, 1, 1, 0.14, 0.24, 0.18, 0, [0.84, 0.84, 0.84]);
  addPartGeo(mb, legCyl, 1, 1, 1, -0.14, 0.24, 0.18, 0, [0.84, 0.84, 0.84]);
  addPartGeo(mb, legCyl, 1, 1, 1, 0.14, 0.24, -0.22, 0, [0.84, 0.84, 0.84]);
  addPartGeo(mb, legCyl, 1, 1, 1, -0.14, 0.24, -0.22, 0, [0.84, 0.84, 0.84]);
  addPartGeo(mb, tailCyl, 1, 1, 1, 0, 0.52, -0.46, -1.05, [0.88, 0.88, 0.88]);
  return mb.geometry();
}
function buildEntitySystem() {
  entGroup = new THREE.Group(); root.add(entGroup);
  entShCap = 800;
  entShMesh = new THREE.InstancedMesh(G.shGeo, MAT.shadow, entShCap);
  entShMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); entShMesh.frustumCulled = false; entShMesh.renderOrder = 1; entShMesh.count = 0;
  root.add(entShMesh);
  // sculpted organic silhouettes for distant impostors (only used if enabled)
  var gGeo = buildGuestImpostorGeo(), aMat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
  impG = mkImp(gGeo.body, new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true }), 600);
  impH = mkImp(gGeo.head, new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true }), 600);
  impA = {};
  for (var ci = 0; ci < IMP_CLS.length; ci++) impA[IMP_CLS[ci]] = mkImp(buildAnimalImpostorGeo(IMP_CLS[ci]), aMat, 300);
}
function traitSig(tr) { return (tr && tr.length) ? tr.slice().sort().join(',') : ''; }
function makeVis(kind, e) {
  var v = null;
  try {
    var m = M();
    if (kind === 'animal' && m.createAnimal) v = m.createAnimal(e.species, { baby: !!e.baby, sex: e.sex, traits: e.traits, seed: e.id });   // traits/seed: donor-gene looks (32-models-mods.js)
    else if (kind === 'guest' && m.createGuest) v = m.createGuest(e.seed | 0);
    else if (kind === 'staff' && m.createStaff) v = m.createStaff(e.type);
  } catch (err) { v = null; }
  if (!v || !v.group || !v.group.isObject3D) {
    v = kind === 'animal' ? fallbackAnimal(e.species, { baby: e.baby }) : kind === 'guest' ? fallbackGuest(e.seed | 0) : fallbackStaff(e.type);
  }
  return v;
}
var _shBox = new THREE.Box3();
function addEnt(kind, e) {
  var v = makeVis(kind, e);
  var am = kind === 'animal' ? findIn(D.animals, e.species) : null;
  var ht = (isFin(v.height) && v.height > 0) ? v.height : (kind === 'animal' ? Math.max(0.5, ((am && am.size) || 1) * 1.2) : 1.7);
  var rad = kind === 'animal' ? clamp(0.35 + ((am && am.length) || 2) * 0.13, 0.5, 3.1) * (e.baby ? 0.6 : 1) : kind === 'guest' ? 0.38 : 0.42;
  var shW = rad, shL = rad, shZ = 0;
  if (kind === 'animal') {
    _shBox.setFromObject(v.group);
    if (!_shBox.isEmpty() && isFin(_shBox.min.x) && isFin(_shBox.max.x) && isFin(_shBox.min.z) && isFin(_shBox.max.z)) {
      var bw = _shBox.max.x - _shBox.min.x, bl = _shBox.max.z - _shBox.min.z;
      shW = clamp(bw * 0.44, 0.35, 2.0);
      shL = clamp(bl * 0.40, 0.42, 5.2);
      if (shW > Math.max(1.4, shL * 0.95)) shW = Math.max(1.4, shL * 0.95);
      shZ = clamp((_shBox.min.z + _shBox.max.z) * 0.15, -0.9, 0.9);
    }
  }
  var mc = 0; v.group.traverse(function (o) { if (o.isMesh) mc++; });
  var colSeed = kind === 'animal' ? hash32(String(e.species)) : kind === 'guest' ? (e.seed | 0) * 2654435761 : hash32(String(e.type));
  var c = new THREE.Color().setHSL((((colSeed >>> 0) % 360) / 360), kind === 'animal' ? 0.32 : 0.55, kind === 'animal' ? 0.46 : 0.5);
  if (kind === 'animal') { var ac = avgColour(v.group); if (ac) c = ac; }
  var rec = { kind: kind, id: e.id, ent: e, vis: v, group: v.group, h: fin(e.heading, 0), baby: !!e.baby, traitSig: kind === 'animal' ? traitSig(e.traits) : '', acc: 0, phase: (e.id | 0) % 3, ht: ht, rad: rad, shW: shW, shL: shL, shZ: shZ, impCls: kind === 'animal' ? animalImpCls(e.species) : null, isSea: !!(am && am.realm === 'sea'), bad: false, fresh: true, stamp: 0, thought: null, cat: 'happy', mc: Math.max(1, mc), sz: (am && am.size) || 1, len: (am && am.length) || 0, col: c, imp: false, d2: 0, gy: 0 };
  enableShadows(v.group, true, true);
  v.group.position.set(fin(e.x, 0), 0, fin(e.z, 0));
  entGroup.add(v.group);
  ents[kind].set(e.id, rec);
  return rec;
}
function avgColour(g) {
  var best = null, bc = 0;
  g.traverse(function (o) { if (o.isMesh && o.geometry && o.geometry.attributes.position && o.geometry.attributes.position.count > bc) { bc = o.geometry.attributes.position.count; best = o; } });
  if (!best) return null;
  var ca = best.geometry.attributes.color, r = 1, gg = 1, b = 1;
  if (ca) {
    var n = ca.count, step = Math.max(1, (n / 64) | 0), sr = 0, sg = 0, sb = 0, k = 0;
    for (var i = 0; i < n; i += step) { sr += ca.getX(i); sg += ca.getY(i); sb += ca.getZ(i); k++; }
    if (!k) return null;
    r = sr / k; gg = sg / k; b = sb / k;
  }
  var mc = best.material && best.material.color;
  if (mc) { r *= mc.r; gg *= mc.g; b *= mc.b; }
  if (!isFin(r) || !isFin(gg) || !isFin(b)) return null;
  return new THREE.Color(r, gg, b);
}
function hash32(str) { var h = 0; for (var k = 0; k < str.length; k++) h = (Math.imul(h, 31) + str.charCodeAt(k)) | 0; return h; }
function removeEnt(kind, id) {
  var m = ents[kind], r = m.get(id);
  if (r) { entGroup.remove(r.group); m.delete(id); }
}
function clearEnts() { ['animal', 'guest', 'staff'].forEach(function (k) { ents[k].forEach(function (r) { entGroup.remove(r.group); }); ents[k].clear(); }); }

var _sph = new THREE.Sphere(), _fr = new THREE.Frustum(), _vp = new THREE.Matrix4();
var FAR = { animal: 340, guest: 200, staff: 240 }, UPD_FAR = { animal: 130, guest: 85, staff: 95 };
function cmpFar(a, b) { return b.score - a.score; }
function updateEntities(dt, dtGame) {
  var s = Z.state; if (!s) return;
  var cx = camera.position.x, cy = camera.position.y, cz = camera.position.z, sa = entShMesh.instanceMatrix.array;
  var kinds = ['animal', 'guest', 'staff'], ki, k, rec, e;
  bubbleList.length = 0; visList.length = 0;
  var totalMc = 0;
  // pass 1: reconcile, cull, place
  for (ki = 0; ki < 3; ki++) {
    var kind = kinds[ki], arr = s[KIND_ARR[kind]] || [], map = ents[kind], far2 = FAR[kind] * FAR[kind];
    if (kind === 'animal' && Z.SafariWorld) arr = Z.SafariWorld.animals(arr);   // safari package: wild visitors are drawn through the same path
    for (k = 0; k < arr.length; k++) {
      e = arr[k]; rec = map.get(e.id);
      if (!rec) rec = addEnt(kind, e);
      else {
        rec.ent = e;
        if (kind === 'animal' && (!!e.baby !== rec.baby || traitSig(e.traits) !== rec.traitSig)) { entGroup.remove(rec.group); map.delete(e.id); rec = addEnt(kind, e); }
      }
      rec.stamp = G.frameNo;
      if (kind === 'guest' && e.state === 'resort_sleep') { rec.vis_ = false; rec.imp = false; rec.group.visible = false; continue; }
      var x = fin(e.x, 0), z = fin(e.z, 0), ey = fin(e.y, 0);
      var dx = x - cx, dz = z - cz, d2 = dx * dx + dz * dz + cy * cy;
      var vis = isFin(d2) && d2 < far2;
      if (vis && SV.blend > 0.4 && dx * dx + dz * dz < 0.9) vis = false; // street view: never draw a body around the camera
      var hasAbsY = typeof e.absY === 'number' && isFin(e.absY);
      if (vis) { _sph.center.set(x, (hasAbsY ? e.absY : groundY(x, z) + ey) + rec.ht * 0.5, z); _sph.radius = Math.max(rec.ht * 0.8 + 1.2, rec.vis.cullR || 0); vis = _fr.intersectsSphere(_sph); }   // e.y: altitude / depth offset (creatures package); cullR: wing span etc.
      rec.vis_ = vis; rec.imp = false;
      if (!vis) { rec.group.visible = false; continue; }
      rec.d2 = d2;
      var gy, eyOff = e.y || 0;
      var wl = waterLvlAt(x, z);
      if (hasAbsY) { gy = e.absY; rec.gy = e.absY; rec.gy0 = groundY(x, z); }
      else {
        if (e.state === 'swim') gy = wl > -50 ? wl : groundY(x, z) + WATER_Y;
        else {
          var ti = (x / T) | 0, tj = (z / T) | 0, bdy = null;
          gy = groundY(x, z) + ((ti >= 0 && tj >= 0 && ti < N && tj < N && s.path && s.path[ti + tj * N]) ? PY : 0);
          if (Z.MoatsWorld) { bdy = Z.MoatsWorld.deckY(x, z); if (bdy !== null) gy = bdy; }
          if (bdy === null && wl > -50 && eyOff < 0 && (e.wb === undefined || e.wb === null || e.wb === false)) {
            gy = Math.max(groundY(x, z), wl + eyOff);
            eyOff = 0;
          }
        }
        if (Z.BoatsWorld) { var pdy = Z.BoatsWorld.deckY(x, z); if (pdy !== null) gy = pdy; }   // boats package: floating pontoons
        if (Z.RealmsWorld) { var rdy = Z.RealmsWorld.deckY(x, z); if (rdy !== null && e.state !== 'swim' && e.wb === undefined) gy = rdy; }   // realms package: piers carry guests and staff
        if (e.wb !== undefined && e.wb !== null && e.wb !== false) gy = e.wb;   // realms package: sea animals hang from the water surface of their tank or pen
        rec.gy = gy + eyOff; rec.gy0 = gy;
      }
      rec.wl = wl;
      if (kind === 'animal' && e.wb !== undefined && e.wb !== null && e.wb !== false && Z.RealmsWorld) {   // realms package: sea animals pass over acrylic tunnels, not through them
        var tct = Z.RealmsWorld.tunnelTop(x, z), tgt = tct === null ? -6 : tct + 0.55; rec.tcl = rec.tcl === undefined ? tgt : rec.tcl + (tgt - rec.tcl) * 0.14;
        if (rec.tcl > -5 && rec.gy < rec.tcl) rec.gy = rec.tcl;
      }
      rec.score = kind === 'animal' ? d2 * 0.15 : d2;
      visList.push(rec); totalMc += rec.mc;
    }
    if (map.size > arr.length || (G.frameNo % 30) === 0) {
      var stale = null;
      map.forEach(function (r, id) { if (r.stamp !== G.frameNo) (stale || (stale = [])).push(id); });
      if (stale) for (var q = 0; q < stale.length; q++) removeEnt(kind, stale[q]);
    }
  }
  // pass 2: budget governor - farthest entities become sculpted impostors (only if IMPOSTORS_ON && beyond close threshold)
  var nG = 0, nA = { quad: 0, biped: 0, tall: 0, aero: 0 }, nATot = 0, n = visList.length;
  if (IMPOSTORS_ON && totalMc > MESH_BUDGET) {
    visList.sort(cmpFar);
    for (k = 0; k < n && totalMc > MESH_BUDGET; k++) {
      var vr = visList[k];
      if (vr.d2 < (vr.kind === 'animal' ? 140 * 140 : 85 * 85)) continue;
      vr.imp = true; totalMc -= vr.mc - 0.02;
    }
  }
  // pass 3: animate real ones, write impostors/shadows
  var nsh = 0, ga = impG.instanceMatrix.array, gc = impG.instanceColor.array, ha = impH.instanceMatrix.array;
  for (k = 0; k < n; k++) {
    rec = visList[k]; e = rec.ent; var g = rec.group, x2 = fin(e.x, 0), z2 = fin(e.z, 0), gy2 = fin(rec.gy, 0);
    if (!isFin(rec.h)) rec.h = 0;
    if (e.state === 'fight') {
      if (dtGame > 0) rec.h = wrapPI(rec.h + dtGame * 14);
      gy2 += Math.abs(Math.sin(G.t * 16 + (e.id | 0))) * (0.28 + rec.sz * 0.12);
    } else if (dtGame > 0) { var dh = wrapPI(fin(e.heading, rec.h) - rec.h); rec.h += dh * Math.min(1, dtGame * 9); }
    var c = Math.cos(rec.h), sn = Math.sin(rec.h);
    if (rec.imp) {
      g.visible = false;
      var b;
      if (rec.kind === 'animal') {
        var cls = rec.impCls || 'quad', cntA = nA[cls];
        if (cntA < 300) {
          var imA = impA[cls], aa = imA.instanceMatrix.array, ac = imA.instanceColor.array;
          b = cntA * 16; var sz = rec.sz * (e.baby ? 0.55 : 1), w = sz * 0.85 + 0.2;
          var hh = (cls === 'aero' && rec.isSea) ? Math.max(rec.ht, sz * 0.45 + 0.15) : Math.max(rec.ht, sz * 0.85 + 0.15);
          var l = (rec.len ? rec.len * (e.baby ? 0.55 : 1) * 0.95 : sz * 1.25) + 0.3;
          aa[b] = c * w; aa[b + 1] = 0; aa[b + 2] = -sn * w; aa[b + 3] = 0; aa[b + 4] = 0; aa[b + 5] = hh; aa[b + 6] = 0; aa[b + 7] = 0;
          aa[b + 8] = sn * l; aa[b + 9] = 0; aa[b + 10] = c * l; aa[b + 11] = 0; aa[b + 12] = x2; aa[b + 13] = gy2; aa[b + 14] = z2; aa[b + 15] = 1;
          ac[cntA * 3] = rec.col.r; ac[cntA * 3 + 1] = rec.col.g; ac[cntA * 3 + 2] = rec.col.b;
          nA[cls] = cntA + 1; nATot++;
        }
      } else if (nG < 600) {
        var hs = rec.ht / 1.75; b = nG * 16;
        ga[b] = c * hs; ga[b + 1] = 0; ga[b + 2] = -sn * hs; ga[b + 3] = 0; ga[b + 4] = 0; ga[b + 5] = hs; ga[b + 6] = 0; ga[b + 7] = 0;
        ga[b + 8] = sn * hs; ga[b + 9] = 0; ga[b + 10] = c * hs; ga[b + 11] = 0; ga[b + 12] = x2; ga[b + 13] = gy2; ga[b + 14] = z2; ga[b + 15] = 1;
        for (var hi = 0; hi < 16; hi++) ha[b + hi] = ga[b + hi];
        gc[nG * 3] = rec.col.r; gc[nG * 3 + 1] = rec.col.g; gc[nG * 3 + 2] = rec.col.b; nG++;
      }
    } else {
      g.visible = true;
      g.position.set(x2, gy2, z2); g.rotation.y = rec.h;
      g.rotation.z = e.state === 'fight' ? Math.sin(G.t * 20 + (e.id | 0) * 1.7) * 0.35 : 0;
      if (!rec.bad && (dtGame > 0 || rec.fresh)) {
        var step = dtGame;
        if (rec.fresh) { step = 0.016; rec.fresh = false; }
        else if (rec.d2 > UPD_FAR[rec.kind] * UPD_FAR[rec.kind] && ((G.frameNo + rec.phase) % 3)) { rec.acc += step; step = -1; }
        if (step >= 0) {
          var tt = Math.min(0.3, step + rec.acc); rec.acc = 0;
          try { rec.vis.update && rec.vis.update(tt, e); } catch (err) { rec.bad = true; if (window.console) console.warn('Z.World: model update failed', rec.kind, err); }
        }
      }
      if (rec.kind === 'guest' && e.thoughtT > 0 && e.thought && rec.d2 < 2300 && bubbleList.length < MAXB) bubbleList.push(rec);
    }
    if (nsh < entShCap) {
      var altK = rec.kind === 'animal' ? Math.max(0.45, 1 - Math.max(0, (e.flyAlt || 0) + (e.y || 0)) * 0.05) : 1;
      var sw = rec.shW * altK, sl = rec.shL * altK, bs = nsh * 16;
      var sc = rec.kind === 'animal' ? c : 1, ss = rec.kind === 'animal' ? sn : 0;
      var sxOff = rec.kind === 'animal' ? ss * rec.shZ * altK : 0;
      var szOff = rec.kind === 'animal' ? sc * rec.shZ * altK : 0;
      sa[bs] = sc * sw; sa[bs + 1] = 0; sa[bs + 2] = -ss * sw; sa[bs + 3] = 0; sa[bs + 4] = 0; sa[bs + 5] = 1; sa[bs + 6] = 0; sa[bs + 7] = 0;
      sa[bs + 8] = ss * sl; sa[bs + 9] = 0; sa[bs + 10] = sc * sl; sa[bs + 11] = 0; sa[bs + 12] = x2 + sxOff; sa[bs + 13] = Math.max(rec.gy0, rec.wl) + 0.06; sa[bs + 14] = z2 + szOff; sa[bs + 15] = 1;
      nsh++;
    }
  }
  entShMesh.count = nsh; entShMesh.instanceMatrix.needsUpdate = true;
  impG.count = nG; impH.count = nG;
  impG.instanceMatrix.needsUpdate = true; impH.instanceMatrix.needsUpdate = true;
  impG.instanceColor.needsUpdate = true;
  for (var ci = 0; ci < IMP_CLS.length; ci++) {
    var ck = IMP_CLS[ci], imC = impA[ck];
    imC.count = nA[ck];
    if (nA[ck] > 0) { imC.instanceMatrix.needsUpdate = true; imC.instanceColor.needsUpdate = true; }
  }
  G.entStats = { visible: n, impostors: nG + nATot, meshes: Math.round(totalMc) };
}
var STOPPED_RIDES = { carousel: 1, ferris_wheel: 1, wooden_coaster: 1, loop_coaster: 1, mine_coaster: 1, log_flume: 1 };
function updateBuildings(dtGame) {
  var t = G.t;
  var parkOpen = !(Z.Sim && Z.Sim.isOpenNow) || Z.Sim.isOpenNow();
  for (var k = 0; k < bldList.length; k++) {
    var r = bldList[k], dx = r.x - view.x, dz = r.z - view.z;
    if (dx * dx + dz * dz > 130 * 130 && (G.frameNo & 7)) continue;
    var o = r.obj;
    if (o && STOPPED_RIDES[r.type] && (o.off || o.broken || o.paused || !parkOpen)) continue;
    if (r.group && r.group.userData) r.group.userData.obj = o;
    try { r.upd.call(r.group.userData, dtGame, t, r.group, o); } catch (e) { r.upd = null; }
  }
}
function entityRec(kind, id) { var m = ents[kind]; return m ? m.get(id) : null; }

/* --------------------------------------------- overlays: bubbles, floaters */
var EMOJI = { happy: '😊', hungry: '🍔', thirsty: '🥤', toilet: '🚻', bored: '😐', tired: '😴', dirty: '🗑️', animalsUnhappy: '😟', enclosureCrowded: '😟', expensive: '💸', cheap: '👍', crowded: '👥', escaped: '❗', baby: '🍼', greatExhibit: '🤩', cantSee: '🙈', noBench: '🪑', leaving: '👋', coaster: '🎢', arcade: '🎯', candyFloss: '🍭' };
var BUB = {}, EMO = {}, bubSprites = [], floaters = [], emotes = [], thoughtCache = {};
var thoughtIdx = null;
function mkSpriteMat(canvas) {
  var t = texFrom(canvas, false);
  return new THREE.SpriteMaterial({ map: t, transparent: true, depthTest: false, depthWrite: false, fog: false });
}
function drawBubble(emoji, tint) {
  var c = mkCanvas(128, 128), x = c.getContext('2d');
  x.shadowColor = 'rgba(0,0,0,0.35)'; x.shadowBlur = 6; x.shadowOffsetY = 2;
  x.fillStyle = '#ffffff'; x.strokeStyle = tint || '#555'; x.lineWidth = 4;
  x.beginPath();
  var l = 10, t = 8, r = 118, b = 92, rad = 24;
  x.moveTo(l + rad, t); x.arcTo(r, t, r, b, rad); x.arcTo(r, b, l, b, rad);
  x.lineTo(76, b); x.lineTo(64, 116); x.lineTo(52, b);
  x.arcTo(l, b, l, t, rad); x.arcTo(l, t, r, t, rad); x.closePath();
  x.fill(); x.shadowColor = 'transparent'; x.stroke();
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = '58px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
  x.fillStyle = '#222'; x.fillText(emoji, 64, 52);
  return c;
}
function drawEmote(kind) {
  var c = mkCanvas(96, 96), x = c.getContext('2d');
  x.textAlign = 'center'; x.textBaseline = 'middle';
  if (kind === 'heart') {
    x.font = '70px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'; x.fillText('❤️', 48, 52);
    x.fillStyle = '#e8365d'; // vector fallback underlay
  } else if (kind === 'bite' || kind === 'egg') {
    x.font = '70px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'; x.fillStyle = '#fff'; x.fillText(kind === 'bite' ? '🦷' : '🥚', 48, 52);
    if (kind === 'bite') { x.strokeStyle = '#e63a2e'; x.lineWidth = 6; x.beginPath(); x.arc(48, 48, 40, 0, TAU); x.stroke(); }
  } else if (kind === 'fight') {
    x.beginPath();
    for (var k = 0; k < 16; k++) {
      var ang = k * TAU / 16, r = (k & 1) ? 44 : 26;
      var px = 48 + Math.cos(ang) * r, py = 48 + Math.sin(ang) * r;
      if (k === 0) x.moveTo(px, py); else x.lineTo(px, py);
    }
    x.closePath();
    x.fillStyle = '#ffd52e'; x.fill();
    x.lineWidth = 5; x.strokeStyle = '#e63a2e'; x.stroke();
    x.font = '48px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    x.fillText('💥', 48, 50);
  } else {
    x.fillStyle = '#e63a2e'; x.strokeStyle = '#fff'; x.lineWidth = 5;
    x.beginPath(); x.arc(48, 48, 36, 0, TAU); x.fill(); x.stroke();
    x.fillStyle = '#fff'; x.font = 'bold 60px Arial, sans-serif'; x.fillText('!', 48, 52);
  }
  return c;
}
function drawMoney(c, text, good) {
  var x = c.getContext('2d'); x.clearRect(0, 0, c.width, c.height);
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = 'bold 44px "Trebuchet MS", Arial, sans-serif';
  x.lineWidth = 8; x.strokeStyle = 'rgba(0,0,0,0.65)'; x.lineJoin = 'round'; x.strokeText(text, c.width / 2, c.height / 2 + 2);
  x.fillStyle = good ? '#7dff8a' : '#ff7a6a'; x.fillText(text, c.width / 2, c.height / 2 + 2);
}
function drawText(c, text, color) {
  var x = c.getContext('2d'); x.clearRect(0, 0, c.width, c.height);
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = 'bold 36px "Trebuchet MS", Arial, sans-serif';
  x.lineWidth = 8; x.strokeStyle = 'rgba(0,0,0,0.72)'; x.lineJoin = 'round';
  x.strokeText(text, c.width / 2, c.height / 2 + 2, c.width - 16);
  x.fillStyle = color || '#ffd86b';
  x.fillText(text, c.width / 2, c.height / 2 + 2, c.width - 16);
}
function buildOverlays() {
  Object.keys(EMOJI).forEach(function (k) { BUB[k] = mkSpriteMat(drawBubble(EMOJI[k], k === 'escaped' ? '#c33' : '#556')); });
  EMO.heart = mkSpriteMat(drawEmote('heart')); EMO.alert = mkSpriteMat(drawEmote('alert')); EMO.bite = mkSpriteMat(drawEmote('bite')); EMO.egg = mkSpriteMat(drawEmote('egg')); EMO.fight = mkSpriteMat(drawEmote('fight'));
  var k, sp;
  for (k = 0; k < MAXB; k++) { sp = new THREE.Sprite(BUB.happy); sp.visible = false; sp.renderOrder = 10; root.add(sp); bubSprites.push(sp); }
  for (k = 0; k < 14; k++) {
    var c = mkCanvas(256, 80), tex = texFrom(c, false);
    var mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false });
    sp = new THREE.Sprite(mat); sp.visible = false; sp.renderOrder = 12; root.add(sp);
    floaters.push({ sp: sp, canvas: c, tex: tex, life: 0, max: 1.6, x: 0, y: 0, z: 0 });
  }
  for (k = 0; k < 8; k++) {
    sp = new THREE.Sprite(EMO.heart); sp.visible = false; sp.renderOrder = 11; root.add(sp);
    emotes.push({ sp: sp, life: 0, max: 2.2, x: 0, y: 0, z: 0 });
  }
  // poop and litter
  var pg = new THREE.IcosahedronGeometry(0.15, 0); pg.scale(1, 0.62, 1);
  G.poopMesh = new THREE.InstancedMesh(pg, new THREE.MeshLambertMaterial({ color: tcol('#5a3a1e') }), 700);
  G.poopMesh.count = 0; G.poopMesh.frustumCulled = false; G.poopMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); root.add(G.poopMesh);
  var lg = new THREE.BoxGeometry(0.2, 0.025, 0.14);
  G.litterMesh = new THREE.InstancedMesh(lg, new THREE.MeshLambertMaterial({ color: 0xffffff }), 900);
  G.litterMesh.setColorAt(0, new THREE.Color(1, 1, 1)); G.litterMesh.count = 0; G.litterMesh.frustumCulled = false; root.add(G.litterMesh);
  G.poopSig = -1; G.litterSig = -1; G.ovTimer = 0;
}
function buildThoughtIndex() {
  thoughtIdx = []; thoughtCache = {};
  var gt = D.guestThoughts || {};
  Object.keys(gt).forEach(function (cat) {
    (gt[cat] || []).forEach(function (str) {
      var p = str.split('{animal}');
      thoughtIdx.push({ cat: cat, pre: p[0], post: p.length > 1 ? p[1] : null, str: str });
    });
  });
}
function thoughtCat(text) {
  if (!thoughtIdx) buildThoughtIndex();
  var c = thoughtCache[text]; if (c) return c;
  var res = null;
  for (var k = 0; k < thoughtIdx.length && !res; k++) {
    var t = thoughtIdx[k];
    if (t.post === null) { if (t.str === text) res = t.cat; }
    else if (text.length >= t.pre.length + t.post.length && text.indexOf(t.pre) === 0 && text.lastIndexOf(t.post) === text.length - t.post.length) res = t.cat;
  }
  if (!res) {
    var l = text.toLowerCase();
    res = /hungr|eat|starv|burger|bite|food/.test(l) ? 'hungry' : /thirst|drink|water/.test(l) ? 'thirsty' : /loo|toilet|wait much/.test(l) ? 'toilet' :
      /bored|dull|nothing/.test(l) ? 'bored' : /tired|rest|feet/.test(l) ? 'tired' : /bench|sit/.test(l) ? 'noBench' : /litter|bin|dirty|mess/.test(l) ? 'dirty' :
      /expensive|price|cost/.test(l) ? 'expensive' : /cheap|bargain/.test(l) ? 'cheap' : /crowd|busy/.test(l) ? 'crowded' : /escape|loose/.test(l) ? 'escaped' :
      /coaster|ride|loop|flume|wheel/.test(l) ? 'coaster' : /duck|rifle|bullseye|carnival|high striker|ring toss|whack/.test(l) ? 'arcade' : /candy floss|popcorn|slushie|fairground/.test(l) ? 'candyFloss' :
      /baby|cub|foal/.test(l) ? 'baby' : /see|view/.test(l) ? 'cantSee' : /leav|home/.test(l) ? 'leaving' : /unhappy|sad|poor/.test(l) ? 'animalsUnhappy' : 'happy';
  }
  thoughtCache[text] = res; return res;
}
function updateBubbles() {
  var k, n = bubbleList.length, cx = camera.position.x, cz = camera.position.z;
  for (k = 0; k < MAXB; k++) {
    var sp = bubSprites[k];
    if (k >= n) { sp.visible = false; continue; }
    var rec = bubbleList[k], e = rec.ent;
    if (rec.thought !== e.thought) { rec.thought = e.thought; rec.cat = thoughtCat(String(e.thought)); }
    var m = BUB[rec.cat] || BUB.happy;
    if (sp.material !== m) sp.material = m;
    var g = rec.group, dx = g.position.x - cx, dz = g.position.z - cz, d = Math.sqrt(dx * dx + dz * dz + camera.position.y * camera.position.y);
    var sc = clamp(0.55 + d * 0.022, 0.8, 1.9);
    var pop = Math.min(1, (e.thoughtT || 0) * 4);
    sp.scale.set(sc * pop, sc * pop, 1);
    sp.position.set(g.position.x, g.position.y + rec.ht + 0.45 * sc + Math.sin(G.t * 3 + (e.id | 0)) * 0.05, g.position.z);
    sp.visible = true;
  }
}
function fmtMoney(v) {
  var a = Math.round(Math.abs(v)), s = String(a).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (v < 0 ? '-' : '+') + '£' + s;
}
function spawnMoney(delta, x, z) {
  if (!isFinite(delta) || Math.abs(delta) < 1) return;
  var f = null, k;
  for (k = 0; k < floaters.length; k++) if (floaters[k].life <= 0) { f = floaters[k]; break; }
  if (!f) { f = floaters[0]; for (k = 1; k < floaters.length; k++) if (floaters[k].life < f.life) f = floaters[k]; }
  drawMoney(f.canvas, fmtMoney(delta), delta > 0); f.tex.needsUpdate = true;
  f.life = f.max = 1.7; f.x = x; f.z = z; f.y = groundY(x, z) + 2.2;
  f.sp.visible = true;
}
function spawnEmote(kind, x, z, y) {
  var f = null, k;
  for (k = 0; k < emotes.length; k++) if (emotes[k].life <= 0) { f = emotes[k]; break; }
  if (!f) f = emotes[0];
  f.sp.material = EMO[kind] || EMO.heart; f.life = f.max = 2.4; f.x = x; f.z = z; f.y = groundY(x, z) + (y || 2);
  f.sp.visible = true;
}
function spawnText(text, x, z, color) {
  if (!G.inited || !floaters.length || !text) return;
  var px = isFin(x) ? x : W / 2, pz = isFin(z) ? z : W - 2;
  var f = null, k;
  for (k = 0; k < floaters.length; k++) if (floaters[k].life <= 0) { f = floaters[k]; break; }
  if (!f) { f = floaters[0]; for (k = 1; k < floaters.length; k++) if (floaters[k].life < f.life) f = floaters[k]; }
  drawText(f.canvas, String(text), color); f.tex.needsUpdate = true;
  f.life = f.max = 2.2; f.x = px; f.z = pz; f.y = groundY(px, pz) + 2.6;
  f.sp.visible = true;
}
function updateFloaters(dt) {
  var k, f, d = camera.position.distanceTo(view3);
  for (k = 0; k < floaters.length; k++) {
    f = floaters[k]; if (f.life <= 0) continue;
    f.life -= dt; if (f.life <= 0) { f.sp.visible = false; continue; }
    var p = 1 - f.life / f.max, sc = clamp(0.5 + d * 0.016, 1, 3.6);
    f.sp.scale.set(3.2 * sc * Math.min(1, p * 8 + 0.4), 1 * sc * Math.min(1, p * 8 + 0.4), 1);
    f.sp.position.set(f.x, f.y + p * 2.4 * Math.min(1.5, sc * 0.8), f.z);
    f.sp.material.opacity = p > 0.6 ? 1 - (p - 0.6) / 0.4 : 1;
  }
  for (k = 0; k < emotes.length; k++) {
    f = emotes[k]; if (f.life <= 0) continue;
    f.life -= dt; if (f.life <= 0) { f.sp.visible = false; continue; }
    var q = 1 - f.life / f.max, s2 = clamp(0.7 + d * 0.012, 1.3, 2.8) * (0.6 + 0.4 * Math.min(1, q * 6));
    f.sp.scale.set(s2, s2, 1);
    f.sp.position.set(f.x, f.y + q * 1.6, f.z);
  }
}
function updateGrime(dt) {
  G.ovTimer -= dt; if (G.ovTimer > 0) return; G.ovTimer = 0.5;
  var s = Z.state; if (!s) return;
  var encs = s.enclosures || [], sig = encs.length * 7919, k, j, tl;
  for (k = 0; k < encs.length; k++) sig = (sig + (encs[k].poop | 0) * (k + 3) + (encs[k].tiles ? encs[k].tiles.length : 0)) | 0;
  if (sig !== G.poopSig) {
    G.poopSig = sig;
    var pa = G.poopMesh.instanceMatrix.array, n = 0, m = new THREE.Matrix4();
    for (k = 0; k < encs.length && n < 700; k++) {
      var en = encs[k], np = Math.min(en.poop | 0, 16); tl = en.tiles || [];
      if (!tl.length) continue;
      for (j = 0; j < np && n < 700; j++) {
        var ti = tl[(h3(en.id | 0, j, 1) * tl.length) | 0], i = ti % N, jj = (ti / N) | 0;
        if (s.terrain && s.terrain[ti] === waterIdx) continue;
        var px = (i + 0.15 + 0.7 * h3(en.id | 0, j, 2)) * T, pz = (jj + 0.15 + 0.7 * h3(en.id | 0, j, 3)) * T, sc = 0.8 + 0.5 * h3(en.id | 0, j, 4), b = n * 16;
        var cs = Math.cos(j * 2.1) * sc, sn = Math.sin(j * 2.1) * sc;
        pa[b] = cs; pa[b + 1] = 0; pa[b + 2] = -sn; pa[b + 3] = 0; pa[b + 4] = 0; pa[b + 5] = sc; pa[b + 6] = 0; pa[b + 7] = 0;
        pa[b + 8] = sn; pa[b + 9] = 0; pa[b + 10] = cs; pa[b + 11] = 0; pa[b + 12] = px; pa[b + 13] = Math.max(groundY(px, pz), waterLvlAt(px, pz)) + 0.05; pa[b + 14] = pz; pa[b + 15] = 1;
        n++;
      }
    }
    G.poopMesh.count = n; G.poopMesh.instanceMatrix.needsUpdate = true;
  }
  // litter
  var dirt = s.dirt, path = s.path; if (!dirt || !path) return;
  var ls = 0, i2, cnt = 0;
  for (k = 0; k < dirt.length; k++) if (dirt[k] > 25 && path[k]) { ls = (ls * 31 + k * (dirt[k] >> 5)) | 0; cnt++; }
  if (ls !== G.litterSig) {
    G.litterSig = ls;
    var la = G.litterMesh.instanceMatrix.array, ca = G.litterMesh.instanceColor.array, c = 0;
    var cols = [[0.9, 0.2, 0.2], [0.95, 0.85, 0.2], [0.9, 0.9, 0.9], [0.2, 0.6, 0.9], [0.4, 0.8, 0.3]];
    for (k = 0; k < dirt.length && c < 900; k++) {
      if (!path[k] || dirt[k] <= 25) continue;
      var pcs = dirt[k] > 200 ? 5 : dirt[k] > 120 ? 4 : dirt[k] > 60 ? 3 : 2, ii = k % N, jj2 = (k / N) | 0;
      for (j = 0; j < pcs && c < 900; j++) {
        var lx = (ii + 0.12 + 0.76 * h3(k, j, 11)) * T, lz = (jj2 + 0.12 + 0.76 * h3(k, j, 12)) * T, a = h3(k, j, 13) * TAU, cc = Math.cos(a), ss = Math.sin(a), b2 = c * 16;
        la[b2] = cc; la[b2 + 1] = 0; la[b2 + 2] = -ss; la[b2 + 3] = 0; la[b2 + 4] = 0; la[b2 + 5] = 1; la[b2 + 6] = 0; la[b2 + 7] = 0;
        la[b2 + 8] = ss; la[b2 + 9] = 0; la[b2 + 10] = cc; la[b2 + 11] = 0; la[b2 + 12] = lx; la[b2 + 13] = groundY(lx, lz) + PY + 0.02; la[b2 + 14] = lz; la[b2 + 15] = 1;
        var cl = cols[(h3(k, j, 14) * 5) | 0]; ca[c * 3] = SRGB ? s2l(cl[0]) : cl[0]; ca[c * 3 + 1] = SRGB ? s2l(cl[1]) : cl[1]; ca[c * 3 + 2] = SRGB ? s2l(cl[2]) : cl[2];
        c++;
      }
    }
    G.litterMesh.count = c; G.litterMesh.instanceMatrix.needsUpdate = true; G.litterMesh.instanceColor.needsUpdate = true;
  }
}

/* ------------------------------------------------ eggs with progress rings */
var eggRecs = new Map(), eggT = 0;
function eggRing(c, frac, wait) {
  var x = c.getContext('2d'), s = c.width; x.clearRect(0, 0, s, s);
  x.lineWidth = 12; x.lineCap = 'round'; x.strokeStyle = 'rgba(30,22,10,0.55)'; x.beginPath(); x.arc(s / 2, s / 2, s / 2 - 12, 0, TAU); x.stroke();
  x.strokeStyle = wait ? '#e8b84a' : '#7be07b'; x.beginPath(); x.arc(s / 2, s / 2, s / 2 - 12, -PI / 2, -PI / 2 + TAU * clamp(frac, 0.02, 1)); x.stroke();
}
function syncEggs(dt) {
  var s = Z.state, list = (s && s.research && s.research.eggs) || [], seen = {}, k, m = M();
  eggT -= dt; var refresh = eggT <= 0; if (refresh) eggT = 0.25;
  for (k = 0; k < list.length; k++) {
    var eg = list[k], rec = eggRecs.get(eg.id); seen[eg.id] = 1;
    if (!isFin(eg.i) || !isFin(eg.j)) continue;
    if (!rec) {
      var grp = m.createEgg ? m.createEgg() : new THREE.Group(), cv = mkCanvas(96, 96), tex = texFrom(cv, false);
      var sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false })); sp.renderOrder = 11;
      var ex = (eg.i + 0.5) * T, ez = (eg.j + 0.5) * T; grp.position.set(ex, groundY(ex, ez), ez); grp.scale.setScalar(1.7); root.add(grp); root.add(sp);
      rec = { g: grp, sp: sp, cv: cv, tex: tex, f: -1, x: ex, z: ez }; eggRecs.set(eg.id, rec);
    }
    if (refresh) {
      rec.g.position.y = groundY(rec.x, rec.z);
      var fr = eg.wait ? 1 : 1 - eg.t / eg.total, key = Math.round(fr * 50) + (eg.wait ? 100 : 0);
      if (key !== rec.f) { rec.f = key; eggRing(rec.cv, fr, eg.wait); rec.tex.needsUpdate = true; }
    }
    if (rec.g.userData.update) rec.g.userData.update(dt, G.t);
    var d = Math.hypot(camera.position.x - rec.x, camera.position.y, camera.position.z - rec.z), sc = clamp(0.55 + d * 0.018, 0.8, 2.2);
    rec.sp.scale.set(sc, sc, 1); rec.sp.position.set(rec.x, rec.g.position.y + 1.5 * sc * 0.6 + 0.6, rec.z); rec.sp.visible = true;
  }
  eggRecs.forEach(function (rec, id) { if (!seen[id]) { root.remove(rec.g); root.remove(rec.sp); rec.sp.material.dispose(); rec.tex.dispose(); eggRecs.delete(id); } });
}
/* ------------------------------------------------ cartoon dust-cloud fights */
var fightClouds = new Map(), fightPuffGeo = null, fightStarGeo = null;
function makeFightCloud(f) {
  if (!fightPuffGeo) fightPuffGeo = new THREE.IcosahedronGeometry(0.45, 1);
  if (!fightStarGeo) fightStarGeo = new THREE.OctahedronGeometry(0.18, 0);
  var g = new THREE.Group();
  var puffCols = ['#e8d5b5', '#f2e4cc', '#d9be94', '#f7ecd8'];
  var starCols = ['#ffe033', '#ff8c1a', '#ff3b2e'];
  var puffs = [], stars = [], k, m, mat;
  for (k = 0; k < 11; k++) {
    mat = new THREE.MeshLambertMaterial({ color: tcol(puffCols[k % puffCols.length]), transparent: true, opacity: 0.88, depthWrite: false });
    m = new THREE.Mesh(fightPuffGeo, mat);
    g.add(m);
    puffs.push({ mesh: m, mat: mat, ang: (k / 11) * TAU, rf: k < 4 ? 0.28 : 0.62, hy: 0.25 + (k % 3) * 0.28, bs: 0.65 + (k % 4) * 0.16, ph: k * 0.9 });
  }
  for (k = 0; k < 6; k++) {
    mat = new THREE.MeshBasicMaterial({ color: tcol(starCols[k % starCols.length]), transparent: true, opacity: 1, depthWrite: false });
    m = new THREE.Mesh(fightStarGeo, mat);
    g.add(m);
    stars.push({ mesh: m, mat: mat, ang: (k / 6) * TAU + 0.3, hy: 0.35 + (k % 3) * 0.3, ph: k * 1.25 });
  }
  var spMat = new THREE.SpriteMaterial({ map: EMO.fight ? EMO.fight.map : null, transparent: true, depthTest: false, depthWrite: false, fog: false });
  var sp = new THREE.Sprite(spMat);
  sp.renderOrder = 12;
  g.add(sp);
  var fx = fin(f.x, 0), fz = fin(f.z, 0), fy = groundY(fx, fz) + (f.y || 0);
  g.position.set(fx, fy, fz);
  root.add(g);
  return { g: g, puffs: puffs, stars: stars, sp: sp, x: fx, y: fy, z: fz, size: fin(f.size, 1.4), fade: 0, active: true };
}
function disposeFightCloud(fc) {
  var k;
  root.remove(fc.g);
  for (k = 0; k < fc.puffs.length; k++) fc.puffs[k].mat.dispose();
  for (k = 0; k < fc.stars.length; k++) fc.stars[k].mat.dispose();
  fc.sp.material.dispose();
}
function syncFights(dt) {
  var s = Z.state, list = (s && s.fights) || [], seen = {}, k, fc;
  for (k = 0; k < list.length; k++) {
    var f = list[k]; seen[f.id] = 1;
    fc = fightClouds.get(f.id);
    if (!fc) { fc = makeFightCloud(f); fightClouds.set(f.id, fc); }
    fc.x = fin(f.x, 0); fc.z = fin(f.z, 0); fc.y = groundY(fc.x, fc.z) + (f.y || 0);
    fc.size = fin(f.size, 1.4); fc.fade = 0; fc.active = true;
  }
  fightClouds.forEach(function (c, id) {
    if (!seen[id]) {
      c.active = false;
      c.fade += dt;
      if (c.fade >= 0.65) { disposeFightCloud(c); fightClouds.delete(id); return; }
    }
    var pFade = clamp(c.fade / 0.65, 0, 1), alpha = 1 - pFade, expand = 1 + pFade * 0.55, sz = c.size;
    c.g.position.set(c.x, c.y, c.z);
    for (k = 0; k < c.puffs.length; k++) {
      var pf = c.puffs[k], a = pf.ang + G.t * 4.2, r = sz * pf.rf * expand * (0.82 + 0.24 * Math.sin(G.t * 5.5 + pf.ph));
      pf.mesh.position.set(Math.cos(a) * r, (pf.hy * sz + 0.15 * Math.sin(G.t * 7 + pf.ph)) * (1 + pFade * 0.45), Math.sin(a) * r);
      var sc = sz * pf.bs * (0.75 + 0.35 * Math.sin(G.t * 6 + pf.ph)) * (1 + pFade * 0.6);
      pf.mesh.scale.setScalar(Math.max(0.05, sc));
      pf.mesh.rotation.set(G.t * 2 + pf.ph, G.t * 2.5, 0);
      pf.mat.opacity = 0.88 * alpha;
    }
    for (k = 0; k < c.stars.length; k++) {
      var st = c.stars[k], pop = Math.max(0, Math.sin(G.t * 9 + st.ph)), sa = st.ang + G.t * 3.1, sr = sz * (0.35 + 0.72 * pop) * expand;
      st.mesh.position.set(Math.cos(sa) * sr, st.hy * sz + pop * 0.55 * sz, Math.sin(sa) * sr);
      st.mesh.scale.setScalar(Math.max(0.01, sz * (0.5 + 0.9 * pop)));
      st.mesh.rotation.set(G.t * 6 + st.ph, G.t * 8, G.t * 5);
      st.mat.opacity = alpha * (0.35 + 0.65 * pop);
    }
    var spSc = (sz * 0.7 + 0.9) * (0.9 + 0.14 * Math.sin(G.t * 10));
    c.sp.position.set(0, sz * 1.15 + 0.8 + Math.sin(G.t * 8) * 0.15, 0);
    c.sp.scale.set(spSc, spSc, 1);
    c.sp.material.opacity = alpha;
  });
}

/* ------------------------------------------------ breakage & outage 3D FX */
var breakageGrp = null, fxRes = null, fxAttached = false, fxBeacons = [], fxBox = null;
var FX_CAP = 128, fxSmokePool = [], fxSparkPool = [], fxSmokeHead = 0, fxSparkHead = 0, fxSpawnAcc = 0;
function initFxPool(pool) {
  for (var i = 0; i < FX_CAP; i++) pool.push({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, s0: 0.4, s1: 1.0 });
}
initFxPool(fxSmokePool);
initFxPool(fxSparkPool);

function ensureFxResources() {
  if (typeof THREE === 'undefined' || !scene || !THREE.Group || !THREE.SphereGeometry) return false;
  if (!breakageGrp) {
    breakageGrp = new THREE.Group();
    breakageGrp.name = 'breakage-fx';
    scene.add(breakageGrp);
  } else if (breakageGrp.parent !== scene) {
    scene.add(breakageGrp);
  }
  if (!fxRes) {
    var sphGeo = new THREE.SphereGeometry(0.32, 8, 6);
    var diaGeo = THREE.OctahedronGeometry ? new THREE.OctahedronGeometry(0.36, 0) : sphGeo;
    var smokeGeo = THREE.IcosahedronGeometry ? new THREE.IcosahedronGeometry(0.32, 1) : sphGeo;
    var sparkGeo = THREE.OctahedronGeometry ? new THREE.OctahedronGeometry(0.14, 0) : sphGeo;
    var redMat = new THREE.MeshBasicMaterial({ color: 0xff2e24, fog: false });
    var ambMat = new THREE.MeshBasicMaterial({ color: 0xffaa18, fog: false });
    var smokeMat = new THREE.MeshLambertMaterial({ color: 0x2c3036, transparent: true, opacity: 0.7, depthWrite: false });
    var sparkMat = new THREE.MeshBasicMaterial({ color: 0xffe45e, fog: false });
    var smokeInst = null, sparkInst = null;
    if (THREE.InstancedMesh) {
      smokeInst = new THREE.InstancedMesh(smokeGeo, smokeMat, FX_CAP);
      smokeInst.frustumCulled = false; smokeInst.count = 0; smokeInst.renderOrder = 8;
      if (smokeInst.instanceMatrix && smokeInst.instanceMatrix.setUsage) smokeInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      sparkInst = new THREE.InstancedMesh(sparkGeo, sparkMat, FX_CAP);
      sparkInst.frustumCulled = false; sparkInst.count = 0; sparkInst.renderOrder = 9;
      if (sparkInst.instanceMatrix && sparkInst.instanceMatrix.setUsage) sparkInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    }
    fxRes = { sphGeo: sphGeo, diaGeo: diaGeo, redMat: redMat, ambMat: ambMat, smokeInst: smokeInst, sparkInst: sparkInst };
    if (THREE.Box3) fxBox = new THREE.Box3();
  }
  if (!fxAttached) {
    if (fxRes.smokeInst) breakageGrp.add(fxRes.smokeInst);
    if (fxRes.sparkInst) breakageGrp.add(fxRes.sparkInst);
    fxAttached = true;
  }
  return true;
}

function getFxBeacon(idx) {
  var b = fxBeacons[idx];
  if (!b) {
    var g = new THREE.Group();
    var sph = new THREE.Mesh(fxRes.sphGeo, fxRes.redMat);
    var dia = new THREE.Mesh(fxRes.diaGeo, fxRes.redMat);
    dia.position.y = 0.72;
    g.add(sph); g.add(dia);
    b = { grp: g, sph: sph, dia: dia, active: false };
    fxBeacons.push(b);
  }
  if (b.grp.parent !== breakageGrp) breakageGrp.add(b.grp);
  b.grp.visible = true;
  b.active = true;
  return b;
}

function emitFxParticle(pool, isSmoke, x, y, z) {
  var idx = isSmoke ? fxSmokeHead : fxSparkHead;
  if (isSmoke) fxSmokeHead = (fxSmokeHead + 1) % FX_CAP;
  else fxSparkHead = (fxSparkHead + 1) % FX_CAP;
  var p = pool[idx], hA = Math.sin(idx * 12.9898 + G.t * 17.3) * 0.5;
  var hB = Math.cos(idx * 78.233 + G.t * 13.7) * 0.5;
  if (isSmoke) {
    p.life = p.max = 1.4;
    p.x = x + hA * 0.6; p.y = y + 0.15; p.z = z + hB * 0.6;
    p.vx = hA * 0.5; p.vy = 1.6 + Math.abs(hA) * 0.8; p.vz = hB * 0.5;
    p.s0 = 0.45; p.s1 = 1.45;
  } else {
    p.life = p.max = 0.48;
    p.x = x + hA * 0.5; p.y = y + 0.1; p.z = z + hB * 0.5;
    p.vx = hA * 3.8; p.vy = 1.8 + Math.abs(hB) * 2.4; p.vz = hB * 3.8;
    p.s0 = 1.1; p.s1 = 0.15;
  }
}

function stepFxPool(pool, inst, dt, isSmoke) {
  if (!inst || !inst.instanceMatrix || !inst.instanceMatrix.array) return;
  var arr = inst.instanceMatrix.array, cnt = 0;
  for (var i = 0; i < FX_CAP; i++) {
    var p = pool[i];
    if (p.life <= 0) continue;
    p.life -= dt;
    if (p.life <= 0) continue;
    p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
    if (!isSmoke) p.vy -= 8.5 * dt;
    var u = 1 - p.life / p.max, sc = lerp(p.s0, p.s1, u), b = cnt * 16;
    arr[b] = sc; arr[b + 1] = 0; arr[b + 2] = 0; arr[b + 3] = 0;
    arr[b + 4] = 0; arr[b + 5] = sc; arr[b + 6] = 0; arr[b + 7] = 0;
    arr[b + 8] = 0; arr[b + 9] = 0; arr[b + 10] = sc; arr[b + 11] = 0;
    arr[b + 12] = p.x; arr[b + 13] = p.y; arr[b + 14] = p.z; arr[b + 15] = 1;
    cnt++;
  }
  inst.count = cnt;
  inst.visible = cnt > 0;
  inst.instanceMatrix.needsUpdate = true;
}

function clearBreakageFX() {
  for (var i = 0; i < fxBeacons.length; i++) {
    fxBeacons[i].active = false;
    fxBeacons[i].grp.visible = false;
  }
  for (i = 0; i < FX_CAP; i++) { fxSmokePool[i].life = 0; fxSparkPool[i].life = 0; }
  if (fxRes) {
    if (fxRes.smokeInst) { fxRes.smokeInst.count = 0; fxRes.smokeInst.visible = false; }
    if (fxRes.sparkInst) { fxRes.sparkInst.count = 0; fxRes.sparkInst.visible = false; }
  }
  if (breakageGrp) {
    while (breakageGrp.children.length) breakageGrp.remove(breakageGrp.children[0]);
  }
  fxAttached = false;
}

function syncBreakageFX(dtReal) {
  if (!ensureFxResources()) return;
  var s = Z.state;
  if (!s) { clearBreakageFX(); return; }
  var bIdx = 0, camPos = camera && camera.position ? camera.position : null;
  fxSpawnAcc += dtReal || 0;
  var doSpawn = fxSpawnAcc >= 0.14;
  if (doSpawn) fxSpawnAcc = fxSpawnAcc % 0.14;

  function placeBeacon(wx, wy, wz, kind, phase, smoke, spark) {
    var b = getFxBeacon(bIdx++), t = G.t;
    var mat = kind === 'amber' ? fxRes.ambMat : (kind === 'redamber' && (Math.floor(t * 4) & 1)) ? fxRes.ambMat : fxRes.redMat;
    b.sph.material = mat; b.dia.material = mat;
    var d = camPos ? Math.hypot(camPos.x - wx, camPos.y - wy, camPos.z - wz) : 40;
    var sc = clamp(0.8 + d * 0.009, 0.85, 1.75);
    var pulse = 0.5 + 0.5 * Math.sin(t * 7.5 + phase), blink = Math.sin(t * 9.0 + phase) > -0.25;
    b.grp.position.set(wx, wy, wz);
    b.grp.scale.setScalar(sc);
    b.sph.scale.setScalar(blink ? 0.85 + 0.45 * pulse : 0.4);
    b.dia.position.y = 0.72 + Math.sin(t * 3.8 + phase) * 0.16;
    b.dia.rotation.y = t * 2.4 + phase;
    b.dia.scale.setScalar(0.85 + 0.3 * pulse);
    if (doSpawn) {
      if (smoke) emitFxParticle(fxSmokePool, true, wx, wy - 0.5, wz);
      if (spark) emitFxParticle(fxSparkPool, false, wx, wy - 0.4, wz);
    }
  }

  // 1. Breached enclosure fence panels
  var encs = s.enclosures || [];
  for (var ei = 0; ei < encs.length; ei++) {
    var enc = encs[ei];
    if (enc && enc.breach > 0 && enc.breachEdge) {
      var ed = enc.breachEdge;
      var ex = ed.axis === 'x' ? (ed.i + 0.5) * T : ed.i * T;
      var ez = ed.axis === 'x' ? ed.j * T : (ed.j + 0.5) * T;
      var ey = groundY(ex, ez) + 1.4;
      placeBeacon(ex, ey, ez, 'red', (enc.id || ei) * 1.1, false, true);
    }
  }

  // 2-6. Broken generators, downed substations/pylons, unpowered buildings, sealed research labs, broken buildings
  var objs = s.objects || [], now = (typeof s.day === 'number' ? s.day : 0) + (typeof s.time === 'number' ? s.time : 0);
  var pBroken = s.power && s.power.broken, pNodes = s.power && s.power.nodes;
  var labSealed = !!(s.research && s.research.labOffline > 0);
  for (var oi = 0; oi < objs.length; oi++) {
    var o = objs[oi];
    if (!o || o.kind !== 'building') continue;
    var genBrk = !!(pBroken && pBroken[o.id] && pBroken[o.id].eta > now);
    var nodeDown = !!(pNodes && pNodes[o.id] && pNodes[o.id].eta > now);
    var bldBrk = !!o.broken;
    var labOff = labSealed && o.type === 'research_lab';
    var unpow = !!o.off;
    if (!genBrk && !nodeDown && !bldBrk && !labOff && !unpow) continue;
    var rec = objRecs.get(o.id), wx, wy, wz;
    if (rec) {
      wx = rec.x; wz = rec.z;
      if (rec.fxH === undefined) {
        if (rec.group && fxBox) {
          fxBox.setFromObject(rec.group);
          rec.fxH = (isFin(fxBox.max.y) ? clamp(fxBox.max.y - rec.y, 1.8, 9.0) : 2.6) + 0.75;
        } else rec.fxH = 3.0;
      }
      wy = rec.y + rec.fxH;
    } else {
      var bm = buildingMeta(o.type), bw = bm.w || 1, bh = bm.h || 1;
      if ((o.rot & 1) && bw !== bh) { var tmp = bw; bw = bh; bh = tmp; }
      wx = (o.i + bw * 0.5) * T; wz = (o.j + bh * 0.5) * T; wy = groundY(wx, wz) + 3.0;
    }
    var bKind = genBrk || nodeDown || bldBrk ? 'red' : labOff ? 'redamber' : 'amber';
    placeBeacon(wx, wy, wz, bKind, (o.id || oi) * 0.7, genBrk || bldBrk, genBrk || nodeDown);
  }

  for (var bi = bIdx; bi < fxBeacons.length; bi++) {
    fxBeacons[bi].active = false;
    fxBeacons[bi].grp.visible = false;
  }
  stepFxPool(fxSmokePool, fxRes.smokeInst, dtReal || 0, true);
  stepFxPool(fxSparkPool, fxRes.sparkInst, dtReal || 0, false);
}
/* ------------------------------------------------ preview / highlighting */
var pv = {};
function mkInstQuads(cap, mat, renderOrder) {
  var g = new THREE.PlaneGeometry(T, T); g.rotateX(-PI / 2);
  var im = new THREE.InstancedMesh(g, mat, cap);
  im.count = 0; im.frustumCulled = false; im.renderOrder = renderOrder; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.visible = false;
  root.add(im); return im;
}
// ground-hugging tile highlights: each tile is 2x2 quads draped over the terrain (rewritten by fillTiles)
function mkDrapedTiles(cap, mat, renderOrder) {
  var pos = new Float32Array(cap * 27), uv = new Float32Array(cap * 18), idx = new Uint16Array(cap * 24), t, aa, bb, k;
  for (t = 0; t < cap; t++) {
    for (bb = 0; bb < 3; bb++) for (aa = 0; aa < 3; aa++) { k = t * 9 + aa + bb * 3; uv[k * 2] = aa * 0.5; uv[k * 2 + 1] = 1 - bb * 0.5; }
    for (bb = 0; bb < 2; bb++) for (aa = 0; aa < 2; aa++) {
      var q = t * 9 + aa + bb * 3, o = t * 24 + (aa + bb * 2) * 6;
      idx[o] = q; idx[o + 1] = q + 3; idx[o + 2] = q + 1; idx[o + 3] = q + 1; idx[o + 4] = q + 3; idx[o + 5] = q + 4;
    }
  }
  var g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1)); g.setDrawRange(0, 0);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(W / 2, 0, W / 2), W);
  var m = new THREE.Mesh(g, mat);
  m.userData.draped = true; m.frustumCulled = false; m.renderOrder = renderOrder; m.visible = false;
  root.add(m); return m;
}
function mkInstBars(cap, mat, renderOrder) {
  var g = new THREE.BoxGeometry(1, 1, 1); g.translate(0, 0.5, 0);
  var im = new THREE.InstancedMesh(g, mat, cap);
  im.count = 0; im.frustumCulled = false; im.renderOrder = renderOrder; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.visible = false;
  root.add(im); return im;
}
function buildPreview() {
  pv.tileMat = new THREE.MeshBasicMaterial({ map: TEX.tile, transparent: true, depthWrite: false, opacity: 0.7, color: 0x40ff70, fog: false });
  pv.tiles = mkDrapedTiles(1200, pv.tileMat, 5);
  pv.barMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: 0.6, color: 0x40ff70, fog: false });
  pv.bars = mkInstBars(600, pv.barMat, 5);
  pv.encTileMat = new THREE.MeshBasicMaterial({ map: TEX.tile, transparent: true, depthWrite: false, opacity: 0.4, color: 0xffe27a, fog: false });
  pv.encTiles = mkDrapedTiles(1600, pv.encTileMat, 4);
  pv.encBarMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: 0.85, color: 0xffd24a, fog: false });
  pv.encBars = mkInstBars(800, pv.encBarMat, 4);
  pv.badTileMat = new THREE.MeshBasicMaterial({ map: TEX.tile, transparent: true, depthWrite: false, opacity: 0.7, color: 0xff4d44, fog: false });
  pv.tilesBad = mkDrapedTiles(400, pv.badTileMat, 6);
  pv.frontMat = new THREE.MeshBasicMaterial({ map: TEX.tile, transparent: true, depthWrite: false, opacity: 0.8, color: 0xffb81f, fog: false });
  pv.front = mkDrapedTiles(40, pv.frontMat, 7);
  pv.doorMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: 0.95, color: 0xffa500, fog: false });
  pv.door = mkInstBars(8, pv.doorMat, 8);
  var cv = document.createElement('canvas'); cv.width = 256; cv.height = 64; var cx2 = cv.getContext('2d');
  cx2.fillStyle = '#ffb81f'; cx2.strokeStyle = '#5a3306'; cx2.lineWidth = 6; cx2.beginPath(); cx2.moveTo(14, 4); cx2.lineTo(242, 4); cx2.quadraticCurveTo(252, 4, 252, 14); cx2.lineTo(252, 50); cx2.quadraticCurveTo(252, 60, 242, 60); cx2.lineTo(14, 60); cx2.quadraticCurveTo(4, 60, 4, 50); cx2.lineTo(4, 14); cx2.quadraticCurveTo(4, 4, 14, 4); cx2.fill(); cx2.stroke();
  cx2.fillStyle = '#3b2204'; cx2.font = 'bold 34px sans-serif'; cx2.textAlign = 'center'; cx2.textBaseline = 'middle'; cx2.fillText('ENTRANCE', 128, 34);
  var tx = new THREE.CanvasTexture(cv); pv.label = new THREE.Sprite(new THREE.SpriteMaterial({ map: tx, transparent: true, depthTest: false, fog: false })); pv.label.renderOrder = 20; pv.label.visible = false; root.add(pv.label);
  pv.ghost = null; pv.ghostCache = {}; pv.spec = null; pv.enc = null;
  pv.rangeGrp = new THREE.Group(); pv.rangeGrp.visible = false; root.add(pv.rangeGrp); pv.rangeKey = '';
  pv.okCol = new THREE.Color(0.35, 1, 0.45); pv.badCol = new THREE.Color(1, 0.3, 0.28);
}
function writeQuad(a, n, x, y, z) {
  var b = n * 16;
  a[b] = 1; a[b + 1] = 0; a[b + 2] = 0; a[b + 3] = 0; a[b + 4] = 0; a[b + 5] = 1; a[b + 6] = 0; a[b + 7] = 0;
  a[b + 8] = 0; a[b + 9] = 0; a[b + 10] = 1; a[b + 11] = 0; a[b + 12] = x; a[b + 13] = y; a[b + 14] = z; a[b + 15] = 1;
}
function writeBar(a, n, x, y, z, sx, sy, sz) {
  var b = n * 16;
  a[b] = sx; a[b + 1] = 0; a[b + 2] = 0; a[b + 3] = 0; a[b + 4] = 0; a[b + 5] = sy; a[b + 6] = 0; a[b + 7] = 0;
  a[b + 8] = 0; a[b + 9] = 0; a[b + 10] = sz; a[b + 11] = 0; a[b + 12] = x; a[b + 13] = y; a[b + 14] = z; a[b + 15] = 1;
}
function fillTiles(mesh, list, cap) {
  var pa = mesh.geometry.attributes.position.array, n = 0, hs = T * 0.5;
  for (var k = 0; k < list.length && n < cap; k++) {
    var t = list[k], i = t.i, j = t.j;
    if (i < 0 || j < 0 || i >= N || j >= N) continue;
    var wl = waterLvlAt((i + 0.5) * T, (j + 0.5) * T), o = n * 27;
    for (var bb = 0; bb < 3; bb++) for (var aa = 0; aa < 3; aa++) {
      var x = i * T + aa * hs, z = j * T + bb * hs, y = groundY(x, z);
      pa[o++] = x; pa[o++] = (y > wl ? y : wl) + 0.075; pa[o++] = z;
    }
    n++;
  }
  mesh.geometry.setDrawRange(0, n * 24); mesh.geometry.attributes.position.needsUpdate = true;
  mesh.visible = n > 0;
}
// edge bar lying along a tile edge, tilted to follow the ground between its two corners
function writeEdgeBar(a, n, axis, i, j, hh, thick) {
  var b = n * 16, x = i * T, z = j * T, g0 = groundY(x, z), g1 = axis === 'x' ? groundY(x + T, z) : groundY(x, z + T);
  var dy = g1 - g0, len = Math.sqrt(T * T + dy * dy) + thick, c = T / Math.sqrt(T * T + dy * dy), sn = dy / Math.sqrt(T * T + dy * dy), ym = (g0 + g1) * 0.5 + 0.02;
  for (var q = 0; q < 16; q++) a[b + q] = 0;
  if (axis === 'x') { a[b] = len * c; a[b + 1] = len * sn; a[b + 5] = hh; a[b + 10] = thick; a[b + 12] = x + T * 0.5; a[b + 13] = ym; a[b + 14] = z; }
  else { a[b] = thick; a[b + 5] = hh; a[b + 9] = len * sn; a[b + 10] = len * c; a[b + 12] = x; a[b + 13] = ym; a[b + 14] = z + T * 0.5; }
  a[b + 15] = 1;
}
function fillEdges(mesh, list, cap, hh, thick) {
  var a = mesh.instanceMatrix.array, n = 0;
  for (var k = 0; k < list.length && n < cap; k++) {
    var e = list[k];
    writeEdgeBar(a, n++, e.axis, e.i, e.j, hh, thick);
  }
  mesh.count = n; mesh.visible = n > 0; mesh.instanceMatrix.needsUpdate = true;
}
function ghostMake(kind, id, sea) {
  var tr = kind === 'animal' ? (Z.state && Z.state.research && Z.state.research.traits && Z.state.research.traits[id]) : null;
  var key = kind + ':' + id + (sea ? ':sea' : '') + (kind === 'animal' ? ':' + traitSig(tr) : ''), c = pv.ghostCache[key];
  if (c) return c;
  var g = null, upd = null;
  try {
    var m = M();
    if (kind === 'building') g = makeBuildingGroup(id, sea ? { sea: true } : undefined);
    else if (kind === 'scenery') g = makeSceneryGroup(id);
    else if (kind === 'animal') { var v = m.createAnimal ? m.createAnimal(id, { traits: tr }) : null; if (v && v.group) { g = v.group; upd = v.update; } else g = fallbackAnimal(id).group; }
    else if (kind === 'staff') { var v2 = m.createStaff ? m.createStaff(id) : null; if (v2 && v2.group) { g = v2.group; upd = v2.update; } else g = fallbackStaff(id).group; }
  } catch (e) { g = null; }
  if (!g) g = new THREE.Group();
  var mats = [];
  g.traverse(function (o) {
    if (!o.isMesh && !o.isPoints && !o.isLine) return;
    var conv = function (m0) {
      var m1 = m0.clone(); m1.transparent = true; m1.opacity = 0.62; m1.depthWrite = false;
      if (m1.emissive) { m1.emissiveIntensity = 0.9; }
      mats.push(m1); return m1;
    };
    o.material = Array.isArray(o.material) ? o.material.map(conv) : conv(o.material);
    o.castShadow = false;
  });
  c = pv.ghostCache[key] = { group: g, mats: mats, upd: upd, ok: null };
  return c;
}
var _ghostEnt = { speed: 0, state: 'idle', heading: 0, x: 0, z: 0 };
function clearRangePreview() {
  pv.rangeKey = '';
  if (!pv.rangeGrp) return;
  while (pv.rangeGrp.children.length) {
    var ch = pv.rangeGrp.children.pop();
    if (ch.geometry) ch.geometry.dispose();
    if (ch.material) ch.material.dispose();
  }
  pv.rangeGrp.visible = false;
}
function syncRangePreview(ranges) {
  if (!pv.rangeGrp) return;
  if (!ranges || !ranges.length) { clearRangePreview(); return; }
  var key = '', k, rg;
  for (k = 0; k < ranges.length; k++) {
    rg = ranges[k];
    key += Math.round(rg.x * 10) + ',' + Math.round(rg.z * 10) + ',' + Math.round(rg.r * 10) + ',' + (rg.col || 0) + ',' + (rg.alpha || 1) + ';';
  }
  if (key === pv.rangeKey) { pv.rangeGrp.visible = true; return; }
  clearRangePreview();
  pv.rangeKey = key;
  var SEG = 64;
  for (k = 0; k < ranges.length; k++) {
    rg = ranges[k];
    var col = rg.col !== undefined ? rg.col : 0x42f578, al = rg.alpha !== undefined ? rg.alpha : 1;
    var cx = rg.x, cz = rg.z, rad = rg.r;
    var cs0 = clamp(cx, 0, N * T), cz0 = clamp(cz, 0, N * T);
    var yc = Math.max(groundY(cs0, cz0), waterLvlAt(cs0, cz0)) + 0.14;
    var dPos = new Float32Array((SEG + 1) * 3), dIdx = [];
    dPos[0] = cx; dPos[1] = yc; dPos[2] = cz;
    var rPos = new Float32Array((SEG + 1) * 2 * 3), rIdx = [];
    var halfW = al < 0.8 ? 0.34 : 0.5;
    for (var s = 0; s <= SEG; s++) {
      var ang = s * PI * 2 / SEG, cs = Math.cos(ang), sn = Math.sin(ang);
      var px = cx + cs * rad, pz = cz + sn * rad;
      var sx = clamp(px, 0, N * T), sz = clamp(pz, 0, N * T);
      var gy = Math.max(groundY(sx, sz), waterLvlAt(sx, sz));
      if (s < SEG) {
        dPos[(s + 1) * 3] = px; dPos[(s + 1) * 3 + 1] = gy + 0.14; dPos[(s + 1) * 3 + 2] = pz;
        dIdx.push(0, s + 1, s + 1 < SEG ? s + 2 : 1);
      }
      var ri = rad - halfW, ro = rad + halfW;
      rPos[s * 6] = cx + cs * ri; rPos[s * 6 + 1] = gy + 0.25; rPos[s * 6 + 2] = cz + sn * ri;
      rPos[s * 6 + 3] = cx + cs * ro; rPos[s * 6 + 4] = gy + 0.25; rPos[s * 6 + 5] = cz + sn * ro;
      if (s < SEG) {
        var b = s * 2;
        rIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }
    var dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(dPos, 3));
    dg.setIndex(dIdx);
    var dm = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.08 * al, depthWrite: false, side: THREE.DoubleSide, fog: false });
    var disc = new THREE.Mesh(dg, dm); disc.renderOrder = 3; disc.frustumCulled = false;
    var eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(rPos, 3));
    eg.setIndex(rIdx);
    var em = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.78 * al, depthWrite: false, side: THREE.DoubleSide, fog: false });
    var ring = new THREE.Mesh(eg, em); ring.renderOrder = 4; ring.frustumCulled = false;
    ring.userData.baseOp = 0.78 * al; ring.userData.isEdge = true;
    pv.rangeGrp.add(disc); pv.rangeGrp.add(ring);
  }
  pv.rangeGrp.visible = true;
}
function setPreview(spec) {
  pv.spec = spec || null;
  if (pv.ghost) { root.remove(pv.ghost.group); pv.ghost = null; }
  pv.tilesBad.visible = false; pv.front.visible = false; pv.door.visible = false; pv.label.visible = false;
  syncRangePreview(spec && (spec.ranges || (spec.range ? [spec.range] : null)));
  if (!spec || spec.type === 'ranges') { pv.tiles.visible = false; pv.bars.visible = false; return; }
  var ok = spec.ok !== false;
  pv.tileMat.color.copy(ok ? pv.okCol : pv.badCol); pv.barMat.color.copy(ok ? pv.okCol : pv.badCol);
  if (spec.type === 'tiles') { fillTiles(pv.tiles, spec.tiles || [], 1200); pv.bars.visible = false; }
  else if (spec.type === 'edges') { fillEdges(pv.bars, spec.edges || [], 600, spec.height || 1.1, 0.22); pv.tiles.visible = false; }
  else if (spec.type === 'area') { fillTiles(pv.tiles, spec.tiles || [], 1200); if (spec.edges && spec.edges.length) fillEdges(pv.bars, spec.edges, 600, spec.height || 1.1, 0.22); else pv.bars.visible = false; }
  else if (spec.type === 'object') {
    pv.bars.visible = false;
    var kind = spec.kind, rot = (spec.rot | 0) & 3, w = 1, h = 1;
    if (kind === 'building') { var bm = buildingMeta(spec.id); w = bm.w || 1; h = bm.h || 1; if ((rot & 1) && w !== h) { var t0 = w; w = h; h = t0; } }
    var tl = [];
    for (var jj = 0; jj < h; jj++) for (var ii = 0; ii < w; ii++) tl.push({ i: spec.i + ii, j: spec.j + jj });
    if (spec.tileOk && spec.tileOk.length === tl.length) {
      var gl = [], rl = [];
      for (var q = 0; q < tl.length; q++) (spec.tileOk[q] ? gl : rl).push(tl[q]);
      pv.tileMat.color.copy(pv.okCol); fillTiles(pv.tiles, gl, 1200); fillTiles(pv.tilesBad, rl, 400);
    } else fillTiles(pv.tiles, tl, 1200);
    if (kind === 'building' && spec.door !== false) {
      var fl = [], da = [], dx0, dz0, dsx, dsz, fr = [];
      for (var a = 0; a < (rot & 1 ? h : w); a++) {
        if (rot === 0) fr.push({ i: spec.i + a, j: spec.j + h }); else if (rot === 2) fr.push({ i: spec.i + a, j: spec.j - 1 });
        else if (rot === 1) fr.push({ i: spec.i + w, j: spec.j + a }); else fr.push({ i: spec.i - 1, j: spec.j + a });
      }
      fillTiles(pv.front, fr, 40); pv.frontMat.opacity = 0.55;
      var ea = rot & 1 ? 'z' : 'x', ei = rot === 1 ? spec.i + w : rot === 3 ? spec.i : spec.i, ej = rot === 0 ? spec.j + h : rot === 2 ? spec.j : spec.j;
      var db = pv.door.instanceMatrix.array, n0 = 0, len = rot & 1 ? h : w, lx, lz;
      if (rot & 1) { lx = ei * T; lz = (spec.j + h / 2) * T; writeBar(db, 0, lx, groundY(lx, lz) + 0.05, lz, 0.34, 0.5, len * T); }
      else { lx = (spec.i + w / 2) * T; lz = ej * T; writeBar(db, 0, lx, groundY(lx, lz) + 0.05, lz, len * T, 0.5, 0.34); }
      pv.door.count = 1; pv.door.visible = true; pv.door.instanceMatrix.needsUpdate = true;
      var gy0 = groundY(lx, lz);
      var off = rot === 0 ? [0, 1] : rot === 2 ? [0, -1] : rot === 1 ? [1, 0] : [-1, 0];
      pv.label.position.set(lx + off[0] * T * 0.55, gy0 + 1.7, lz + off[1] * T * 0.55); pv.label.scale.set(4.2, 1.05, 1); pv.label.visible = true;
    }
    var gsea = kind === 'building' ? isSeaBuilding(spec.id, spec.i, spec.j, w, h) : false;
    var gh = ghostMake(kind, spec.id, gsea);
    var cx = (spec.i + w / 2) * T, cz = (spec.j + h / 2) * T;
    var gwet = kind === 'building' && !gsea ? pierWet(spec.id, spec.i, spec.j, w, h) : null;
    gh.group.position.set(cx, kind === 'building' ? (gsea ? SEA_Y : (gwet ? footBaseWet(spec.i, spec.j, w, h, gwet) : footBase(spec.i, spec.j, w, h))) : groundY(cx, cz), cz);
    gh.group.rotation.y = rot * PI / 2;
    if (gh.ok !== ok) {
      gh.ok = ok;
      for (var k = 0; k < gh.mats.length; k++) { var m = gh.mats[k]; if (m.emissive) m.emissive.setRGB(ok ? 0.05 : 0.55, ok ? 0.45 : 0.05, ok ? 0.12 : 0.05); else if (m.color) m.color.lerp(ok ? pv.okCol : pv.badCol, 0.5); }
    }
    root.add(gh.group); pv.ghost = gh;
  }
}
function highlightEnclosure(id) {
  pv.enc = id || null; pv.encId = id || null;
  rebuildEncHighlight();
}
function rebuildEncHighlight() {
  var s = Z.state, id = pv.encId;
  if (!id || !s) { pv.encTiles.visible = false; pv.encBars.visible = false; return; }
  var en = findIn(s.enclosures, id);
  if (!en || !en.tiles) { pv.encTiles.visible = false; pv.encBars.visible = false; return; }
  var tl = [], set = {}, k;
  for (k = 0; k < en.tiles.length; k++) { var ti = en.tiles[k]; set[ti] = 1; tl.push({ i: ti % N, j: (ti / N) | 0 }); }
  fillTiles(pv.encTiles, tl, 1600);
  var edges = [];
  for (k = 0; k < tl.length; k++) {
    var i = tl[k].i, j = tl[k].j;
    if (!set[i + (j - 1) * N] || j === 0) edges.push({ axis: 'x', i: i, j: j });
    if (!set[i + (j + 1) * N] || j === N - 1) edges.push({ axis: 'x', i: i, j: j + 1 });
    if (!set[(i - 1) + j * N] || i === 0) edges.push({ axis: 'z', i: i, j: j });
    if (!set[(i + 1) + j * N] || i === N - 1) edges.push({ axis: 'z', i: i + 1, j: j });
  }
  fillEdges(pv.encBars, edges, 800, 0.35, 0.2);
}
function updatePreview() {
  var p = 0.5 + 0.5 * Math.sin(G.t * 5);
  if (pv.tiles.visible) pv.tileMat.opacity = 0.55 + 0.2 * p;
  if (pv.tilesBad.visible) pv.badTileMat.opacity = 0.55 + 0.2 * p;
  if (pv.front.visible) pv.frontMat.opacity = 0.45 + 0.3 * p;
  if (pv.bars.visible) pv.barMat.opacity = 0.45 + 0.2 * p;
  if (pv.encTiles.visible) { pv.encTileMat.opacity = 0.3 + 0.12 * p; pv.encBarMat.opacity = 0.65 + 0.25 * p; }
  if (pv.rangeGrp && pv.rangeGrp.visible) {
    for (var rk = 0; rk < pv.rangeGrp.children.length; rk++) {
      var rc = pv.rangeGrp.children[rk];
      if (rc.userData && rc.userData.isEdge && rc.material) rc.material.opacity = rc.userData.baseOp * (0.8 + 0.2 * p);
    }
  }
  if (pv.ghost && pv.ghost.upd) { try { pv.ghost.upd(0.016, _ghostEnt); } catch (e) { pv.ghost.upd = null; } }
}

/* ------------------------------------------------------------------ camera */
var World = Z.World = {};
var cam = { target: { x: 56, z: 78 }, dist: 62, yaw: 0.3, pitch: 0.88 };
var view = { x: 56, z: 78, ty: 0, dist: 62, yaw: 0.3, pitch: 0.88 };
var view3 = new THREE.Vector3();
World.cam = cam;
var followMin = 14, followK = null, followId = null, lastRot = -99, lastPan = -99, panVx = 0, panVz = 0;
var PITCH_MIN = 0.35, PITCH_MAX = 1.4, DIST_MIN = 6, DIST_MAX = 140;
function buildCameraSystem() {
  World.cam = cam;
  buildSVMarker();
  view.x = cam.target.x; view.z = cam.target.z; view.dist = cam.dist; view.yaw = cam.yaw; view.pitch = cam.pitch;
}
function clampCam() {
  var chase = !!followK;
  cam.target.x = fin(cam.target.x, fin(view.x, W / 2));
  cam.target.z = fin(cam.target.z, fin(view.z, W * 0.7));
  cam.dist = fin(cam.dist, fin(view.dist, 62));
  cam.yaw = fin(cam.yaw, fin(view.yaw, 0.3));
  cam.pitch = fin(cam.pitch, fin(view.pitch, 0.88));
  cam.pitch = clamp(cam.pitch, chase ? 0.1 : (G.pitchMin !== undefined ? G.pitchMin : PITCH_MIN), PITCH_MAX);
  cam.dist = clamp(cam.dist, chase ? 3.2 : DIST_MIN, Math.max(150, W * 1.4));
  cam.target.x = clamp(cam.target.x, 0, W); cam.target.z = clamp(cam.target.z, 0, W);
}
function pan(dx, dy) {
  if (!isFin(dx) || !isFin(dy)) return;
  followK = null; followId = null; clampCam();
  var delta = RENDER.cameraPanDelta(cam, dx, dy, camera.fov, G.h, clamp(cam.pitch, 0.3, 1.5)), mx = delta[0], mz = delta[1];
  if (!isFin(mx) || !isFin(mz)) return;
  cam.target.x += mx; cam.target.z += mz;
  clampCam();
  var now = G.t, dt = Math.max(0.008, now - lastPan);
  if (now - lastPan < 0.25 && isFin(dt)) { panVx = lerp(panVx, mx / dt, 0.4); panVz = lerp(panVz, mz / dt, 0.4); } else { panVx = 0; panVz = 0; }
  if (!isFin(panVx) || !isFin(panVz)) { panVx = 0; panVz = 0; }
  lastPan = now;
}
function rotate(dYaw, dPitch) {
  RENDER.cameraRotate(cam, dYaw, dPitch); lastRot = G.t; clampCam();
}
function zoom(factor) {
  if (!isFin(factor) || factor <= 0) return;
  clampCam(); RENDER.cameraZoom(cam, factor); clampCam();
}
function focus(x, z, dist) {
  if (!isFin(x) || !isFin(z)) return;
  followK = null; followId = null;
  cam.target.x = x; cam.target.z = z;
  if (isFin(dist) && dist > 0) cam.dist = dist;
  clampCam();
}
function follow(kind, id) {
  if (!kind || id === null || id === undefined) { followK = null; followId = null; return; }
  followK = kind; followId = id; lastRot = -99;
  var fr = kind === 'animal' ? entityRec(kind, id) : null; followMin = fr && isFin(fr.len) && fr.len > 0 ? clamp(fr.len * 1.3 + 4, 14, 36) : 14;
  if (cam.dist > 22 || cam.dist < followMin) cam.dist = followMin;
  clampCam();
}
function updateCamera(dt) {
  dt = isFin(dt) && dt > 0 ? dt : 0.016;
  clampCam();
  if (followK) {
    var rec = entityRec(followK, followId), arr = Z.state && Z.state[KIND_ARR[followK]], e = null;
    if (rec) e = rec.ent; else if (arr) e = findIn(arr, followId);
    if (!e || !isFin(e.x) || !isFin(e.z)) { followK = null; followId = null; }
    else {
      cam.target.x = e.x; cam.target.z = e.z;
      if (cam.dist < followMin && rec) {
        var ht = isFin(rec.ht) ? rec.ht : 1.5;
        view.ty += ((ht * 0.55) - view.ty) * (1 - Math.exp(-dt * 4));
        if (G.t - lastRot > 2.2 && isFin(rec.h)) {
          cam.yaw += wrapPI(rec.h + PI - cam.yaw) * (1 - Math.exp(-dt * 1.4));
          cam.pitch += (0.3 - cam.pitch) * (1 - Math.exp(-dt * 1.2));
        }
      } else view.ty += (0 - view.ty) * (1 - Math.exp(-dt * 4));
    }
  } else view.ty += (0 - view.ty) * (1 - Math.exp(-dt * 6));
  if (!isFin(panVx) || !isFin(panVz)) { panVx = 0; panVz = 0; }
  if (G.t - lastPan > 0.07 && (panVx * panVx + panVz * panVz) > 0.01) {
    cam.target.x += panVx * dt; cam.target.z += panVz * dt;
    var dec = Math.exp(-dt * 4.5); panVx *= dec; panVz *= dec;
  }
  clampCam();
  if (!isFin(view.x)) view.x = cam.target.x; if (!isFin(view.z)) view.z = cam.target.z;
  if (!isFin(view.ty)) view.ty = 0; if (!isFin(view.dist)) view.dist = cam.dist;
  if (!isFin(view.yaw)) view.yaw = cam.yaw; if (!isFin(view.pitch)) view.pitch = cam.pitch;
  var kT = 1 - Math.exp(-dt * (followK ? 7 : 11)), kZ = 1 - Math.exp(-dt * 9), kR = 1 - Math.exp(-dt * 11);
  view.x += (cam.target.x - view.x) * kT; view.z += (cam.target.z - view.z) * kT;
  view.dist += (cam.dist - view.dist) * kZ;
  view.yaw += wrapPI(cam.yaw - view.yaw) * kR;
  view.pitch += (cam.pitch - view.pitch) * kR;
  if (!isFin(view.x) || !isFin(view.z) || !isFin(view.ty) || !isFin(view.dist) || !isFin(view.yaw) || !isFin(view.pitch)) {
    view.x = cam.target.x; view.z = cam.target.z; view.ty = 0; view.dist = cam.dist; view.yaw = cam.yaw; view.pitch = cam.pitch;
  }
  var cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
  camera.position.set(view.x + Math.sin(view.yaw) * cp * view.dist, view.ty + sp * view.dist, view.z + Math.cos(view.yaw) * cp * view.dist);
  var lkx = view.x, lky = view.ty, lkz = view.z, fov = G.baseFov || camera.fov;
  camera.near = clamp(view.dist * 0.05, 0.25, 3); camera.far = 1100;
  if (SV.on || SV.blend > 0) {
    // street view: blend the orbit pose into the eye-level pose (and back, which restores the orbit camera exactly)
    SV.blend = clamp(SV.blend + (SV.on ? dt : -dt) / 0.7, 0, 1);
    if (SV.on) svStep(dt);
    var kb = SV.blend * SV.blend * (3 - 2 * SV.blend), P = svPose(), op = camera.position;
    if (isFin(P.x) && isFin(P.y) && isFin(P.z) && isFin(P.lx) && isFin(P.ly) && isFin(P.lz)) {
      op.set(lerp(op.x, P.x, kb), lerp(op.y, P.y, kb), lerp(op.z, P.z, kb));
      lkx = lerp(lkx, P.lx, kb); lky = lerp(lky, P.ly, kb); lkz = lerp(lkz, P.lz, kb);
      fov = lerp(fov, (SV.fov + Math.max(0, 1 - camera.aspect) * 32) * fin(SV.zoom, 1), kb); camera.near = lerp(camera.near, 0.1, kb);
    } else { SV.on = false; SV.blend = 0; }
  }
  camera.fov = isFin(fov) && fov > 1 ? fov : (G.baseFov || 42);
  camera.up.set(0, 1, 0);
  if (Z.CoasterWorld && Z.CoasterWorld.applyCamera && Z.CoasterWorld.applyCamera(camera, dt)) {
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  } else {
    camera.updateProjectionMatrix();
    camera.lookAt(lkx, lky, lkz);
    camera.updateMatrixWorld();
  }
  view3.set(view.x, view.ty, view.z);
  _vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  _fr.setFromProjectionMatrix(_vp);
}

/* ------------------------------------------------------------- street view */
// Eye-level walk-through. The orbit camera (cam/view) keeps its state untouched, so leaving blends back exactly.
// Heading convention: forward = (sin yaw, cos yaw) on the ground plane; yaw = PI looks "up" the park (towards -z, away from the gate).
var SV = { on: false, x: 56, z: 106, yaw: PI, pitch: 0, eye: 1.7, fov: 70, zoom: 1, blend: 0, gy: 0, vx: 0, vz: 0, fwd: 0, str: 0, turn: 0, run: false, bobT: 0, bob: 0, go: null, marker: null, mk: 0 };
function svBounds() {
  var m = Z.state && Z.state.map, i0 = 0, j0 = 0, i1 = N - 1, j1 = N - 1;
  if (m && typeof m.i0 === 'number') { i0 = m.i0; j0 = m.j0; i1 = m.i1; j1 = m.j1; }
  return { x0: i0 * T + 0.6, x1: (i1 + 1) * T - 0.6, z0: j0 * T + 0.6, z1: (j1 + 1) * T - 0.6 };
}
function svGround(x, z) {
  var y = groundY(x, z), s = Z.state, ti = Math.floor(x / T), tj = Math.floor(z / T);
  if (Z.MoatsWorld) { var bdy = Z.MoatsWorld.deckY(x, z); if (bdy !== null) return bdy + 0.05; }
  if (Z.BoatsWorld) { var pdy2 = Z.BoatsWorld.deckY(x, z); if (pdy2 !== null) return pdy2 + 0.05; }   // boats package: floating pontoons
  if (Z.RealmsWorld) { var rdy2 = Z.RealmsWorld.deckY(x, z); if (rdy2 !== null) return rdy2 + 0.05; }   // realms package: pier decks
  if (Z.RealmsWorld) { var rty = Z.RealmsWorld.tunnelY(x, z); if (rty !== null) return rty + 0.05; }   // realms package: the floor of an acrylic tunnel
  if (Z.MonoWorld) { var mny = Z.MonoWorld.svY(x, z); if (mny !== null) return mny; }   // monorail package: ride-along stands on the carriage floor
  if (Z.SafariWorld) { var sfy = Z.SafariWorld.svY(x, z); if (sfy !== null) return sfy; }   // safari package: ride-along stands on the truck or boat floor
  if (s && s.path && ti >= 0 && tj >= 0 && ti < N && tj < N && s.path[ti + tj * N]) y = Math.max(y, PY);
  var wl = waterLvlAt(x, z);
  return Math.max(y, wl > -50 ? wl : WATER_Y);
}
function svStep(dt) {
  var b = svBounds(), sp = SV.run ? 11 : 5, f = SV.fwd, st = SV.str, l = Math.max(1, Math.hypot(f, st)), tx = 0, tz = 0;
  SV.yaw = wrapPI(SV.yaw + SV.turn * dt * 1.7);
  var fx = Math.sin(SV.yaw), fz = Math.cos(SV.yaw), rx = -Math.cos(SV.yaw), rz = Math.sin(SV.yaw);
  if (f || st) { SV.go = null; tx = (fx * f + rx * st) / l * sp; tz = (fz * f + rz * st) / l * sp; }
  else if (SV.go) {
    var dx = SV.go.x - SV.x, dz = SV.go.z - SV.z, d = Math.sqrt(dx * dx + dz * dz);
    if (d < 0.25) SV.go = null; else { var v = clamp(d * 2.4, 2.5, SV.run ? 20 : 15); tx = dx / d * v; tz = dz / d * v; }
  }
  var k = 1 - Math.exp(-dt * (SV.go ? 6 : 10));
  SV.vx += (tx - SV.vx) * k; SV.vz += (tz - SV.vz) * k;
  var snx = clamp(SV.x + SV.vx * dt, b.x0, b.x1), snz = clamp(SV.z + SV.vz * dt, b.z0, b.z1);
  if (Z.MoatsWorld && Z.MoatsWorld.svBlocked(snx, snz)) { if (!Z.MoatsWorld.svBlocked(snx, SV.z)) { SV.vz = 0; snz = SV.z; } else if (!Z.MoatsWorld.svBlocked(SV.x, snz)) { SV.vx = 0; snx = SV.x; } else { SV.vx = SV.vz = 0; snx = SV.x; snz = SV.z; SV.go = null; } }   // moats: no walking through ditches
  SV.x = snx; SV.z = snz;
  var spd = Math.sqrt(SV.vx * SV.vx + SV.vz * SV.vz);
  SV.bobT += spd * dt * 1.6; SV.bob = Math.sin(SV.bobT) * 0.035 * Math.min(1, spd / 4);
  var gt = svGround(SV.x, SV.z);
  SV.gy += (gt - SV.gy) * (1 - Math.exp(-dt * 12));
  if (SV.marker) {
    if (SV.go) { SV.mk = Math.min(1, SV.mk + dt * 5); SV.marker.position.set(SV.go.x, svGround(SV.go.x, SV.go.z) + 0.08, SV.go.z); }
    else SV.mk = Math.max(0, SV.mk - dt * 4);
    SV.marker.visible = SV.mk > 0.01; var ps = 1 + 0.15 * Math.sin(G.t * 6); SV.marker.scale.set(ps, ps, ps); SV.marker.material.opacity = 0.85 * SV.mk;
  }
}
var _svP = { x: 0, y: 0, z: 0, lx: 0, ly: 0, lz: 0 };
function svPose() {
  var P = _svP, cp = Math.cos(SV.pitch), y = SV.gy + SV.eye + SV.bob;
  P.x = SV.x; P.y = y; P.z = SV.z;
  P.lx = SV.x + Math.sin(SV.yaw) * cp * 10; P.ly = y + Math.sin(SV.pitch) * 10; P.lz = SV.z + Math.cos(SV.yaw) * cp * 10;
  return P;
}
function setStreetView(on, x, z, yaw) {
  on = !!on;
  if (on) {
    var b = svBounds(), first = !SV.on;
    if (typeof x !== 'number' || typeof z !== 'number') { x = cam.target.x; z = cam.target.z; }
    SV.x = clamp(x, b.x0, b.x1); SV.z = clamp(z, b.z0, b.z1);
    if (first) { SV.yaw = typeof yaw === 'number' ? yaw : wrapPI(cam.yaw + PI); SV.pitch = -0.04; SV.vx = SV.vz = 0; SV.zoom = 1; SV.gy = svGround(SV.x, SV.z); SV.go = null; SV.fwd = SV.str = SV.turn = 0; }
    else if (typeof yaw === 'number') SV.yaw = yaw;
    SV.on = true;
    if (first && Z.bus) Z.bus.emit('streetview', true);
  } else if (SV.on) {
    SV.on = false; SV.go = null; SV.fwd = SV.str = SV.turn = 0;
    if (Z.bus) Z.bus.emit('streetview', false);
  }
}
function buildSVMarker() {
  var g = new THREE.RingGeometry(0.42, 0.62, 28); g.rotateX(-PI / 2);
  var m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, depthTest: false, fog: false }));
  m.renderOrder = 12; m.visible = false; m.frustumCulled = false; scene.add(m); SV.marker = m;
}

/* ----------------------------------------------------------------- picking */
var _v = new THREE.Vector3(), _rect = { left: 0, top: 0, width: 1, height: 1 };
function canvasRect() {
  return RENDER.canvasRect(renderer, _rect);
}
function pickGround(cx, cy) {
  if (!G.inited) return null;
  var r = canvasRect();
  camera.updateMatrixWorld();
  _v.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1, 0.5).unproject(camera);
  var ox = camera.position.x, oy = camera.position.y, oz = camera.position.z;
  var dx = _v.x - ox, dy = _v.y - oy, dz = _v.z - oz;
  if (dy > -1e-6) return null;
  // march the ray against the heightfield, then bisect the crossing
  var rl = Math.sqrt(dx * dx + dy * dy + dz * dz); dx /= rl; dy /= rl; dz /= rl;
  var t = Math.max(0, (9 - oy) / dy), tEnd = (-3.2 - oy) / dy, tp = t, hit = false, x = 0, z = 0, st = 0;
  for (; t <= tEnd && st < 1800; t += 0.35, st++) {
    x = ox + dx * t; z = oz + dz * t;
    if (x >= 0 && z >= 0 && x < W && z < W && oy + dy * t <= groundY(x, z)) { hit = true; break; }
    tp = t;
  }
  if (!hit) return null;
  for (var it = 0; it < 9; it++) {
    var tm = (tp + t) * 0.5; x = ox + dx * tm; z = oz + dz * tm;
    if (oy + dy * tm <= groundY(x, z)) t = tm; else tp = tm;
  }
  x = ox + dx * t; z = oz + dz * t;
  if (x < 0 || z < 0 || x >= W || z >= W) return null;
  var i = Math.floor(x / T), j = Math.floor(z / T), fx = x / T - i, fz = z / T - j;
  var dN = fz, dS = 1 - fz, dW = fx, dE = 1 - fx, m = Math.min(dN, dS, dW, dE), edge;
  if (m === dN) edge = { axis: 'x', i: i, j: j }; else if (m === dS) edge = { axis: 'x', i: i, j: j + 1 };
  else if (m === dW) edge = { axis: 'z', i: i, j: j }; else edge = { axis: 'z', i: i + 1, j: j };
  return { x: x, z: z, i: i, j: j, edge: edge };
}
var _pr = { x: 0, y: 0, w: 0, vis: false };
function projectPoint(x, y, z, out) {
  return RENDER.projectPoint(_vp, canvasRect(), x, y, z, out);
}
function pickEntity(cx, cy) {
  if (!G.inited || !Z.state) return null;
  var r = canvasRect();
  camera.updateMatrixWorld(); _vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  var touch = (typeof window !== 'undefined') && ('ontouchstart' in window || (navigator && navigator.maxTouchPoints > 0));
  var base = touch ? 40 : 26, pxPerUnit = (r.height * 0.5) / Math.tan(camera.fov * PI / 360);
  var best = null, bestS = 1, kinds = ['animal', 'staff', 'guest'], bonus = { animal: 0, staff: 0.06, guest: 0.14 };
  for (var ki = 0; ki < 3; ki++) {
    var kind = kinds[ki];
    ents[kind].forEach(function (rec) {
      if (!rec.vis_) return;
      projectPoint(rec.ent.x || 0, rec.gy + rec.ht * 0.5, rec.ent.z || 0, _pr);
      if (!_pr.vis) return;
      var rad = Math.max(base * (kind === 'guest' ? 0.85 : 1), pxPerUnit * rec.ht * 0.55 / _pr.w);
      var dx = _pr.x - cx, dy = _pr.y - cy, d = Math.sqrt(dx * dx + dy * dy), sc = d / rad + bonus[kind];
      if (d < rad && sc < bestS) { bestS = sc; best = { kind: kind, id: rec.id }; }
    });
  }
  if (Z.CoasterWorld && Z.CoasterWorld.pickTrain) {
    var ct = Z.CoasterWorld.pickTrain(cx, cy, projectPoint, pxPerUnit, base);
    if (ct) return ct;
  }
  if (best) {
    if (best.kind === 'guest') {
      var ge = ents.guest.get(best.id);
      if (ge && ge.ent && ge.ent.state === 'ride' && ge.ent.coasterTrain) return { kind: 'ctrain', id: ge.ent.coasterTrain };
    }
    return best;
  }
  var gp = pickGround(cx, cy), s = Z.state;
  if (gp) {
    var idx = gp.i + gp.j * N, oid = s.tileObj ? s.tileObj[idx] : 0;
    if (oid) return { kind: 'object', id: oid };
  }
  // tall buildings: test projected centres
  var bo = null, bd = 1e9;
  objRecs.forEach(function (rc) {
    if (rc.kind !== 'building') return;
    projectPoint(rc.x, 1.4, rc.z, _pr); if (!_pr.vis) return;
    var rad = Math.max(base, pxPerUnit * 1.6 * Math.max(rc.w, rc.h) / _pr.w * 0.6), dx = _pr.x - cx, dy = _pr.y - cy, d = Math.sqrt(dx * dx + dy * dy);
    if (d < rad && d < bd) { bd = d; bo = rc.id; }
  });
  if (bo) return { kind: 'object', id: bo };
  if (gp && s.tileEnc) { var eid = s.tileEnc[gp.i + gp.j * N]; if (eid) return { kind: 'enclosure', id: eid }; }
  return null;
}

/* ------------------------------------------------------------ events/reset */
function disposeGroup(grp) {
  if (!grp) return;
  grp.traverse(function (o) { if (o.geometry) o.geometry.dispose(); });
  root.remove(grp);
}
function rebuildGridForSize(targetN) {
  N = targetN; T = Z.TILE || 2; W = N * T; NCH = Math.ceil(N / CH); builtN = targetN;
  if (tMesh) { root.remove(tMesh); if (tGeo) tGeo.dispose(); tMesh = null; tGeo = null; }
  WLT = null; WLV = null; WLS = null; SEAM = null; SEAPREV = null; outerSig = null;
  if (outerMesh) { root.remove(outerMesh); outerMesh.geometry.dispose(); outerMesh = null; }
  if (oceanMesh) { root.remove(oceanMesh); oceanMesh.geometry.dispose(); oceanMesh = null; }
  if (waterMesh) { root.remove(waterMesh); waterMesh.geometry.dispose(); waterMesh = null; }
  if (wallMesh) { root.remove(wallMesh); wallMesh.geometry.dispose(); wallMesh = null; }
  horizonObjs.forEach(function (m) { root.remove(m); if (m.geometry) m.geometry.dispose(); }); horizonObjs.length = 0;
  forestObjs.forEach(function (m) { root.remove(m); if (m.dispose) m.dispose(); }); forestObjs.length = 0;
  wildObjs.forEach(function (m) { root.remove(m); if (m.dispose) m.dispose(); }); wildObjs.length = 0;
  disposeGroup(gateGrp); gateGrp = null;
  disposeGroup(causeGrp); causeGrp = null; ferryGrp = null;
  if (G.signMat) { G.signMat.dispose(); G.signMat = null; }
  if (TEX.sign) { TEX.sign.dispose(); TEX.sign = null; }
  clouds.forEach(function (cm) { root.remove(cm); if (cm.geometry) cm.geometry.dispose(); if (cm.material) cm.material.dispose(); }); clouds.length = 0;
  pathMeshes.forEach(disposeMesh); pathMeshes.length = 0;
  fenceMeshes.forEach(disposeMesh); fenceMeshes.length = 0;
  if (pathGroup) { root.remove(pathGroup); pathGroup = null; }
  if (fenceGroup) { root.remove(fenceGroup); fenceGroup = null; }
  buildTerrain();
  buildSurroundings();
  buildPathsFences();
  if (!SV.on) { SV.x = N; SV.z = N * 2 - 6; }
  clampCam();
}
function resetAll() {
  if (!G.inited) return;
  var targetN = Z.N || 56;
  if (builtN !== targetN || N !== targetN) rebuildGridForSize(targetN);
  terrDirty = null;
  terrainRange(0, 0, N - 1, N - 1);
  pathDirty.fill(1); fenceDirty.fill(1);
  objRecs.forEach(function (r) { removeRec(r); }); objRecs.clear();
  for (var t in pools) { root.remove(pools[t].mesh); } pools = {};
  clearEnts();
  fightClouds.forEach(disposeFightCloud); fightClouds.clear();
  clearBreakageFX();
  objDirty = true; G.poopSig = -1; G.litterSig = -1; G.ovTimer = 0;
  followK = null; followId = null;
  setPreview(null);
  pv.encId = null; rebuildEncHighlight();
  thoughtIdx = null;
  var s = Z.state;
  // keep camera on the zoo
  if (s) { G.fresh = true; }
}
function hookBus() {
  var b = Z.bus; if (!b || !b.on) return;
  b.on('gridsize', function (n) { N = n; T = Z.TILE || 2; W = N * T; NCH = Math.ceil(N / CH); });
  b.on('reset', resetAll);
  b.on('moats', function () { waterDirty = true; });
  b.on('terrain', function (r) {
    if (!r) r = { i0: 0, j0: 0, i1: N - 1, j1: N - 1 };
    if (!terrDirty) terrDirty = { i0: r.i0, j0: r.j0, i1: r.i1, j1: r.j1 };
    else { terrDirty.i0 = Math.min(terrDirty.i0, r.i0); terrDirty.j0 = Math.min(terrDirty.j0, r.j0); terrDirty.i1 = Math.max(terrDirty.i1, r.i1); terrDirty.j1 = Math.max(terrDirty.j1, r.j1); }
  });
  b.on('elev', function (r) {
    if (!r) r = { i0: 0, j0: 0, i1: N - 1, j1: N - 1 };
    var q = { i0: Math.max(0, r.i0 - 1), j0: Math.max(0, r.j0 - 1), i1: Math.min(N - 1, r.i1 + 1), j1: Math.min(N - 1, r.j1 + 1) };
    if (!terrDirty) terrDirty = q;
    else { terrDirty.i0 = Math.min(terrDirty.i0, q.i0); terrDirty.j0 = Math.min(terrDirty.j0, q.j0); terrDirty.i1 = Math.max(terrDirty.i1, q.i1); terrDirty.j1 = Math.max(terrDirty.j1, q.j1); }
    markRect(pathDirty, q.i0, q.j0, q.i1, q.j1, 1); markRect(fenceDirty, q.i0, q.j0, q.i1 + 1, q.j1 + 1, 1);
    elevTouched = true;
  });
  b.on('path', function (r) { if (!r) pathDirty.fill(1); else markRect(pathDirty, r.i0, r.j0, r.i1, r.j1, 1); });
  b.on('fence', function (e) {
    if (!e) { fenceDirty.fill(1); return; }
    if (e.axis === 'x') markRect(fenceDirty, e.i - 1, e.j - 1, e.i + 1, e.j, 1); else markRect(fenceDirty, e.i - 1, e.j - 1, e.i, e.j + 1, 1);
  });
  function dirtyFenceEv(ev) {
    var e = ev && ev.edge ? ev.edge : ev;
    if (!e || typeof e.i !== 'number' || typeof e.j !== 'number') { fenceDirty.fill(1); return; }
    if (e.axis === 'x') markRect(fenceDirty, e.i - 1, e.j - 1, e.i + 1, e.j, 1);
    else markRect(fenceDirty, e.i - 1, e.j - 1, e.i, e.j + 1, 1);
  }
  b.on('fenceBreach', dirtyFenceEv);
  b.on('fenceFixed', dirtyFenceEv);
  b.on('fences', function () { fenceDirty.fill(1); });
  b.on('power', function () { fenceDirty.fill(1); rebuildLamps(); });   // power package: wire colour and lamps follow the grid
  b.on('objectAdded', function () { objDirty = true; });
  b.on('objectRemoved', function () { objDirty = true; });
  b.on('animalRemoved', function (a) { if (a) removeEnt('animal', a.id); });
  b.on('guestRemoved', function (a) { if (a) removeEnt('guest', a.id); });
  b.on('staffRemoved', function (a) { if (a) removeEnt('staff', a.id); });
  b.on('enclosures', function () { G.poopSig = -1; if (pv.encId) rebuildEncHighlight(); });
  b.on('money', function (m) { if (m && typeof m.x === 'number' && typeof m.z === 'number') spawnMoney(m.delta, m.x, m.z); });
  b.on('birth', function (a) { if (a && typeof a.x === 'number') spawnEmote('heart', a.x, a.z, (entityRec('animal', a.id) ? entityRec('animal', a.id).ht : 1.5) + 0.6); });
  b.on('predation', function (e) { var p = e && (e.prey || e.predator); if (p && typeof p.x === 'number') spawnEmote('bite', p.x, p.z, (entityRec('animal', p.id) ? entityRec('animal', p.id).ht : 1.5) + 0.8); });
  b.on('fightStart', function (f) { if (f && typeof f.x === 'number') spawnEmote('fight', f.x, f.z, (f.size || 1.5) + 1.2); });
  b.on('hatch', function (e) { var a = e && e.ok && e.animal; if (a && typeof a.x === 'number') spawnEmote('heart', a.x, a.z, (entityRec('animal', a.id) ? entityRec('animal', a.id).ht : 1.5) + 0.6); });
  b.on('escape', function (a) { if (a && typeof a.x === 'number') spawnEmote('alert', a.x, a.z, (entityRec('animal', a.id) ? entityRec('animal', a.id).ht : 1.5) + 0.8); });
}

/* ------------------------------------------------------------------- frame */
function frame(dtReal) {
  if (!G.inited || G.lost) return;
  dtReal = isFin(dtReal) ? clamp(dtReal, 0, 0.1) : 0.016;
  G.t += dtReal; G.frameNo++;
  var s = Z.state, speed = s && typeof s.speed === 'number' ? s.speed : 1, dtGame = dtReal * speed;
  G.speed = speed;
  updateCamera(dtReal);
  ATM.context(view, W, SV, camera);
  if (G.shadows) ATM.updateSunTarget();
  ATM.updateWeather(dtReal);
  // atmosphere
  var tm = s && typeof s.time === 'number' ? s.time : 0.5;
  if (Math.abs(tm - G.lastTm) > 0.0003 || G.frameNo % 30 === 0 || G.lastTm === undefined || ATM.weatherDirty() || SV.blend > 0) { G.lastTm = tm; ATM.updateAtmosphere(); }
  ATM.updateRain(dtReal);
  ATM.frameUpdate();
  ATM.centerSky(camera);
  if (ferryGrp) { ferryGrp.position.y = Math.sin(G.t * 1.1) * 0.06; ferryGrp.rotation.z = Math.sin(G.t * 0.9) * 0.012; }
  for (var c = 0; c < clouds.length; c++) { var cm = clouds[c]; cm.position.x += cm.userData.sp * dtReal; if (cm.position.x > W + 170) cm.position.x = -240; }
  // dirty work
  if (terrDirty) { var r = terrDirty; terrDirty = null; terrainRange(r.i0, r.j0, r.i1, r.j1); }
  if (waterDirty) rebuildWater();
  processChunks();
  if (objDirty || (s && s.objects && s.objects.length !== objRecs.size)) syncObjects();
  if (G.lockdown) ATM.setLockdown(true, G.t);
  if (G.shDirty) writeStaticShadows();
  updateEntities(dtReal, dtGame);
  updateBuildings(dtGame);
  syncEggs(dtReal);
  syncFights(dtReal);
  updateBubbles();
  updateFloaters(dtReal);
  updateGrime(dtReal);
  updateLamps(dtReal);
  syncBreakageFX(dtReal);
  if (Z.PowerWorld) Z.PowerWorld.frame(dtReal);
  if (Z.RealmsWorld) Z.RealmsWorld.preRender(dtReal, SV);   // realms package: dome crackle, virtual-zone beacons, underwater tint in tunnels
  if (Z.CoasterWorld && Z.CoasterWorld.frame) Z.CoasterWorld.frame(dtReal, dtGame);
  if (Z.LiveFX && Z.LiveFX.frame) Z.LiveFX.frame(dtReal);
  updatePreview();
  renderer.render(scene, camera);
}

/* ------------------------------------------------------------------- API */
World.init = init; World.frame = frame; World.resize = resize;
World.pan = pan; World.rotate = rotate; World.zoom = zoom; World.focus = focus; World.follow = follow;
World.pickGround = pickGround; World.pickEntity = pickEntity;
World.setLockdown = function (on) { G.lockdown = !!on; if (!on) ATM.restoreLockdown(); };
World.setPreview = setPreview; World.highlightEnclosure = highlightEnclosure;
// additions (not in the contract)
World.groundY = groundY;
World.waterLevelAt = waterLvlAt;
World.objectBox = function (id) { var r = objRecs.get(id); if (!r || !r.group) return null; var b = new THREE.Box3().setFromObject(r.group); return { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z], pos: [r.group.position.x, r.group.position.y, r.group.position.z], w: r.w, h: r.h }; };
World.project = function (x, y, z) { var o = { x: 0, y: 0, w: 0, vis: false }; if (!G.inited) return o; _vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); return projectPoint(x, y, z, o); };
World.entityPos = function (kind, id) { var r = entityRec(kind, id); return r ? { x: fin(r.ent.x, 0), y: fin(r.gy, 0), z: fin(r.ent.z, 0), h: fin(r.ht, 1.5) } : null; };
World.setStreetView = setStreetView;
World.isStreetView = function () { return SV.on; };
World.svInput = function (fwd, strafe, run, turn) { SV.fwd = clamp(+fwd || 0, -1, 1); SV.str = clamp(+strafe || 0, -1, 1); SV.run = !!run; SV.turn = clamp(+turn || 0, -1, 1); };
World.svLook = function (dyaw, dpitch) { SV.yaw = wrapPI(SV.yaw + fin(dyaw, 0)); SV.pitch = clamp(SV.pitch + fin(dpitch, 0), -1.2, 1.2); };
World.svZoom = function (factor) { if (!isFin(factor) || factor <= 0) return; SV.zoom = clamp(SV.zoom * factor, 0.4, 1.15); };
World.svGoto = function (x, z) { if (!isFin(x) || !isFin(z)) return; var b = svBounds(); SV.go = { x: clamp(x, b.x0, b.x1), z: clamp(z, b.z0, b.z1) }; SV.fwd = SV.str = 0; };
// teleport (optionally turning to face lx,lz)
World.svJump = function (x, z, lx, lz) {
  if (!isFin(x) || !isFin(z)) return;
  var b = svBounds(); SV.x = clamp(x, b.x0, b.x1); SV.z = clamp(z, b.z0, b.z1); SV.vx = SV.vz = 0; SV.go = null; SV.gy = svGround(SV.x, SV.z);
  if (isFin(lx) && isFin(lz)) { SV.yaw = Math.atan2(lx - SV.x, lz - SV.z); SV.pitch = -0.05; }
};
World.svInfo = function () { return { on: SV.on, x: SV.x, z: SV.z, yaw: SV.yaw, pitch: SV.pitch, zoom: SV.zoom, blend: SV.blend, walking: !!SV.go || Math.abs(SV.vx) + Math.abs(SV.vz) > 0.3, bounds: svBounds() }; };
// weather (test hook): the renderer reads Z.state.weather every frame, this just forces an immediate look
World.weatherInfo = function () { return ATM ? ATM.weatherInfo() : RENDER.emptyWeatherInfo(); };
World.isFollowing = function () { return followK ? { kind: followK, id: followId } : null; };
World.info = function () { return { calls: renderer.info.render.calls, tris: renderer.info.render.triangles, geos: renderer.info.memory.geometries, tex: renderer.info.memory.textures, night: G.night, daylight: G.daylight, view: { x: view.x, z: view.z, dist: view.dist, yaw: view.yaw, pitch: view.pitch } }; };
World.snapCamera = function () { clampCam(); view.x = cam.target.x; view.z = cam.target.z; view.dist = cam.dist; view.yaw = cam.yaw; view.pitch = cam.pitch; };
World._G = G;
World.renderer = function () { return renderer; };
World.setQuality = function (pr, budget, opts) {
  if (pr) G.prCap = pr;
  if (budget) MESH_BUDGET = budget;
  if (opts) {
    if (opts.impostors !== undefined) { IMPOSTORS_ON = !!opts.impostors; G.impostors = IMPOSTORS_ON; }
    if (opts.shadows !== undefined) {
      G.shadows = !!opts.shadows;
      if (renderer && renderer.shadowMap) { renderer.shadowMap.enabled = G.shadows; renderer.shadowMap.needsUpdate = true; }
      if (ATM) ATM.setShadows(G.shadows);
      if (MAT.shadow) ATM.updateAtmosphere();
    }
    if (opts.farScale) {
      FAR.animal = Math.round(280 * opts.farScale); FAR.guest = Math.round(160 * opts.farScale); FAR.staff = Math.round(190 * opts.farScale);
      UPD_FAR.animal = Math.round(130 * opts.farScale); UPD_FAR.guest = Math.round(85 * opts.farScale); UPD_FAR.staff = Math.round(95 * opts.farScale);
    }
    if (opts.detail !== undefined) {
      if (G.detail !== opts.detail) instCache = {};
      G.detail = opts.detail;
      if (Z.Models && Z.Models.setDetail) Z.Models.setDetail(opts.detail);
    }
  }
  resize();
};
World.scene = function () { return scene; };
World.root = function () { return root; };
World.camera = function () { return camera; };
World.spawnMoney = spawnMoney;
World.spawnEmote = spawnEmote;
World.spawnText = spawnText;
})();


