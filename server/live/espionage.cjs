const { randomUUID } = require('node:crypto');
const { LobbyError } = require('./lobby.cjs');
const { createPark } = require('./park.cjs');
const { location } = require('./geography.cjs');

const MAX_LEVEL = 5;
const MAX_HEAT = 10;
const HEAT_DECAY_MS = 10 * 60e3;
const SABOTAGE_SHIELD_MS = 20 * 60e3;
const SABOTAGE_DURATION_MS = 5 * 60e3;
const SWEEP_DURATION_MS = 30 * 60e3;
const SWEEP_COST = 1200;
const INCIDENT_REPAIR_COST = 400;
const SECURITY_UPGRADE_BASE = 2500;
const OPS_UPGRADE_BASE = 3000;
const MAX_INCIDENTS = 20;
const MAX_LOG = 30;

const OPS_CATALOG = Object.freeze({
  recon: Object.freeze({
    id: 'recon',
    label: 'Industrial Recon',
    cost: 800,
    cooldownMs: 5 * 60e3,
    baseRisk: 0.15,
    description: "Reveals rival's hidden dossier (cash, rating, dino count, security level, top genomes, active research)."
  }),
  steal_dna: Object.freeze({
    id: 'steal_dna',
    label: 'Genome Heist',
    cost: 3000,
    cooldownMs: 15 * 60e3,
    baseRisk: 0.42,
    description: 'Siphons +18% genome progress on a species where target has higher completion (or +10% on a researched target species if tied).'
  }),
  poach_staff: Object.freeze({
    id: 'poach_staff',
    label: 'Poach Talent',
    cost: 2200,
    cooldownMs: 12 * 60e3,
    baseRisk: 0.35,
    description: "Delays target's active research job and awards a £1,200 recruitment/research bonus or reduces your active job time."
  }),
  sabotage: Object.freeze({
    id: 'sabotage',
    label: 'Facility Sabotage',
    cost: 2800,
    cooldownMs: 20 * 60e3,
    baseRisk: 0.45,
    description: "Creates a 5-minute sabotage incident at target's park (repairable for £400) and lightly dents guest mood/reputation. Respects 20-min shield."
  }),
  smear: Object.freeze({
    id: 'smear',
    label: 'Smear Campaign',
    cost: 1500,
    cooldownMs: 10 * 60e3,
    baseRisk: 0.25,
    description: "Dents target's park reputation slightly and grants your park a temporary marketing boost."
  })
});

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const round2 = value => Math.round(value * 100) / 100;
const clone = value => JSON.parse(JSON.stringify(value));

function clampRng(value) {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(0.999999999, value));
}

function defaultEspionageState() {
  return {
    securityLevel: 1,
    opsLevel: 1,
    sweepUntilMs: 0,
    heat: 0,
    heatUpdatedAtMs: 0,
    lastSabotagedAtMs: 0,
    cooldowns: {},
    intel: {},
    incidents: [],
    log: []
  };
}

function normalizeIncident(inc, nowMs) {
  if (!inc || typeof inc !== 'object') return null;
  const kind = inc.kind === 'sabotage' || inc.kind === 'spy_caught' ? inc.kind : 'sabotage';
  const atMs = Number.isFinite(inc.atMs) && inc.atMs >= 0 ? inc.atMs : 0;
  const expiresAtMs = Number.isFinite(inc.expiresAtMs) && inc.expiresAtMs >= 0 ? inc.expiresAtMs : 0;
  const expired = kind === 'sabotage' && expiresAtMs > 0 && nowMs >= expiresAtMs;
  const resolved = Boolean(inc.resolved) || expired;
  const out = {
    id: typeof inc.id === 'string' && inc.id ? inc.id : randomUUID(),
    kind,
    atMs,
    expiresAtMs,
    resolved,
    message: typeof inc.message === 'string' ? inc.message : ''
  };
  if (typeof inc.attackerName === 'string' && inc.attackerName) out.attackerName = inc.attackerName;
  if (Number.isFinite(inc.finePaid) && inc.finePaid >= 0) out.finePaid = inc.finePaid;
  return out;
}

function normalizeLogEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const outcome = entry.outcome === 'caught' || entry.outcome === 'intercepted' ? entry.outcome : 'success';
  const out = {
    id: typeof entry.id === 'string' && entry.id ? entry.id : randomUUID(),
    atMs: Number.isFinite(entry.atMs) && entry.atMs >= 0 ? entry.atMs : 0,
    op: typeof entry.op === 'string' ? entry.op : '',
    targetName: typeof entry.targetName === 'string' ? entry.targetName : '',
    outcome,
    summary: typeof entry.summary === 'string' ? entry.summary : ''
  };
  if (typeof entry.attackerName === 'string' && entry.attackerName) out.attackerName = entry.attackerName;
  if (entry.role === 'defense' || entry.role === 'offense') out.role = entry.role;
  return out;
}

function computeDecayedHeat(heat, heatUpdatedAtMs, nowMs) {
  const safeHeat = Number.isFinite(heat) ? clamp(heat, 0, MAX_HEAT) : 0;
  if (safeHeat <= 0) return { heat: 0, heatUpdatedAtMs: nowMs };
  if (!Number.isFinite(heatUpdatedAtMs) || heatUpdatedAtMs <= 0) {
    return { heat: safeHeat, heatUpdatedAtMs: nowMs };
  }
  const elapsed = Math.max(0, nowMs - heatUpdatedAtMs);
  const steps = Math.floor(elapsed / HEAT_DECAY_MS);
  if (steps <= 0) return { heat: safeHeat, heatUpdatedAtMs };
  const nextHeat = Math.max(0, safeHeat - steps);
  const nextUpdatedAtMs = nextHeat === 0 ? nowMs : heatUpdatedAtMs + steps * HEAT_DECAY_MS;
  return { heat: nextHeat, heatUpdatedAtMs: nextUpdatedAtMs };
}

function normalizeEspionageState(raw, nowMs = Date.now()) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const sec = Number.isInteger(src.securityLevel) ? clamp(src.securityLevel, 1, MAX_LEVEL) : 1;
  const ops = Number.isInteger(src.opsLevel) ? clamp(src.opsLevel, 1, MAX_LEVEL) : 1;
  const sweepUntilMs = Number.isFinite(src.sweepUntilMs) && src.sweepUntilMs > 0 ? src.sweepUntilMs : 0;
  const lastSabotagedAtMs = Number.isFinite(src.lastSabotagedAtMs) && src.lastSabotagedAtMs > 0 ? src.lastSabotagedAtMs : 0;
  const decayed = computeDecayedHeat(src.heat, src.heatUpdatedAtMs, nowMs);

  const cooldowns = {};
  if (src.cooldowns && typeof src.cooldowns === 'object' && !Array.isArray(src.cooldowns)) {
    for (const opKey of Object.keys(OPS_CATALOG)) {
      const readyAt = src.cooldowns[opKey];
      if (Number.isFinite(readyAt) && readyAt > 0) cooldowns[opKey] = readyAt;
    }
  }

  const intel = {};
  if (src.intel && typeof src.intel === 'object' && !Array.isArray(src.intel)) {
    for (const [memberId, entry] of Object.entries(src.intel)) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        intel[memberId] = clone(entry);
      }
    }
  }

  const incidents = Array.isArray(src.incidents)
    ? src.incidents.map(inc => normalizeIncident(inc, nowMs)).filter(Boolean).slice(0, MAX_INCIDENTS)
    : [];

  const log = Array.isArray(src.log)
    ? src.log.map(normalizeLogEntry).filter(Boolean).slice(0, MAX_LOG)
    : [];

  return {
    securityLevel: sec,
    opsLevel: ops,
    sweepUntilMs,
    heat: decayed.heat,
    heatUpdatedAtMs: decayed.heatUpdatedAtMs,
    lastSabotagedAtMs,
    cooldowns,
    intel,
    incidents,
    log
  };
}

function readCheckpoint(engine) {
  return JSON.parse(engine.checkpoint());
}

function adjustCash(state, delta) {
  const current = Number.isFinite(state.money) ? state.money : 0;
  state.money = round2(current + delta);
  if (state.finance && state.finance.today && typeof state.finance.today === 'object') {
    state.finance.today.other = round2((state.finance.today.other || 0) + delta);
  }
}

function pushIncident(esp, incident) {
  esp.incidents = [incident, ...esp.incidents].slice(0, MAX_INCIDENTS);
}

function pushLog(esp, entry) {
  esp.log = [entry, ...esp.log].slice(0, MAX_LOG);
}

function buildDossier(worldId, targetId, targetName, targetState, targetEsp, nowMs) {
  const genomesObj = targetState.research?.genomes || {};
  const topGenomes = Object.entries(genomesObj)
    .filter(([, progress]) => Number.isFinite(progress) && progress > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([species, progress]) => ({ species, progress: round2(progress) }));

  const activeJobs = Array.isArray(targetState.research?.jobs)
    ? targetState.research.jobs.map(job => ({
        kind: job.kind || 'research',
        species: job.species || null,
        site: job.site || null,
        hoursLeft: Math.round((Number(job.t) || 0) * 10) / 10
      }))
    : [];

  return {
    scannedAtMs: nowMs,
    parkName: targetName,
    region: targetState.liveRegion || location(worldId, targetId).region,
    cash: Math.round(Number(targetState.money) || 0),
    rating: round2(Number(targetState.rating) || 0),
    dinoCount: Array.isArray(targetState.animals) ? targetState.animals.length : 0,
    securityLevel: targetEsp.securityLevel,
    topGenomes,
    activeJobs
  };
}

function computeDetectionChance(op, actorEsp, targetEsp, nowMs) {
  const sweepActive = targetEsp.sweepUntilMs > nowMs;
  return clamp(
    op.baseRisk +
      targetEsp.securityLevel * 0.10 +
      (sweepActive ? 0.25 : 0) +
      actorEsp.heat * 0.05 -
      actorEsp.opsLevel * 0.06,
    0.05,
    0.90
  );
}

function espionageSummary(parkOrState, nowMs = Date.now()) {
  const state = parkOrState && parkOrState.s ? parkOrState.s : (parkOrState || {});
  const esp = normalizeEspionageState(state.liveEspionage, nowMs);
  const unresolved = esp.incidents.filter(inc => !inc.resolved);
  return {
    unresolvedIncidents: unresolved.length,
    unresolvedSabotage: unresolved.filter(inc => inc.kind === 'sabotage').length,
    unresolvedSpyCaught: unresolved.filter(inc => inc.kind === 'spy_caught').length,
    securityLevel: esp.securityLevel,
    opsLevel: esp.opsLevel,
    sweepActive: esp.sweepUntilMs > nowMs
  };
}

function espionageView(world, actorId, nowMs = Date.now()) {
  const actorEntry = world?.parks?.get(actorId);
  if (!actorEntry) throw new LobbyError(404, 'World not found');
  const actorCp = readCheckpoint(actorEntry.engine);
  const actorEsp = normalizeEspionageState(actorCp.s?.liveEspionage, nowMs);

  const targets = [];
  for (const [memberId, entry] of world.parks.entries()) {
    if (memberId === actorId) continue;
    const targetCp = readCheckpoint(entry.engine);
    const targetState = targetCp.s || {};
    targets.push({
      memberId,
      parkName: entry.name,
      region: targetState.liveRegion || location(world.id, memberId).region,
      open: Boolean(targetState.open),
      lastKnownIntel: actorEsp.intel[memberId] ? clone(actorEsp.intel[memberId]) : null
    });
  }

  const shieldUntilMs = actorEsp.lastSabotagedAtMs > 0
    ? actorEsp.lastSabotagedAtMs + SABOTAGE_SHIELD_MS
    : 0;

  return {
    serverNowMs: nowMs,
    securityLevel: actorEsp.securityLevel,
    opsLevel: actorEsp.opsLevel,
    sweepUntilMs: actorEsp.sweepUntilMs,
    sweepActive: actorEsp.sweepUntilMs > nowMs,
    heat: actorEsp.heat,
    lastSabotagedAtMs: actorEsp.lastSabotagedAtMs,
    shieldUntilMs,
    shieldActive: shieldUntilMs > nowMs,
    cooldowns: actorEsp.cooldowns,
    intel: actorEsp.intel,
    incidents: actorEsp.incidents,
    log: actorEsp.log,
    targets,
    catalog: {
      ops: clone(OPS_CATALOG),
      upgrades: {
        maxLevel: MAX_LEVEL,
        securityBaseCost: SECURITY_UPGRADE_BASE,
        opsBaseCost: OPS_UPGRADE_BASE,
        nextSecurityCost: actorEsp.securityLevel < MAX_LEVEL ? SECURITY_UPGRADE_BASE * (actorEsp.securityLevel + 1) : null,
        nextOpsCost: actorEsp.opsLevel < MAX_LEVEL ? OPS_UPGRADE_BASE * (actorEsp.opsLevel + 1) : null,
        sweepCost: SWEEP_COST,
        sweepDurationMs: SWEEP_DURATION_MS,
        incidentRepairCost: INCIDENT_REPAIR_COST
      }
    }
  };
}

function executeDefenseAction({ actorEntry, action, nowMs, makePark }) {
  const cp = readCheckpoint(actorEntry.engine);
  cp.s ||= {};
  const esp = normalizeEspionageState(cp.s.liveEspionage, nowMs);
  const cash = Number.isFinite(cp.s.money) ? cp.s.money : 0;

  let result;
  if (action.type === 'upgradeSecurity') {
    if (esp.securityLevel >= MAX_LEVEL) {
      throw new LobbyError(409, 'Security level is already at maximum');
    }
    const nextLevel = esp.securityLevel + 1;
    const cost = SECURITY_UPGRADE_BASE * nextLevel;
    if (cash < cost) throw new LobbyError(409, 'Insufficient funds to upgrade security');
    adjustCash(cp.s, -cost);
    esp.securityLevel = nextLevel;
    result = { ok: true, type: 'upgradeSecurity', securityLevel: nextLevel, cost };
  } else if (action.type === 'upgradeOps') {
    if (esp.opsLevel >= MAX_LEVEL) {
      throw new LobbyError(409, 'Covert Ops level is already at maximum');
    }
    const nextLevel = esp.opsLevel + 1;
    const cost = OPS_UPGRADE_BASE * nextLevel;
    if (cash < cost) throw new LobbyError(409, 'Insufficient funds to upgrade covert ops');
    adjustCash(cp.s, -cost);
    esp.opsLevel = nextLevel;
    result = { ok: true, type: 'upgradeOps', opsLevel: nextLevel, cost };
  } else if (action.type === 'counterIntelSweep') {
    const hasUnresolvedSabotage = esp.incidents.some(inc => inc.kind === 'sabotage' && !inc.resolved);
    if (esp.sweepUntilMs > nowMs && !hasUnresolvedSabotage) {
      return {
        result: {
          ok: false,
          reason: 'Counter-Intel Sweep is already active and no sabotage needs clearing.'
        },
        staged: null
      };
    }
    if (cash < SWEEP_COST) throw new LobbyError(409, 'Insufficient funds for Counter-Intel Sweep');
    adjustCash(cp.s, -SWEEP_COST);
    esp.sweepUntilMs = nowMs + SWEEP_DURATION_MS;
    let cleared = 0;
    esp.incidents = esp.incidents.map(inc => {
      if (inc.kind === 'sabotage' && !inc.resolved) {
        cleared++;
        return { ...inc, resolved: true };
      }
      return inc;
    });
    result = {
      ok: true,
      type: 'counterIntelSweep',
      sweepUntilMs: esp.sweepUntilMs,
      clearedIncidents: cleared,
      cost: SWEEP_COST
    };
  } else if (action.type === 'resolveIncident') {
    if (typeof action.incidentId !== 'string' || !action.incidentId.trim()) {
      throw new LobbyError(400, 'Invalid incident ID');
    }
    const idx = esp.incidents.findIndex(inc => inc.id === action.incidentId);
    if (idx === -1) throw new LobbyError(404, 'Incident not found');
    const targetInc = esp.incidents[idx];
    if (targetInc.resolved) throw new LobbyError(409, 'Incident is already resolved');
    const cost = targetInc.kind === 'sabotage' ? INCIDENT_REPAIR_COST : 0;
    if (cost > 0 && cash < cost) throw new LobbyError(409, 'Insufficient funds to repair incident');
    if (cost > 0) adjustCash(cp.s, -cost);
    esp.incidents[idx] = { ...targetInc, resolved: true };
    result = { ok: true, type: 'resolveIncident', incidentId: targetInc.id, cost };
  } else {
    throw new LobbyError(400, 'Unsupported espionage action');
  }

  cp.s.liveEspionage = esp;
  const staged = makePark({ save: JSON.stringify(cp) });
  return { result, staged };
}

function selectStealSpecies(actorGenomes, targetGenomes, rng) {
  const validKeys = Object.keys(targetGenomes).filter(sp =>
    Object.prototype.hasOwnProperty.call(actorGenomes, sp) &&
    Number.isFinite(targetGenomes[sp]) &&
    targetGenomes[sp] > 0 &&
    (actorGenomes[sp] || 0) < 100
  );
  if (validKeys.length === 0) return null;

  const higher = validKeys.filter(sp => targetGenomes[sp] > (actorGenomes[sp] || 0));
  if (higher.length > 0) {
    higher.sort((a, b) => (targetGenomes[b] - (actorGenomes[b] || 0)) - (targetGenomes[a] - (actorGenomes[a] || 0)) || a.localeCompare(b));
    return { species: higher[0], baseGain: 18 };
  }

  const tied = validKeys.filter(sp => targetGenomes[sp] === (actorGenomes[sp] || 0));
  if (tied.length === 0) return null;
  tied.sort();
  const idx = Math.floor(clampRng(rng()) * tied.length);
  return { species: tied[idx], baseGain: 10 };
}

function executeCovertOp({ world, actorId, opKey, targetMemberId, nowMs, rng, makePark }) {
  const op = OPS_CATALOG[opKey];
  if (!op) throw new LobbyError(400, 'Unknown covert operation');
  if (typeof targetMemberId !== 'string' || !targetMemberId.trim()) {
    throw new LobbyError(400, 'Target park is required');
  }
  if (targetMemberId === actorId) {
    throw new LobbyError(400, 'Cannot target your own park');
  }
  const actorEntry = world.parks.get(actorId);
  const targetEntry = world.parks.get(targetMemberId);
  if (!actorEntry || !targetEntry) {
    throw new LobbyError(404, 'Target park not found');
  }

  const actorCp = readCheckpoint(actorEntry.engine);
  const targetCp = readCheckpoint(targetEntry.engine);
  actorCp.s ||= {};
  targetCp.s ||= {};
  if (actorCp.s.gameOver) {
    throw new LobbyError(409, 'Cannot launch covert operations while park is in bankruptcy');
  }

  const actorEsp = normalizeEspionageState(actorCp.s.liveEspionage, nowMs);
  const targetEsp = normalizeEspionageState(targetCp.s.liveEspionage, nowMs);

  const readyAt = actorEsp.cooldowns[opKey] || 0;
  if (readyAt > nowMs) {
    throw new LobbyError(409, `${op.label} is on cooldown (${Math.ceil((readyAt - nowMs) / 1000)}s remaining)`);
  }

  if (opKey === 'sabotage' && targetEsp.lastSabotagedAtMs > 0 && (nowMs - targetEsp.lastSabotagedAtMs) < SABOTAGE_SHIELD_MS) {
    throw new LobbyError(409, 'Target park is protected by an active anti-sabotage shield');
  }

  const actorCash = Number.isFinite(actorCp.s.money) ? actorCp.s.money : 0;
  if (actorCash < op.cost) {
    throw new LobbyError(409, 'Insufficient funds for covert operation');
  }

  let stealCandidate = null;
  if (opKey === 'steal_dna') {
    const actorGenomes = actorCp.s.research?.genomes || {};
    const targetGenomes = targetCp.s.research?.genomes || {};
    stealCandidate = selectStealSpecies(actorGenomes, targetGenomes, rng);
    if (!stealCandidate) {
      throw new LobbyError(409, 'Target has no extractable genome data to steal');
    }
  }

  const detectionChance = computeDetectionChance(op, actorEsp, targetEsp, nowMs);
  const roll = clampRng(rng());
  const caught = roll < detectionChance;

  adjustCash(actorCp.s, -op.cost);
  actorEsp.cooldowns[opKey] = nowMs + op.cooldownMs;
  const previousHeat = actorEsp.heat;
  actorEsp.heat = clamp(previousHeat + (caught ? 2 : 1), 0, MAX_HEAT);
  actorEsp.heatUpdatedAtMs = previousHeat === 0 ? nowMs : actorEsp.heatUpdatedAtMs;

  let outcomeDetails = {};
  if (caught) {
    const fine = Math.min(Math.max(0, Math.floor(actorCp.s.money)), Math.round(op.cost * 0.5));
    adjustCash(actorCp.s, -fine);
    adjustCash(targetCp.s, fine);

    const caughtMessage = `Caught ${actorEntry.name} attempting ${op.label}! Collected £${fine} scandal compensation.`;
    pushIncident(targetEsp, {
      id: randomUUID(),
      kind: 'spy_caught',
      atMs: nowMs,
      expiresAtMs: 0,
      resolved: false,
      attackerName: actorEntry.name,
      finePaid: fine,
      message: caughtMessage
    });
    pushLog(actorEsp, {
      id: randomUUID(),
      atMs: nowMs,
      op: opKey,
      targetName: targetEntry.name,
      outcome: 'caught',
      summary: `Operative caught during ${op.label} against ${targetEntry.name}. Paid £${fine} scandal fine.`
    });
    pushLog(targetEsp, {
      id: randomUUID(),
      atMs: nowMs,
      op: opKey,
      targetName: actorEntry.name,
      attackerName: actorEntry.name,
      role: 'defense',
      outcome: 'intercepted',
      summary: caughtMessage
    });

    outcomeDetails = { caught: true, finePaid: fine, detectionChance: round2(detectionChance) };
  } else {
    let summary = `${op.label} succeeded against ${targetEntry.name}.`;

    if (opKey === 'recon') {
      const dossier = buildDossier(world.id, targetMemberId, targetEntry.name, targetCp.s, targetEsp, nowMs);
      actorEsp.intel[targetMemberId] = dossier;
      summary = `Compiled dossier on ${targetEntry.name} (Cash £${dossier.cash}, Security Lv.${dossier.securityLevel}).`;
      outcomeDetails = { dossier };
    } else if (opKey === 'steal_dna') {
      actorCp.s.research ||= { genomes: {}, jobs: [] };
      actorCp.s.research.genomes ||= {};
      const cur = actorCp.s.research.genomes[stealCandidate.species] || 0;
      const gain = round2(Math.min(stealCandidate.baseGain, 100 - cur));
      const nextProgress = round2(cur + gain);
      actorCp.s.research.genomes[stealCandidate.species] = nextProgress;
      summary = `Siphoned +${gain}% ${stealCandidate.species} genome data from ${targetEntry.name} (now ${nextProgress}%).`;
      outcomeDetails = { species: stealCandidate.species, gain, progress: nextProgress };
    } else if (opKey === 'poach_staff') {
      let delayedHours = 0;
      const targetJobs = targetCp.s.research?.jobs;
      if (Array.isArray(targetJobs) && targetJobs.length > 0) {
        const job = targetJobs[0];
        delayedHours = Math.max(2, Math.round((Number(job.total) || 6) * 0.35 * 10) / 10);
        job.t = Math.round(((Number(job.t) || 0) + delayedHours) * 10) / 10;
      }
      const actorJobs = actorCp.s.research?.jobs;
      let bonusCash = 0;
      let reducedHours = 0;
      if (Array.isArray(actorJobs) && actorJobs.length > 0) {
        const myJob = actorJobs[0];
        const before = Number(myJob.t) || 0;
        const after = Math.max(0.1, Math.round(before * 0.5 * 10) / 10);
        reducedHours = Math.round((before - after) * 10) / 10;
        myJob.t = after;
      } else {
        bonusCash = 1200;
        adjustCash(actorCp.s, bonusCash);
      }
      summary = `Poached talent from ${targetEntry.name}${delayedHours ? ` (delayed rival research by ${delayedHours}h)` : ''}${bonusCash ? ` and gained £${bonusCash} bonus` : ` and cut active research by ${reducedHours}h`}.`;
      outcomeDetails = { delayedHours, bonusCash, reducedHours };
    } else if (opKey === 'sabotage') {
      targetEsp.lastSabotagedAtMs = nowMs;
      pushIncident(targetEsp, {
        id: randomUUID(),
        kind: 'sabotage',
        atMs: nowMs,
        expiresAtMs: nowMs + SABOTAGE_DURATION_MS,
        resolved: false,
        message: 'Facility sabotage detected! Guest mood slightly disrupted for 5 minutes (repairable for £400).'
      });
      targetCp.s.reputation = round2(clamp((Number(targetCp.s.reputation) ?? 50) - 4, 0, 100));
      if (Array.isArray(targetCp.s.guests)) {
        for (const g of targetCp.s.guests) {
          if (!g || typeof g !== 'object') continue;
          if (Number.isFinite(g.happiness)) g.happiness = round2(clamp(g.happiness - 5, 0, 100));
          if (Number.isFinite(g.mood)) g.mood = round2(clamp(g.mood - 5, -100, 100));
        }
      }
      summary = `Sabotaged ${targetEntry.name} facilities (5-minute disruption).`;
      outcomeDetails = { shieldUntilMs: nowMs + SABOTAGE_SHIELD_MS };
    } else if (opKey === 'smear') {
      targetCp.s.reputation = round2(clamp((Number(targetCp.s.reputation) ?? 50) - 6, 0, 100));
      const existingDays = actorCp.s.marketing?.active ? (Number(actorCp.s.marketing.daysLeft) || 0) : 0;
      const nextDays = Math.min(5, existingDays + 3);
      actorCp.s.marketing = { active: true, daysLeft: nextDays };
      summary = `Ran smear campaign against ${targetEntry.name} and boosted own marketing (${nextDays} days).`;
      outcomeDetails = { marketingDaysLeft: nextDays };
    }

    pushLog(actorEsp, {
      id: randomUUID(),
      atMs: nowMs,
      op: opKey,
      targetName: targetEntry.name,
      outcome: 'success',
      summary
    });
    outcomeDetails.caught = false;
    outcomeDetails.detectionChance = round2(detectionChance);
  }

  actorCp.s.liveEspionage = actorEsp;
  targetCp.s.liveEspionage = targetEsp;

  const updatedParks = new Map([
    [actorId, makePark({ save: JSON.stringify(actorCp) })],
    [targetMemberId, makePark({ save: JSON.stringify(targetCp) })]
  ]);

  return {
    result: {
      ok: !caught,
      op: opKey,
      targetMemberId,
      targetName: targetEntry.name,
      outcome: caught ? 'caught' : 'success',
      ...outcomeDetails
    },
    updatedParks
  };
}

function executeEspionageAction({ world, actorId, action, nowMs = Date.now(), rng = Math.random, makePark = createPark }) {
  if (!world || !world.parks || !world.parks.has(actorId)) {
    throw new LobbyError(404, 'World not found');
  }
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    throw new LobbyError(400, 'Invalid espionage action');
  }

  if (['upgradeSecurity', 'upgradeOps', 'counterIntelSweep', 'resolveIncident'].includes(action.type)) {
    const { result, staged } = executeDefenseAction({
      actorEntry: world.parks.get(actorId),
      action,
      nowMs,
      makePark
    });
    return { result, updatedParks: staged ? new Map([[actorId, staged]]) : new Map() };
  }

  const opKey = action.type === 'launchOp' ? action.op : action.type;
  if (typeof opKey !== 'string' || !Object.prototype.hasOwnProperty.call(OPS_CATALOG, opKey)) {
    throw new LobbyError(400, 'Unsupported espionage action');
  }
  const targetMemberId = action.targetMemberId ?? action.targetId;
  return executeCovertOp({
    world,
    actorId,
    opKey,
    targetMemberId,
    nowMs,
    rng,
    makePark
  });
}

module.exports = {
  OPS_CATALOG,
  MAX_LEVEL,
  MAX_HEAT,
  HEAT_DECAY_MS,
  SABOTAGE_SHIELD_MS,
  SABOTAGE_DURATION_MS,
  SWEEP_DURATION_MS,
  SWEEP_COST,
  INCIDENT_REPAIR_COST,
  SECURITY_UPGRADE_BASE,
  OPS_UPGRADE_BASE,
  defaultEspionageState,
  normalizeEspionageState,
  computeDecayedHeat,
  computeDetectionChance,
  espionageSummary,
  espionageView,
  executeEspionageAction
};
