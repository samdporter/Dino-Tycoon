// ===== 32-models-mods.js =====
// DNA package, render side: the `mods` hook. Wraps Z.Models.createAnimal so that
//   * donor-gene traits (Z.DATA.traits[].look, carried by the animal as ent.traits) and
//   * hybrid species (Z.DATA.animals[].look = {base, partner, seed})
// change how a model LOOKS without touching the species models. It never edits 30/31-models.
//
// createAnimal(id, { baby, sex, traits:[traitIds], seed, mods })  - `mods` can also be passed in directly:
//   mods = { tint:[r,g,b]   multiplies the vertex colours (palette shift; >1 brightens)
//            shift:1        chameleon: the tint cycles slowly through hues
//            glow:[r,g,b], glowK  bioluminescent patches, strength follows the night (glowK = daytime floor 0..1)
//            scale          overall size multiplier
//            crest|fan|frill|sail|spikes|spots|shell|ears : 1   add-on parts (adults only), attached to the head or the back
//          }
// Add-ons are built in rig units (units of the species hip height) from the real body profile, so they fit any dinosaur; models without a rig
// (marine reptiles, pterosaurs, modern animals) get them from their bounding box.
(function () {
  'use strict';
  var M = Z.Models; if (!M || !M.kit) return;
  var Kt = M.kit, T = Kt.T, B = Kt.B, mesh = Kt.mesh, grp = Kt.grp, profAt = Kt.profAt, clamp = Kt.clamp, lerp = Kt.lerp || function (a, b, t) { return a + (b - a) * t; }, mixHex = Kt.mixHex, shade = Kt.shade;
  var D = Z.DATA, PI = Math.PI, TAU = PI * 2, sin = Math.sin, cos = Math.cos, min = Math.min, max = Math.max;
  var orig = M.createAnimal, origIds = M.speciesIds;

  function sp(id) { for (var k = 0; k < D.animals.length; k++) if (D.animals[k].id === id) return D.animals[k]; return null; }
  function trait(id) { for (var k = 0; k < D.traits.length; k++) if (D.traits[k].id === id) return D.traits[k]; return null; }
  function hashStr(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
  function rnd(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function night() {   // same curve as the world's sky: 0 by day .. 1 in full dark
    var s = Z.state; if (!s || typeof s.time !== 'number') return 0;
    var t = s.time - Math.floor(s.time), e = sin((t - 0.25) * TAU), u = clamp((e + 0.22) / 0.26, 0, 1);
    return 1 - u * u * (3 - 2 * u);
  }
  function rgbToHex(c) {
    return (clamp(Math.round(c[0] * 255), 0, 255) << 16) |
           (clamp(Math.round(c[1] * 255), 0, 255) << 8) |
           clamp(Math.round(c[2] * 255), 0, 255);
  }

  // ---- 3-band palette of a species model (cached): used to transfer Parent B's skin & accent to a hybrid
  var palCache = {};
  function speciesPalette(id) {
    if (palCache[id]) return palCache[id];
    var pal = { belly: [0.68, 0.64, 0.54], mid: [0.52, 0.48, 0.38], back: [0.38, 0.34, 0.26], accent: 0xc8603a };
    try {
      var a = orig(id, { sex: 'm' }), best = null, bc = 0;
      if (a && a._I && a._I.bodyM && a._I.bodyM.geometry && a._I.bodyM.geometry.attributes && a._I.bodyM.geometry.attributes.position && a._I.bodyM.geometry.attributes.color) {
        best = a._I.bodyM;
      } else if (a && a.group) {
        a.group.traverse(function (o) {
          if (o.isMesh && o.geometry && o.geometry.attributes && o.geometry.attributes.position && o.geometry.attributes.color && o.geometry.attributes.position.count > bc) {
            bc = o.geometry.attributes.position.count; best = o;
          }
        });
      }
      if (best) {
        var pa = best.geometry.attributes.position, ca = best.geometry.attributes.color, n = ca.count, i;
        var minY = 1e9, maxY = -1e9;
        for (i = 0; i < n; i++) { var y = pa.getY(i); if (y < minY) minY = y; if (y > maxY) maxY = y; }
        var span = max(1e-4, maxY - minY);
        var bands = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], all = [0, 0, 0, 0];
        var bestChroma = -1, bestRGB = null;
        for (i = 0; i < n; i++) {
          var r = ca.getX(i), g = ca.getY(i), b = ca.getZ(i);
          var yn = (pa.getY(i) - minY) / span;
          var bi = yn < 0.35 ? 0 : (yn <= 0.70 ? 1 : 2);
          bands[bi][0] += r; bands[bi][1] += g; bands[bi][2] += b; bands[bi][3]++;
          all[0] += r; all[1] += g; all[2] += b; all[3]++;
          var mxC = max(r, g, b), mnC = min(r, g, b), ch = mxC - mnC;
          if (mxC > 0.18 && ch > bestChroma) { bestChroma = ch; bestRGB = [r, g, b]; }
        }
        if (a && a.group) {
          a.group.traverse(function (o) {
            if (!o.isMesh || !o.geometry || !o.geometry.attributes || !o.geometry.attributes.color) return;
            var oca = o.geometry.attributes.color, on = oca.count, st = max(1, (on / 120) | 0);
            for (var j = 0; j < on; j += st) {
              var rr2 = oca.getX(j), gg2 = oca.getY(j), bb2 = oca.getZ(j);
              var mx2 = max(rr2, gg2, bb2), mn2 = min(rr2, gg2, bb2), ch2 = mx2 - mn2;
              if (mx2 > 0.18 && ch2 > bestChroma) { bestChroma = ch2; bestRGB = [rr2, gg2, bb2]; }
            }
          });
        }
        var avg = all[3] ? [all[0] / all[3], all[1] / all[3], all[2] / all[3]] : [0.55, 0.5, 0.4];
        var bandCol = function (b) { return b[3] ? [b[0] / b[3], b[1] / b[3], b[2] / b[3]] : avg.slice(); };
        var belly = bandCol(bands[0]), mid = bandCol(bands[1]), back = bandCol(bands[2]);
        var backHex = rgbToHex(back);
        var accent = (bestRGB && bestChroma > 0.14) ? mixHex(backHex, rgbToHex(bestRGB), 0.7) : shade(backHex, 1.15);
        pal = { belly: belly, mid: mid, back: back, accent: accent };
      }
    } catch (e) { }
    return (palCache[id] = pal);
  }

  // ---- mods for an animal: hybrid look + gene looks
  function hybridMods(def) {
    var L = def.look, h = L.seed >>> 0, base = sp(L.base), par = sp(L.partner), m = {}, pal = speciesPalette(L.partner);
    m.hybBase = L.base;
    m.hybPartner = L.partner;
    m.hybPalette = pal;
    var o = h % 4; m[['crest', 'frill', 'spikes', 'sail'][o]] = 1;
    if ((h >> 3) % 3 === 0) m.spots = 1;
    if (base && par && base.size) m.scale = clamp(1 + (par.size / base.size - 1) * 0.35, 0.82, 1.25);
    m.col = pal.accent;   // ornament colour harmonized with Parent B
    return m;
  }
  function geneMods(traits, m) {
    var glowN = m.glow ? 1 : 0;
    for (var k = 0; k < traits.length; k++) {
      var t = trait(traits[k]), L = t && t.look; if (!L) continue;
      for (var key in L) {
        if (key === 'tint') m.tint = m.tint ? m.tint.map(function (v, i) { return clamp(v * L.tint[i], 0.5, 1.8); }) : L.tint.slice();
        else if (key === 'scale') m.scale = (m.scale || 1) * L.scale;
        else if (key === 'glow') {
          var gkNew = L.glowK === undefined ? 0.2 : L.glowK;
          if (!m.glow) {
            m.glow = L.glow.slice();
            m.glowK = gkNew;
            glowN = 1;
          } else {
            glowN++;
            for (var gi = 0; gi < 3; gi++) m.glow[gi] += (L.glow[gi] - m.glow[gi]) / glowN;
            m.glowK = max(m.glowK, gkNew);
          }
        }
        else m[key] = L[key];
      }
    }
    return m;
  }
  M.modsFor = function (speciesId, traits) {
    var s = sp(speciesId), m = s && s.hybrid && s.look ? hybridMods(s) : {};
    if (traits && traits.length) geneMods(traits, m);
    return Object.keys(m).length ? m : null;
  };

  // ---- anchors: where the add-ons go. u = unit scale of the build coordinates (1 for dinosaur rigs and 31-models-extra rigs)
  function headAnchor(headGrp, S) {
    var hs = (headGrp && headGrp.userData && headGrp.userData.hybridHead) || S;
    if (hs && hs.head && hs.head.len) {
      var hl0 = hs.head.len;
      return { hl: hl0, headTop: hl0 * 0.27, headZ: hl0 * 0.12 };
    }
    var hm = headGrp.children && headGrp.children[0];
    if (hm && hm.geometry) {
      if (!hm.geometry.boundingBox) hm.geometry.computeBoundingBox();
      var hb = hm.geometry.boundingBox;
      if (hb) {
        var hH = max(0.05, hb.max.y - hb.min.y), hW = max(0.04, hb.max.x - hb.min.x), hL = max(0.05, hb.max.z - hb.min.z);
        var hl = clamp(max(hH, hW) * 1.65, 0.14, 1.0);
        return { hl: hl, headTop: hb.max.y * 0.88, headZ: hb.min.z + min(hL, hl * 0.9) * 0.32 };
      }
    }
    return { hl: 0.4, headTop: 0.11, headZ: 0.05 };
  }
  function anchors(a) {
    var I = a._I;
    if (I && I.S && I.S.body && I.body && I.head) {
      var S = I.S, K = S.body.keys, z0 = K[0][0], z1 = K[K.length - 1][0], ha = headAnchor(I.head, S);
      return { u: 1, body: I.body, head: I.head, z0: z0, z1: z1, prof: function (z) { return profAt(K, clamp(z, z0, z1)); }, hl: ha.hl, headTop: ha.headTop, headZ: ha.headZ };
    }
    if (I && I.S && I.S.body && I.bank && I.head) {
      var Sp = I.S, Kp = Sp.body.keys, zp0 = Kp[0][0], zp1 = Kp[Kp.length - 1][0], hap = headAnchor(I.head, Sp);
      return { u: 1, body: I.bank, head: I.head, z0: zp0, z1: zp1, prof: function (z) { return profAt(Kp, clamp(z, zp0, zp1)); }, hl: hap.hl, headTop: hap.headTop, headZ: hap.headZ };
    }
    if (I && I.S && I.S.keys && I.segs && I.segs.length) {
      var Ss = I.S, Ks = Ss.keys, zTail = Ks[0][0], zNose = Ks[Ks.length - 1][0], p0 = Ss.cuts[0];
      var zMinW = Ss.cuts[1] !== undefined ? Ss.cuts[1] : zTail, zMaxW = zTail + (zNose - zTail) * 0.65;
      if (zMaxW < p0 + 0.1) zMaxW = p0 + (zNose - p0) * 0.45;
      var hz = p0 + (zNose - p0) * 0.58, prH = profAt(Ks, hz), hls = clamp(prH[1] * 2.4, 0.14, 1.0);
      return { u: 1, body: I.segs[0], head: I.segs[0], z0: zMinW - p0, z1: zMaxW - p0, prof: function (z) { return profAt(Ks, clamp(z + p0, zTail, zNose)); }, hl: hls, headTop: prH[2] + prH[1] * 0.92, headZ: hz - p0 };
    }
    var bb = new T.Box3().setFromObject(a.group), sz = new T.Vector3(); bb.getSize(sz);
    var u = max(0.1, sz.y), len = sz.z / u, cz = (bb.min.z + bb.max.z) / 2 / u, top = bb.max.y / u * 0.82, wid = sz.x / u * 0.4;
    return { u: u, body: a.group, head: a.group, z0: cz - len * 0.38, z1: cz + len * 0.38, prof: function () { return [wid, top * 0.3, top * 0.55]; }, hl: len * 0.25, headTop: top * 0.9, headZ: cz + len * 0.38 };
  }
  function topY(an, z) { var p = an.prof(z); return p[2] + p[1]; }

  // ---- add-on builders (return nothing; they draw into the builders gb (body) / gh (head))
  function build(an, m, rr) {
    var gb = B(), gh = B(), L = max(0.15, an.z1 - an.z0), fL = clamp(L, 0.25, 2.2), f = clamp(an.hl / 0.4, 0.3, 2.5), col = m.col || 0xc8603a, i, k, z, p, a;
    var hasB = false, hasH = false;
    if (m.fan) {   // peacock tail fan: layered beveled feather blades with ocellus eye-spots
      var y0 = topY(an, an.z0 + L * 0.12) * 0.8, Lf = clamp(L * 0.52, 0.22, 0.95), zf = an.z0 + L * 0.06, bw = Lf * 0.14;
      for (i = 0; i < 11; i++) {
        a = (i / 10 - 0.5) * 2.25;
        var tx = sin(a) * Lf, ty = y0 + cos(a) * Lf * 0.92, tz = zf - 0.08 * fL - Math.abs(a) * 0.04 * fL;
        var mx = tx * 0.5, my = y0 + (ty - y0) * 0.5, mz = (zf + tz) * 0.5;
        var bCol = i % 2 ? 0x1f8f7a : 0x2aa08a;
        gb.extrude([[0, -Lf * 0.48], [bw * 0.6, -Lf * 0.1], [bw, Lf * 0.34], [0, Lf * 0.52], [-bw, Lf * 0.34], [-bw * 0.6, -Lf * 0.1]], 0.01 * fL, mx, my, mz, [0.12, 0, -a], bCol, { axis: 'z', bev: 0.0025 * fL, taper: 0.85 });
        gb.sph(0.044 * fL, 0.056 * fL, 0.014 * fL, tx, ty, tz, 0xe8b030, { rot: [0, 0, -a], s: [7, 5] });
        gb.sph(0.030 * fL, 0.038 * fL, 0.017 * fL, tx, ty, tz - 0.004 * fL, 0x20a878, { rot: [0, 0, -a], s: [6, 4] });
        gb.sph(0.020 * fL, 0.026 * fL, 0.02 * fL, tx, ty, tz - 0.007 * fL, 0x1b3b8f, { rot: [0, 0, -a], s: [6, 4] });
      }
      hasB = true;
    }
    if (m.sail) {   // contoured curved neural-spined dorsal fin
      var poly = [], zS, topPts = [], botPts = [], nS = 8;
      for (i = 0; i < nS; i++) {
        var u = i / (nS - 1); zS = an.z0 + L * (0.14 + 0.70 * u); p = an.prof(zS);
        var hh = 0.16 * fL * (0.35 + 0.65 * sin(PI * u)), yb = p[2] + p[1] * 0.78, yt = p[2] + p[1] + hh;
        botPts.push([yb, zS]); topPts.push([yt, zS]);
      }
      for (i = 0; i < nS; i++) poly.push(topPts[i]);
      for (i = nS - 1; i >= 0; i--) poly.push(botPts[i]);
      gb.extrude(poly, 0.016 * fL, 0, 0, 0, [0, 0, 0], shade(col, 0.92), { axis: 'x', bev: 0.004 * fL });
      for (i = 0; i < nS; i++) {
        gb.tube([[0, botPts[i][0], botPts[i][1]], [0, topPts[i][0] + 0.012 * fL, topPts[i][1] - 0.018 * fL]], [0.011 * fL, 0.003 * fL], i % 2 ? col : shade(col, 1.25), { seg: 5, cap0: true, cap1: true });
      }
      hasB = true;
    }
    if (m.spikes) {   // bold double staggered dorsal osteoderm scute rows
      for (i = 0; i < 10; i++) {
        for (var ss = -1; ss <= 1; ss += 2) {
          var uSp = clamp((i + (ss > 0 ? 0.25 : -0.15)) / 9, 0, 1);
          z = an.z0 + L * (0.08 + 0.84 * uSp); p = an.prof(z);
          var sh = 0.072 * (0.65 + 0.35 * sin(PI * uSp)) * fL;
          var sxp = ss * p[0] * 0.26, sy0 = p[2] + p[1] * 0.86;
          gb.tube([[sxp, sy0, z], [sxp * 1.04, sy0 + sh * 0.58, z - sh * 0.16], [sxp * 1.06, sy0 + sh, z - sh * 0.36]], [0.019 * fL, 0.011 * fL, 0.0025 * fL], 0x4a4630, { seg: 5, steps: 2, cap0: true, cap1: true });
        }
      }
      hasB = true;
    }
    if (m.spots) {
      for (i = 0; i < 28; i++) { z = an.z0 + L * (0.07 + 0.86 * rr()); p = an.prof(z); a = (rr() - 0.5) * 2.6; var sr = (0.024 + 0.020 * rr()) * clamp(L, 0.45, 1.75); gb.sph(sr, sr, sr * 0.5, p[0] * sin(a) * 1.03, p[2] + p[1] * cos(a) * 1.03, z, 0x22140a, { s: [5, 4] }); }
      hasB = true;
    }
    if (m.mane) {   // fluffy arctic-white neck/shoulder winter fur ruff
      var zm = an.z0 + L * 0.84, pm = an.prof(zm);
      for (i = 0; i < 12; i++) {
        a = (i / 12) * TAU;
        var mCol = i % 2 ? 0xf0f4fa : 0xdce6f2;
        var mr = (0.042 + 0.014 * (i % 3 === 0 ? 1 : 0)) * fL;
        gb.sph(mr * 1.15, mr * 1.15, mr * 1.35, pm[0] * sin(a) * 0.96, pm[2] + pm[1] * cos(a) * 0.96, zm, mCol, { s: [6, 4] });
      }
      var zm2 = an.z0 + L * 0.72, pm2 = an.prof(zm2);
      for (i = 0; i < 9; i++) {
        a = (i / 8 - 0.5) * 2.4;
        var mCol2 = i % 2 ? 0xdce6f2 : 0xf0f4fa;
        gb.cone(0.032 * fL, 0.095 * fL, pm2[0] * sin(a) * 0.98, pm2[2] + pm2[1] * cos(a) * 0.98 + 0.015 * fL, zm2 - 0.02 * fL, mCol2, { seg: 5, rot: [-0.85, 0, -a * 0.65] });
      }
      hasB = true;
    }
    if (m.plumes) {   // swept ostrich feather plumes along flanks and tail base
      for (var spS = -1; spS <= 1; spS += 2) {
        for (i = 0; i < 5; i++) {
          var uP = i / 4; z = an.z0 + L * (0.26 + 0.34 * uP); p = an.prof(z);
          var pCol = i % 2 ? 0x3a3632 : 0xf2eee4;
          var x0 = spS * p[0] * 0.92, y0p = p[2] + p[1] * 0.32, plLen = (0.18 + 0.06 * sin(PI * uP)) * fL;
          gb.tube([
            [x0, y0p, z],
            [x0 + spS * 0.065 * fL, y0p + 0.05 * fL, z - plLen * 0.48],
            [x0 + spS * 0.095 * fL, y0p + 0.02 * fL, z - plLen]
          ], [0.016 * fL, 0.012 * fL, 0.003 * fL], pCol, { seg: 5, steps: 2, sx: 0.55, sz: 1.4, cap0: true, cap1: true });
        }
      }
      var ztb = an.z0 + L * 0.12, ptb = an.prof(ztb);
      for (i = 0; i < 5; i++) {
        a = (i / 4 - 0.5) * 1.4;
        var tbCol = i % 2 ? 0xf2eee4 : 0x3a3632;
        gb.extrude([[0, -0.02 * fL], [0.026 * fL, 0.06 * fL], [0.018 * fL, 0.18 * fL], [0, 0.22 * fL], [-0.018 * fL, 0.18 * fL], [-0.026 * fL, 0.06 * fL]],
          0.010 * fL, ptb[0] * sin(a) * 0.7, ptb[2] + ptb[1] * 0.85, ztb - 0.06 * fL, [-1.15, a * 0.4, -a * 0.5], tbCol, { axis: 'z', bev: 0.0025 * fL, taper: 0.75 });
      }
      hasB = true;
    }
    if (m.amphib) {   // vibrant glossy frog dorsal ridges & emerald/lime mottled markings
      for (var sa = -1; sa <= 1; sa += 2) {
        var rPts = [], rRad = [];
        for (i = 0; i < 6; i++) {
          var uA = i / 5; z = an.z0 + L * (0.14 + 0.72 * uA); p = an.prof(z);
          rPts.push([sa * p[0] * 0.42, p[2] + p[1] * 0.92, z]);
          rRad.push(0.016 * fL * (0.65 + 0.45 * sin(PI * uA)));
        }
        gb.tube(rPts, rRad, 0x38b848, { seg: 5, steps: 2, cap0: true, cap1: true });
      }
      for (i = 0; i < 16; i++) {
        z = an.z0 + L * (0.10 + 0.80 * rr()); p = an.prof(z); a = (rr() - 0.5) * 1.9;
        var ar = (0.020 + 0.018 * rr()) * fL;
        gb.sph(ar * 1.15, ar * 0.55, ar * 1.2, p[0] * sin(a) * 0.98, p[2] + p[1] * cos(a) * 0.98, z, i % 2 ? 0x9ce850 : 0x38b848, { s: [5, 4] });
      }
      hasB = true;
    }
    if (m.dorsalFin) {   // streamlined marine dorsal fin + side flipper ridges
      var zdf = an.z0 + L * 0.48, pdf = an.prof(zdf), ydf = pdf[2] + pdf[1] * 0.85, finH = 0.22 * fL;
      gb.extrude([
        [ydf - 0.02 * fL, zdf + 0.14 * fL],
        [ydf + finH * 0.58, zdf + 0.02 * fL],
        [ydf + finH, zdf - 0.11 * fL],
        [ydf + finH * 0.48, zdf - 0.08 * fL],
        [ydf - 0.02 * fL, zdf - 0.10 * fL]
      ], 0.024 * fL, 0, 0, 0, [0, 0, 0], function (x, y) { return y > ydf + finH * 0.55 ? 0x9eb2c4 : 0x6f8496; }, { axis: 'x', bev: 0.005 * fL, taper: 0.72 });
      for (var sf = -1; sf <= 1; sf += 2) {
        var zfr = an.z0 + L * 0.60, pfr = an.prof(zfr);
        gb.extrude([
          [0, 0.08 * fL],
          [sf * 0.14 * fL, -0.02 * fL],
          [sf * 0.16 * fL, -0.11 * fL],
          [sf * 0.02 * fL, -0.06 * fL]
        ], 0.014 * fL, sf * pfr[0] * 0.88, pfr[2] - pfr[1] * 0.22, zfr, [0, 0, sf * -0.25], 0x9eb2c4, { axis: 'y', bev: 0.003 * fL, taper: 0.8 });
      }
      hasB = true;
    }
    if (m.gullPlumes) {   // coastal white & slate-grey wing/back feather tufts
      for (var sg = -1; sg <= 1; sg += 2) {
        for (i = 0; i < 6; i++) {
          var uG = i / 5; z = an.z0 + L * (0.22 + 0.50 * uG); p = an.prof(z);
          var gCol = i < 3 ? 0x7c8a98 : 0xf4f6f8;
          gb.extrude([
            [0, -0.02 * fL],
            [0.022 * fL, 0.04 * fL],
            [0.014 * fL, 0.13 * fL],
            [0, 0.16 * fL],
            [-0.014 * fL, 0.13 * fL],
            [-0.022 * fL, 0.04 * fL]
          ], 0.009 * fL, sg * p[0] * 0.88, p[2] + p[1] * 0.55, z - 0.03 * fL, [-1.05, sg * 0.28, sg * -0.42], gCol, { axis: 'z', bev: 0.002 * fL, taper: 0.78 });
        }
      }
      hasB = true;
    }
    if (m.shell) {   // sculpted domed ridged carapace (lathe with ridgeN/ridgeA + marginal rim + dorsal keel)
      z = an.z0 + L * 0.46; p = an.prof(z);
      gb.lathe([
        [0.0, 1.0], [0.36, 0.94], [0.68, 0.74], [0.92, 0.40], [1.0, 0.10], [1.08, -0.02], [0.94, -0.07]
      ], function (x, y, zz, nx, ny) {
        return ny < 0.15 ? 0x4e3e1e : (y > p[2] + p[1] * 1.15 ? 0x8a7440 : 0x6e5a2e);
      }, { seg: 14, x: 0, y: p[2] + p[1] * 0.42, z: z, sx: p[0] * 1.38, sy: p[1] * 1.15, sz: L * 0.28, ridgeN: 10, ridgeA: 0.055 });
      gb.tube([[0, p[2] + p[1] * 0.8, z - L * 0.24], [0, p[2] + p[1] * 1.56, z], [0, p[2] + p[1] * 0.82, z + L * 0.24]], [0.02 * fL, 0.032 * fL, 0.02 * fL], 0x8a7440, { seg: 6, steps: 2, cap0: true, cap1: true });
      hasB = true;
    }
    if (m.crest) {   // swept curved tube crest plumes + beveled central fin
      for (i = 0; i < 5; i++) {
        var uC = i / 4, lean = 0.35 + 0.14 * i, ll = (0.22 + 0.09 * sin(PI * uC)) * f, cz0 = an.headZ + i * 0.018 * f;
        var sx0 = (i % 2 ? 0.008 : -0.008) * f;
        gh.tube([
          [sx0, an.headTop, cz0],
          [sx0 * 0.5, an.headTop + cos(lean) * ll * 0.58, cz0 - sin(lean) * ll * 0.45],
          [0, an.headTop + cos(lean) * ll, cz0 - sin(lean) * ll]
        ], [0.018 * f, 0.011 * f, 0.003 * f], i % 2 ? col : shade(col, 1.25), { seg: 6, steps: 2, cap0: true, cap1: true });
      }
      gh.extrude([[an.headTop, an.headZ + 0.06 * f], [an.headTop + 0.14 * f, an.headZ - 0.03 * f], [an.headTop + 0.12 * f, an.headZ - 0.16 * f], [an.headTop - 0.01 * f, an.headZ - 0.06 * f]], 0.014 * f, 0, 0, 0, [0, 0, 0], shade(col, 0.9), { axis: 'x', bev: 0.003 * f });
      hasH = true;
    }
    if (m.frill) {   // curved concave scalloped shield + edge osteoderm bosses
      var fPoly = [], nF = 12, rxF = 0.17 * f, ryF = 0.20 * f;
      for (i = 0; i < nF; i++) {
        a = (i / nF) * TAU;
        var rSc = (i % 2 === 0 ? 1.04 : 0.92);
        fPoly.push([sin(a) * rxF * rSc, cos(a) * ryF * rSc]);
      }
      var fy0 = an.headTop * 0.9 + 0.04 * f, fz0 = an.headZ - 0.02 * f;
      gh.extrude(fPoly, 0.018 * f, 0, fy0, fz0, [-0.42, 0, 0], col, { axis: 'z', bev: 0.005 * f, curveX: 1.3 / max(0.2, f), curveY: 0.9 / max(0.2, f) });
      for (i = 0; i < 9; i++) {
        a = (i / 8 - 0.5) * 2.5;
        gh.cone(0.013 * f, 0.05 * f, sin(a) * rxF * 1.02, fy0 + cos(a) * ryF * 0.95, fz0 - 0.04 * f + (sin(a) * sin(a)) * 0.02 * f, shade(col, 1.3), { seg: 4, rot: [-0.42, 0, -a * 0.8] });
      }
      hasH = true;
    }
    if (m.ears) {   // cupped curved extrude ears + inner pink hollow
      var ex = 0.06 * f, ey = an.headTop + 0.11 * f, ez = an.headZ, erx = 0.048 * f, ery = 0.145 * f;
      var ePoly = [[0, -ery], [erx * 0.9, -ery * 0.3], [erx * 0.8, ery * 0.45], [0, ery], [-erx * 0.8, ery * 0.45], [-erx * 0.9, -ery * 0.3]];
      var iPoly = [[0, -ery * 0.72], [erx * 0.56, -ery * 0.2], [erx * 0.48, ery * 0.34], [0, ery * 0.7], [-erx * 0.48, ery * 0.34], [-erx * 0.56, -ery * 0.2]];
      var cX = 4.5 / max(0.2, f), cY = 1.5 / max(0.2, f);
      for (k = -1; k <= 1; k += 2) {
        gh.extrude(ePoly, 0.016 * f, k * ex, ey, ez, [0.15, k * -0.18, -k * 0.22], 0x4a3a52, { axis: 'z', bev: 0.004 * f, curveX: cX, curveY: cY, taper: 0.88 });
        gh.extrude(iPoly, 0.008 * f, k * (ex + 0.002 * f), ey, ez + 0.006 * f, [0.15, k * -0.18, -k * 0.22], 0xd89aa6, { axis: 'z', bev: 0.002 * f, curveX: cX, curveY: cY, taper: 0.85 });
      }
      hasH = true;
    }
    if (m.antlers) {   // symmetrical branching stag antlers on head
      var antCol = function (x, y, z, nx, ny, nz, tf) { return mixHex(0x8c7352, 0xcbb48e, tf); };
      for (k = -1; k <= 1; k += 2) {
        gh.sph(0.022 * f, 0.015 * f, 0.022 * f, k * 0.045 * f, an.headTop, an.headZ - 0.02 * f, 0x8c7352, { s: [5, 4] });
        gh.tube([
          [k * 0.045 * f, an.headTop, an.headZ - 0.02 * f],
          [k * 0.095 * f, an.headTop + 0.10 * f, an.headZ - 0.06 * f],
          [k * 0.165 * f, an.headTop + 0.22 * f, an.headZ - 0.11 * f],
          [k * 0.195 * f, an.headTop + 0.34 * f, an.headZ - 0.05 * f],
          [k * 0.155 * f, an.headTop + 0.42 * f, an.headZ + 0.04 * f]
        ], [0.018 * f, 0.015 * f, 0.012 * f, 0.008 * f, 0.003 * f], antCol, { seg: 6, steps: 2, cap0: true, cap1: true });
        gh.tube([
          [k * 0.072 * f, an.headTop + 0.06 * f, an.headZ - 0.04 * f],
          [k * 0.092 * f, an.headTop + 0.14 * f, an.headZ + 0.05 * f],
          [k * 0.078 * f, an.headTop + 0.21 * f, an.headZ + 0.11 * f]
        ], [0.011 * f, 0.007 * f, 0.0025 * f], 0xcbb48e, { seg: 5, steps: 2, cap0: false, cap1: true });
        gh.tube([
          [k * 0.138 * f, an.headTop + 0.17 * f, an.headZ - 0.09 * f],
          [k * 0.155 * f, an.headTop + 0.26 * f, an.headZ - 0.01 * f],
          [k * 0.135 * f, an.headTop + 0.34 * f, an.headZ + 0.06 * f]
        ], [0.010 * f, 0.0065 * f, 0.0025 * f], 0xcbb48e, { seg: 5, steps: 2, cap0: false, cap1: true });
        gh.tube([
          [k * 0.182 * f, an.headTop + 0.29 * f, an.headZ - 0.075 * f],
          [k * 0.228 * f, an.headTop + 0.38 * f, an.headZ - 0.07 * f],
          [k * 0.238 * f, an.headTop + 0.45 * f, an.headZ - 0.01 * f]
        ], [0.009 * f, 0.006 * f, 0.0025 * f], 0xcbb48e, { seg: 5, steps: 2, cap0: false, cap1: true });
      }
      hasH = true;
    }
    return { gb: hasB ? gb : null, gh: hasH ? gh : null };
  }

  // ---- apply mods to a freshly built animal
  var matCache = {};
  function tintMat(src, tint) {
    var key = src.uuid + '|' + tint.map(function (v) { return Math.round(v * 20); }).join(',');
    if (matCache[key]) return matCache[key];
    var c = src.clone(); c.color.setRGB(src.color.r * tint[0], src.color.g * tint[1], src.color.b * tint[2]); c.userData.tint = true;
    return (matCache[key] = c);
  }
  function isUnder(obj, anc) {
    if (!anc) return false;
    var p = obj;
    while (p) { if (p === anc) return true; p = p.parent; }
    return false;
  }
  function ensureClonedColor(o) {
    if (!o.geometry || !o.geometry.attributes || !o.geometry.attributes.color) return null;
    if (!o.geometry.userData) o.geometry.userData = {};
    if (!o.geometry.userData._modCloned) {
      var g = o.geometry.clone(), ca = g.attributes.color;
      if (ca && ca.array) g.setAttribute('color', new T.BufferAttribute(new Float32Array(ca.array), ca.itemSize));
      g.userData = Object.assign({}, o.geometry.userData, { _modCloned: true });
      o.geometry = g;
    }
    return o.geometry.attributes.color;
  }
  var glowMats = {};
  function apply(a, m, opts) {
    var root = a.group, baby = !!(opts && opts.baby), seed = (opts && opts.seed) | 0, rr = rnd(hashStr('mods' + (m.glow ? 'g' : '') + (seed & 3))), live = [];
    var I = a._I, hk = baby ? 'b' : 'a';
    // 1. Real Head & Jaw Swap for 30-models.js dinosaur hybrids
    if (m.hybBase && m.hybPartner && Kt.dinoSpec && Kt.dinoParts && I && I.head && I.jaw && !(I.head.userData && I.head.userData.hybridHead)) {
      var SA = Kt.dinoSpec(m.hybBase), SB = Kt.dinoSpec(m.hybPartner);
      if (SA && SB && SB.head && SB.head.jaw) {
        var PB = Kt.dinoParts(SB, baby);
        if (PB && PB['head' + hk] && PB['jaw' + hk]) {
          for (var ci = I.head.children.length - 1; ci >= 0; ci--) {
            var ch = I.head.children[ci];
            if (ch !== I.jaw && ch.isMesh) I.head.remove(ch);
          }
          I.head.add(mesh(PB['head' + hk]));
          for (var ji = I.jaw.children.length - 1; ji >= 0; ji--) {
            if (I.jaw.children[ji].isMesh) I.jaw.remove(I.jaw.children[ji]);
          }
          I.jaw.add(mesh(PB['jaw' + hk]));
          I.jaw.position.set(0, SB.head.jaw[0], SB.head.jaw[1]);
          var baseLen = (SA.head && SA.head.len ? SA.head.len : 0.4) * (SA.head && SA.head.scale ? SA.head.scale : 1);
          var parLen = (SB.head && SB.head.len ? SB.head.len : 0.4) * (SB.head && SB.head.scale ? SB.head.scale : 1);
          var fit = clamp(baseLen / max(0.08, parLen), 0.55, 1.85);
          I.head.scale.setScalar((baby ? SA.bh : 1) * (SB.head.scale || 1) * fit);
          I.head.userData.hybridHead = SB;
          I.head.userData.hybridFit = fit;
        }
      }
    }
    // 2. Real Multi-Band Palette / Skin Transfer from Parent B (works for land dinos, sea reptiles, and flyers)
    if (m.hybPalette) {
      var pal = m.hybPalette, skipHead = (I && I.head && I.head.userData && I.head.userData.hybridHead) ? I.head : null;
      root.traverse(function (o) {
        if (!o.isMesh || isUnder(o, skipHead) || !o.geometry || !o.geometry.attributes || !o.geometry.attributes.position || !o.geometry.attributes.color) return;
        var ca = ensureClonedColor(o); if (!ca) return;
        var pa = o.geometry.attributes.position, n = min(pa.count, ca.count), i;
        if (!n) return;
        var minY = 1e9, maxY = -1e9, lumSum = 0;
        for (i = 0; i < n; i++) {
          var y = pa.getY(i); if (y < minY) minY = y; if (y > maxY) maxY = y;
          lumSum += 0.299 * ca.getX(i) + 0.587 * ca.getY(i) + 0.114 * ca.getZ(i);
        }
        var span = max(1e-4, maxY - minY), avgLum = max(0.08, lumSum / n);
        for (i = 0; i < n; i++) {
          var yn = (pa.getY(i) - minY) / span;
          var tr, tg, tb;
          if (yn < 0.45) {
            var t01 = yn / 0.45;
            tr = lerp(pal.belly[0], pal.mid[0], t01); tg = lerp(pal.belly[1], pal.mid[1], t01); tb = lerp(pal.belly[2], pal.mid[2], t01);
          } else {
            var t12 = (yn - 0.45) / 0.55;
            tr = lerp(pal.mid[0], pal.back[0], t12); tg = lerp(pal.mid[1], pal.back[1], t12); tb = lerp(pal.mid[2], pal.back[2], t12);
          }
          var r0 = ca.getX(i), g0 = ca.getY(i), b0 = ca.getZ(i);
          var lum0 = 0.299 * r0 + 0.587 * g0 + 0.114 * b0;
          var lumRatio = clamp(lum0 / avgLum, 0.15, 1.45);
          var contrast = yn > 0.72 ? 0.94 : (yn < 0.28 ? 1.06 : 1.0);
          var fC = lumRatio * contrast;
          ca.setXYZ(i, clamp(lerp(r0, tr * fC, 0.65), 0, 1), clamp(lerp(g0, tg * fC, 0.65), 0, 1), clamp(lerp(b0, tb * fC, 0.65), 0, 1));
        }
        ca.needsUpdate = true;
      });
    }
    if (m.scale) root.scale.multiplyScalar(m.scale);
    // 3. 3D add-ons & bioluminescence (applied to BOTH adults and babies)
    var an = anchors(a), parts = build(an, m, rr);
    if (parts.gb) { var bm = mesh(parts.gb.build()); bm.scale.setScalar(an.u); an.body.add(bm); }
    if (parts.gh) { var hm = mesh(parts.gh.build()); hm.scale.setScalar(an.u); an.head.add(hm); }
    if (m.glow) {   // glowing patches: unlit (basic) material whose colour follows the night
      var key = m.glow.map(function (v) { return Math.round(v * 100); }).join(',') + '|' + Math.round((m.glowK === undefined ? 0.2 : m.glowK) * 100);
      var gmat = glowMats[key];
      if (!gmat) { gmat = new T.MeshBasicMaterial({ color: 0xffffff }); gmat.userData.mod = true; glowMats[key] = gmat; }
      var gp = B(); var gr2 = rnd(hashStr('gl' + (seed & 3))), glScale = clamp(an.z1 - an.z0, 0.4, 1.6);
      for (var i = 0; i < 26; i++) { var z = an.z0 + (an.z1 - an.z0) * (0.04 + 0.92 * gr2()), p = an.prof(z), ang = (gr2() - 0.5) * 3.0, r = (0.018 + 0.022 * gr2()) * glScale; gp.sph(r, r, r * 0.6, p[0] * sin(ang) * 1.04, p[2] + p[1] * cos(ang) * 1.04, z, 0xffffff, { s: [5, 4] }); }
      var pm = mesh(gp.build(), gmat); pm.scale.setScalar(an.u); an.body.add(pm); live.push(gmat);
    }
    // 4. Vivid trait: saturation & brightness boost on cloned geometries
    if (m.vivid) {
      root.traverse(function (o) {
        if (!o.isMesh || (o.material && o.material.isMeshBasicMaterial)) return;
        var ca = ensureClonedColor(o); if (!ca) return;
        for (var vi = 0; vi < ca.count; vi++) {
          var vr = ca.getX(vi), vg = ca.getY(vi), vb = ca.getZ(vi), vavg = (vr + vg + vb) / 3;
          ca.setXYZ(vi,
            clamp((vavg + (vr - vavg) * 1.42) * 1.06, 0, 1),
            clamp((vavg + (vg - vavg) * 1.42) * 1.06, 0, 1),
            clamp((vavg + (vb - vavg) * 1.42) * 1.06, 0, 1)
          );
        }
        ca.needsUpdate = true;
      });
    }
    // 5. Palette tint & chameleon/emissive materials
    var tint = m.tint, own = null;
    if (m.shift || m.glow) own = [];
    if (tint || own) root.traverse(function (o) {
      if (!o.isMesh || !o.material || Array.isArray(o.material) || o.material.userData.mod) return;
      if (own) { var c = o.material.clone(); c.userData.mod = true; if (tint) c.color.setRGB(c.color.r * tint[0], c.color.g * tint[1], c.color.b * tint[2]); o.material = c; own.push({ m: c, r: c.color.r, g: c.color.g, b: c.color.b }); }
      else o.material = tintMat(o.material, tint);
    });
    var gk = m.glowK === undefined ? 0.2 : m.glowK, t0 = hashStr('shift' + seed) / 4294967296 * 6;
    var upd = a.update, tt = 0;
    a.update = function (dt, ent) {
      upd(dt, ent); tt += dt;
      if (m.shift && own) {   // chameleon: hue drifts; colours are scaled so the vivid hue dominates the original palette
        var h = (t0 + tt * 0.045) % 1, hr = clamp(Math.abs(h * 6 - 3) - 1, 0, 1), hg = clamp(2 - Math.abs(h * 6 - 2), 0, 1), hb = clamp(2 - Math.abs(h * 6 - 4), 0, 1);
        for (var q = 0; q < own.length; q++) own[q].m.color.setRGB(own[q].r * (0.45 + 1.5 * hr), own[q].g * (0.45 + 1.5 * hg), own[q].b * (0.45 + 1.5 * hb));
      }
      if (m.glow) {
        var s = gk + (1 - gk) * night(), g = m.glow;
        for (var w = 0; w < live.length; w++) live[w].color.setRGB(g[0] * (0.25 + 0.75 * s), g[1] * (0.25 + 0.75 * s), g[2] * (0.25 + 0.75 * s));
        if (own) for (var e = 0; e < own.length; e++) if (own[e].m.emissive) own[e].m.emissive.setRGB(g[0] * 0.34 * s, g[1] * 0.34 * s, g[2] * 0.34 * s);
      }
    };
    a.update(0.0001, { state: 'idle', speed: 0 });
    try {
      root.updateMatrixWorld(true);
      var bbH = new T.Box3().setFromObject(root);
      if (isFinite(bbH.max.y)) a.height = Math.max(0.2, bbH.max.y);
    } catch (e) { }
    return a;
  }

  M.applyMods = apply;
  M.createAnimal = function (id, opts) {
    opts = opts || {};
    var s = sp(id), isHy = !!(s && s.hybrid && s.look), tr = opts.traits;
    if (!isHy && !(tr && tr.length) && !opts.mods) return orig(id, opts);
    var m = opts.mods || M.modsFor(id, tr);
    var a = orig(isHy ? s.look.base : id, opts);
    if (!m || !a || !a.group) return a;
    try { return apply(a, m, opts); } catch (e) { return a; }
  };
  M.speciesIds = function () { var ids = origIds(); D.animals.forEach(function (a) { if (a.hybrid && ids.indexOf(a.id) < 0) ids.push(a.id); }); return ids; };
})();
