import { money, el, badge } from './commerce-helpers.mjs';

const OPS_ORDER = ['recon', 'steal_dna', 'poach_staff', 'sabotage', 'smear'];

const DEFAULT_OPS = {
  recon: {
    id: 'recon',
    label: 'Industrial Recon',
    cost: 800,
    cooldownMs: 5 * 60e3,
    baseRisk: 0.15,
    description: "Reveals rival's hidden dossier (cash, rating, dino count, security level, top genomes, active research)."
  },
  steal_dna: {
    id: 'steal_dna',
    label: 'Genome Heist',
    cost: 3000,
    cooldownMs: 15 * 60e3,
    baseRisk: 0.42,
    description: 'Siphons +18% genome progress on a species where target has higher completion (or +10% on a researched target species if tied).'
  },
  poach_staff: {
    id: 'poach_staff',
    label: 'Poach Talent',
    cost: 2200,
    cooldownMs: 12 * 60e3,
    baseRisk: 0.35,
    description: "Delays target's active research job and awards a £1,200 recruitment/research bonus or reduces your active job time."
  },
  sabotage: {
    id: 'sabotage',
    label: 'Facility Sabotage',
    cost: 2800,
    cooldownMs: 20 * 60e3,
    baseRisk: 0.45,
    description: "Creates a 5-minute sabotage incident at target's park (repairable for £400) and lightly dents guest mood/reputation. Respects 20-min shield."
  },
  smear: {
    id: 'smear',
    label: 'Smear Campaign',
    cost: 1500,
    cooldownMs: 10 * 60e3,
    baseRisk: 0.25,
    description: "Dents target's park reputation slightly and grants your park a temporary marketing boost."
  }
};

function formatCountdown(ms) {
  const remaining = Math.max(0, Number(ms) || 0);
  if (remaining <= 0) return 'Ready';
  const totalSec = Math.ceil(remaining / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? mins + 'm ' + String(secs).padStart(2, '0') + 's' : secs + 's';
}

function formatRegion(region) {
  if (!region) return 'Unknown region';
  return String(region).replace(/^\w/, c => c.toUpperCase());
}

function formatTimestamp(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  try {
    return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function formatSpeciesName(speciesId, snapshot) {
  if (!speciesId) return 'Unknown species';
  const found = snapshot?.catalog?.animals?.find(a => a.id === speciesId);
  if (found?.name) return found.name;
  return String(speciesId)
    .replaceAll('_', ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function estimateRisk(op, espData, target) {
  const base = Number(op?.baseRisk ?? 0.25);
  const knownSec = target?.lastKnownIntel?.securityLevel;
  const heat = Number(espData?.heat || 0);
  const opsLevel = Number(espData?.opsLevel || 1);
  const hasIntel = Number.isFinite(knownSec);
  const secLevel = hasIntel ? knownSec : 1;
  const risk = Math.max(0.05, Math.min(0.90, base + secLevel * 0.10 + heat * 0.05 - opsLevel * 0.06));
  return { pct: Math.round(risk * 100), estimated: hasIntel, raw: risk };
}

function riskBadgeVariant(rawRisk) {
  if (rawRisk <= 0.25) return 'covert-risk-low';
  if (rawRisk <= 0.45) return 'covert-risk-med';
  return 'covert-risk-high';
}

/**
 * Creates the Covert Ops & Counter-Intelligence War Room UI controller.
 */
export function createEspionageUi({ panel, api, state, run, onSnapshot, onFx } = {}) {
  const rootPanel = panel || document.getElementById('espionage-panel');
  const runAction = typeof run === 'function' ? run : fn => fn();

  let worldId = null;
  let snapshot = null;
  let espionageData = null;
  let timerId = null;
  let clockOffsetMs = 0;

  const nowMs = () => Date.now() + clockOffsetMs;
  const syncClockOffset = data => {
    if (Number.isFinite(data?.serverNowMs)) {
      clockOffsetMs = data.serverNowMs - Date.now();
    }
  };

  const readState = () => (typeof state === 'function' ? state() : state) || {};
  const getWorld = () => {
    const s = readState();
    return (typeof s.getWorld === 'function' ? s.getWorld() : s.worldId) || worldId;
  };
  const getSnapshot = () => {
    const s = readState();
    return (typeof s.getSnapshot === 'function' ? s.getSnapshot() : s.snapshot) || snapshot;
  };
  const notify = (msg, isError = false) => {
    const s = readState();
    if (typeof s.status === 'function') s.status(msg, isError);
  };
  const confirmOp = message => {
    const s = readState();
    if (typeof s.confirm === 'function') return s.confirm(message);
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      return Promise.resolve(window.confirm(message));
    }
    return Promise.resolve(true);
  };

  let body = null;
  if (rootPanel) {
    // Remove any static placeholder children outside .hq-card-head and [data-panel-body]
    for (const child of [...rootPanel.children]) {
      if (!child.classList.contains('hq-card-head') && child.dataset?.panelBody !== 'true') {
        child.remove();
      }
    }
    body = rootPanel.querySelector('[data-panel-body]');
    if (!body) {
      body = el('div', null, 'panel-body covert-war-room');
      body.dataset.panelBody = 'true';
      rootPanel.append(body);
    }
    body.replaceChildren();
  }

  function updateHeaderBadge() {
    if (!rootPanel) return;
    const headBadge = rootPanel.querySelector('#espionage-head-badge') || rootPanel.querySelector('.hq-card-head .badge');
    if (!headBadge) return;
    const snap = getSnapshot();
    const incidents = espionageData
      ? (espionageData.incidents || []).filter(i => !i.resolved).length
      : (snap?.espionageSummary?.unresolvedIncidents || 0);
    const sweepActive = espionageData
      ? Boolean(espionageData.sweepActive && espionageData.sweepUntilMs > nowMs())
      : Boolean(snap?.espionageSummary?.sweepActive);

    headBadge.className = 'badge';
    if (incidents > 0) {
      headBadge.textContent = incidents + (incidents === 1 ? ' Active Alert' : ' Active Alerts');
      headBadge.classList.add('badge-danger');
    } else if (sweepActive) {
      headBadge.textContent = 'Sweep Active';
      headBadge.classList.add('badge-success');
    } else if (espionageData) {
      headBadge.textContent = 'Ops Desk Ready';
      headBadge.classList.add('badge-warning');
    } else {
      headBadge.textContent = 'Ops Desk Standby';
      headBadge.classList.add('badge-empty');
    }
  }

  function stopCountdownTimer() {
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function startCountdownTimer() {
    stopCountdownTimer();
    if (!body || typeof setInterval !== 'function') return;
    const hasCountdowns = body.querySelector('[data-countdown-until]');
    if (!hasCountdowns) return;

    timerId = setInterval(() => {
      if (!body || !body.isConnected) {
        stopCountdownTimer();
        return;
      }
      const currentNowMs = nowMs();
      let expiredAny = false;
      for (const node of body.querySelectorAll('[data-countdown-until]')) {
        const untilMs = Number(node.dataset.countdownUntil || 0);
        const rem = untilMs - currentNowMs;
        if (rem <= 0) {
          expiredAny = true;
        } else {
          const prefix = node.dataset.countdownPrefix || '';
          const suffix = node.dataset.countdownSuffix || '';
          node.textContent = prefix + formatCountdown(rem) + suffix;
        }
      }
      if (expiredAny) {
        stopCountdownTimer();
        render();
      }
    }, 1000);
  }

  function describeOpSuccess(opKey, opLabel, targetName, result) {
    const snap = getSnapshot();
    if (opKey === 'recon') {
      return 'Recon complete: dossier compiled for ' + targetName + '.';
    }
    if (opKey === 'steal_dna') {
      const sp = formatSpeciesName(result?.species, snap);
      return 'Genome Heist succeeded: +' + (result?.gain ?? 0) + '% ' + sp + ' (now ' + (result?.progress ?? 0) + '%).';
    }
    if (opKey === 'poach_staff') {
      const parts = ['Talent poached from ' + targetName];
      if (result?.delayedHours) parts.push('delayed rival research by ' + result.delayedHours + 'h');
      if (result?.bonusCash) parts.push('gained ' + money(result.bonusCash) + ' bonus');
      else if (result?.reducedHours) parts.push('cut active research by ' + result.reducedHours + 'h');
      return parts.join(' · ') + '.';
    }
    if (opKey === 'sabotage') {
      return 'Facility sabotage executed at ' + targetName + ' (5-minute disruption).';
    }
    if (opKey === 'smear') {
      return 'Smear campaign hit ' + targetName + ' (marketing boosted to ' + (result?.marketingDaysLeft ?? 3) + ' days).';
    }
    return opLabel + ' succeeded against ' + targetName + '.';
  }

  function handleActionResponse(res, meta = {}) {
    if (res?.espionage) {
      espionageData = res.espionage;
      syncClockOffset(espionageData);
    }
    if (res?.ownPark) {
      onSnapshot?.(res);
    }

    const r = res?.result;
    if (meta.kind === 'op') {
      const { opKey, opLabel, targetName } = meta;
      if (r?.caught || r?.outcome === 'caught') {
        notify('Operative caught during ' + opLabel + ' against ' + targetName + '! Paid ' + money(r.finePaid || 0) + ' scandal fine.', true);
      } else {
        notify(describeOpSuccess(opKey, opLabel, targetName, r));
        const fxLabels = {
          recon: 'INTEL SECURED!',
          steal_dna: 'GENOME SIPHONED!',
          poach_staff: 'TALENT POACHED!',
          sabotage: 'SABOTAGE EXECUTED!',
          smear: 'CAMPAIGN LAUNCHED!'
        };
        onFx?.('celebration', { silent: true, label: fxLabels[opKey] || 'OP COMPLETE!' });
      }
    } else if (meta.kind === 'defense') {
      if (r?.ok === false) {
        notify(r.reason || r.msg || 'Defense action rejected.', true);
      } else if (meta.type === 'upgradeSecurity') {
        notify('Park security upgraded to Lv ' + (r?.securityLevel ?? '') + '/5.');
        onFx?.('celebration', { silent: true, label: 'SECURITY LV ' + (r?.securityLevel ?? '') + '!' });
      } else if (meta.type === 'upgradeOps') {
        notify('Covert Ops Desk upgraded to Lv ' + (r?.opsLevel ?? '') + '/5.');
        onFx?.('celebration', { silent: true, label: 'OPS DESK LV ' + (r?.opsLevel ?? '') + '!' });
      } else if (meta.type === 'counterIntelSweep') {
        const cleared = r?.clearedIncidents || 0;
        notify('Counter-Intel Sweep active for 30 minutes' + (cleared ? ' (' + cleared + ' sabotage cleared).' : '.'));
        onFx?.(cleared > 0 ? 'spyCaught' : 'celebration', { silent: true, label: cleared > 0 ? 'SWEEP CLEARED BREACH!' : 'SWEEP ACTIVE!' });
      } else if (meta.type === 'resolveIncident') {
        notify(r?.cost > 0 ? 'Sabotage repaired and incident cleared (' + money(r.cost) + ').' : 'Security incident acknowledged and cleared.');
        onFx?.('celebration', { silent: true, label: 'INCIDENT CLEARED!' });
      }
    }

    render();
  }

  async function dispatchEspionage(action, meta) {
    const world = getWorld();
    if (!world) return;
    const res = await api.espionageAction(world, action);
    handleActionResponse(res, meta);
  }

  function renderCommandStrip(esp, nowMs) {
    const strip = el('section', null, 'covert-command-strip');
    const upgrades = esp.catalog?.upgrades || {};
    const maxLevel = upgrades.maxLevel ?? 5;
    const secLevel = esp.securityLevel ?? 1;
    const opsLevel = esp.opsLevel ?? 1;
    const heat = Math.max(0, Math.min(10, Number(esp.heat || 0)));
    const sweepCost = upgrades.sweepCost ?? 1200;
    const sweepActive = Boolean(esp.sweepUntilMs > nowMs);
    const shieldActive = Boolean(esp.shieldUntilMs > nowMs);

    // 1. Security Level
    const secCard = el('article', null, 'covert-stat-card');
    const secHead = el('div', null, 'covert-stat-head');
    secHead.append(el('span', 'Security Posture', 'covert-stat-label'), el('strong', 'Lv ' + secLevel + '/' + maxLevel, 'covert-stat-value'));
    const secDesc = el('p', 'Increases rival spy detection by +' + (secLevel * 10) + '%.', 'covert-stat-note');
    secCard.append(secHead, secDesc);
    if (shieldActive) {
      const shieldPill = badge('Sabotage Shield Active', 'success');
      shieldPill.dataset.countdownUntil = String(esp.shieldUntilMs);
      shieldPill.dataset.countdownPrefix = 'Shield · ';
      shieldPill.textContent = 'Shield · ' + formatCountdown(esp.shieldUntilMs - nowMs);
      secCard.append(shieldPill);
    }
    const secBtn = el('button', upgrades.nextSecurityCost ? 'Upgrade Security (' + money(upgrades.nextSecurityCost) + ')' : 'Security Maxed', 'secondary covert-btn');
    secBtn.type = 'button';
    secBtn.disabled = !upgrades.nextSecurityCost;
    secBtn.addEventListener('click',event => runAction(() => dispatchEspionage({ type: 'upgradeSecurity' }, { kind: 'defense', type: 'upgradeSecurity' }), event));
    secCard.append(secBtn);

    // 2. Ops Desk Level
    const opsCard = el('article', null, 'covert-stat-card');
    const opsHead = el('div', null, 'covert-stat-head');
    opsHead.append(el('span', 'Ops Desk Clearance', 'covert-stat-label'), el('strong', 'Lv ' + opsLevel + '/' + maxLevel, 'covert-stat-value'));
    const opsDesc = el('p', 'Reduces your operatives’ detection risk by -' + (opsLevel * 6) + '%.', 'covert-stat-note');
    opsCard.append(opsHead, opsDesc);
    const opsBtn = el('button', upgrades.nextOpsCost ? 'Upgrade Ops Desk (' + money(upgrades.nextOpsCost) + ')' : 'Ops Desk Maxed', 'secondary covert-btn');
    opsBtn.type = 'button';
    opsBtn.disabled = !upgrades.nextOpsCost;
    opsBtn.addEventListener('click',event => runAction(() => dispatchEspionage({ type: 'upgradeOps' }, { kind: 'defense', type: 'upgradeOps' }), event));
    opsCard.append(opsBtn);

    // 3. Heat Meter
    const heatCard = el('article', null, 'covert-stat-card');
    const heatHead = el('div', null, 'covert-stat-head');
    heatHead.append(el('span', 'Operational Heat', 'covert-stat-label'), el('strong', heat + ' / 10', 'covert-stat-value'));
    const meter = el('div', null, 'covert-heat-meter');
    meter.setAttribute('role', 'meter');
    meter.setAttribute('aria-valuemin', '0');
    meter.setAttribute('aria-valuemax', '10');
    meter.setAttribute('aria-valuenow', String(heat));
    meter.setAttribute('aria-label', 'Operational heat ' + heat + ' out of 10');
    for (let i = 1; i <= 10; i++) {
      const pip = el('span', null, 'covert-heat-pip' + (i <= heat ? (heat >= 7 ? ' is-critical' : heat >= 4 ? ' is-warm' : ' is-lit') : ''));
      meter.append(pip);
    }
    const heatNote = el('p', heat === 0 ? 'Cold trail (+0% risk). Decays 1 pt / 10m.' : '+' + (heat * 5) + '% detection risk across ops. Decays 1 pt / 10m.', 'covert-stat-note');
    heatCard.append(heatHead, meter, heatNote);

    // 4. Counter-Intel Sweep
    const sweepCard = el('article', null, 'covert-stat-card');
    const sweepHead = el('div', null, 'covert-stat-head');
    const sweepStatus = el('strong', sweepActive ? formatCountdown(esp.sweepUntilMs - nowMs) : 'Standby', 'covert-stat-value');
    if (sweepActive) {
      sweepStatus.dataset.countdownUntil = String(esp.sweepUntilMs);
    }
    sweepHead.append(el('span', 'Counter-Intel Sweep', 'covert-stat-label'), sweepStatus);
    const sweepDesc = el('p', sweepActive ? 'Active perimeter sweep (+25% spy catch chance).' : 'Adds +25% detection for 30m and clears sabotage.', 'covert-stat-note');
    const sweepBtn = el('button', 'Run Sweep (' + money(sweepCost) + ')', 'covert-btn covert-btn-primary');
    sweepBtn.type = 'button';
    sweepBtn.addEventListener('click',event => runAction(() => dispatchEspionage({ type: 'counterIntelSweep' }, { kind: 'defense', type: 'counterIntelSweep' }), event));
    sweepCard.append(sweepHead, sweepDesc, sweepBtn);

    strip.append(secCard, opsCard, heatCard, sweepCard);
    return strip;
  }

  function renderIncidentsSection(esp, nowMs) {
    const section = el('section', null, 'covert-section covert-incidents-section');
    const incidents = Array.isArray(esp.incidents) ? esp.incidents : [];
    const unresolved = incidents.filter(inc => !inc.resolved);
    const resolved = incidents.filter(inc => inc.resolved);
    const repairCost = esp.catalog?.upgrades?.incidentRepairCost ?? 400;

    const head = el('div', null, 'covert-section-head');
    head.append(
      el('h4', 'Security Incidents & Breaches'),
      badge(unresolved.length > 0 ? unresolved.length + ' Unresolved' : 'Perimeter Clear', unresolved.length > 0 ? 'danger' : 'success')
    );
    section.append(head);

    if (!unresolved.length) {
      section.append(el('p', 'Perimeter secure — no active sabotage or unacknowledged breaches.', 'covert-calm-banner'));
    } else {
      const list = el('div', null, 'covert-incident-list');
      for (const inc of unresolved) {
        const isSabotage = inc.kind === 'sabotage';
        const card = el('article', null, 'covert-incident-card is-unresolved ' + (isSabotage ? 'is-sabotage' : 'is-spy-caught'));
        const top = el('div', null, 'badge-row');
        top.append(
          badge(isSabotage ? 'ACTIVE SABOTAGE' : 'SPY INTERCEPTED', isSabotage ? 'danger' : 'warning'),
          el('span', formatTimestamp(inc.atMs), 'covert-muted-time')
        );
        if (isSabotage && inc.expiresAtMs > nowMs) {
          const timerBadge = badge('Auto-clears in ' + formatCountdown(inc.expiresAtMs - nowMs), 'empty');
          timerBadge.dataset.countdownUntil = String(inc.expiresAtMs);
          timerBadge.dataset.countdownPrefix = 'Auto-clears in ';
          top.append(timerBadge);
        }
        const msg = el('p', inc.message || (isSabotage ? 'Facility sabotage detected.' : 'Foreign operative intercepted.'), 'covert-incident-msg');
        const btnLabel = isSabotage ? 'Repair & Clear (' + money(repairCost) + ')' : 'Acknowledge & Clear';
        const btn = el('button', btnLabel, isSabotage ? 'covert-btn covert-btn-danger' : 'secondary covert-btn');
        btn.type = 'button';
        btn.addEventListener('click',event => runAction(() => dispatchEspionage(
          { type: 'resolveIncident', incidentId: inc.id },
          { kind: 'defense', type: 'resolveIncident' }
        ), event));
        card.append(top, msg, btn);
        list.append(card);
      }
      section.append(list);
    }

    if (resolved.length) {
      const details = document.createElement('details');
      details.className = 'hq-subaccordion covert-resolved-details';
      details.append(el('summary', 'Resolved Security Incidents (' + resolved.length + ')'));
      const resList = el('ul', null, 'covert-log-list');
      for (const inc of resolved.slice(0, 8)) {
        const li = el('li', null, 'covert-log-item');
        const row = el('div', null, 'badge-row');
        row.append(
          badge(inc.kind === 'sabotage' ? 'Sabotage' : 'Spy Caught', 'empty'),
          badge('Resolved', 'success'),
          el('span', formatTimestamp(inc.atMs), 'covert-muted-time')
        );
        li.append(row, el('p', inc.message || 'Incident resolved.'));
        resList.append(li);
      }
      details.append(resList);
      section.append(details);
    }

    return section;
  }

  function renderDossier(dossier, snap) {
    const box = el('div', null, 'covert-dossier-box');
    const head = el('div', null, 'covert-dossier-head');
    head.append(
      el('span', 'RECONNED DOSSIER', 'covert-dossier-tag'),
      el('span', dossier.scannedAtMs ? 'Scanned ' + formatTimestamp(dossier.scannedAtMs) : 'Intel on file', 'covert-muted-time')
    );
    box.append(head);

    const metrics = el('div', null, 'covert-dossier-metrics');
    for (const [label, val] of [
      ['Cash', money(dossier.cash ?? 0)],
      ['Rating', String(dossier.rating ?? 0)],
      ['Dinosaurs', String(dossier.dinoCount ?? 0)],
      ['Security', 'Lv ' + (dossier.securityLevel ?? 1) + '/5']
    ]) {
      const m = el('div', null, 'covert-dossier-stat');
      m.append(el('span', label), el('strong', val));
      metrics.append(m);
    }
    box.append(metrics);

    const genomes = Array.isArray(dossier.topGenomes) ? dossier.topGenomes : [];
    const genomeText = genomes.length
      ? genomes.map(g => formatSpeciesName(g.species, snap) + ' (' + g.progress + '%)').join(', ')
      : 'No genome progress detected';
    const genomeLine = el('p', null, 'covert-dossier-line');
    genomeLine.append(el('strong', 'Top Genomes: '), document.createTextNode(genomeText));

    const jobs = Array.isArray(dossier.activeJobs) ? dossier.activeJobs : [];
    const jobsText = jobs.length
      ? jobs.map(j => (j.kind || 'research') + (j.species ? ' ' + formatSpeciesName(j.species, snap) : j.site ? ' @ ' + j.site : '') + ' (' + j.hoursLeft + 'h)').join(', ')
      : 'No active lab jobs';
    const jobsLine = el('p', null, 'covert-dossier-line');
    jobsLine.append(el('strong', 'Active Research: '), document.createTextNode(jobsText));

    box.append(genomeLine, jobsLine);
    return box;
  }

  function renderTargetsSection(esp, nowMs) {
    const section = el('section', null, 'covert-section covert-targets-section');
    const snap = getSnapshot();
    const targets = Array.isArray(esp.targets) ? esp.targets : [];
    const opsCatalog = esp.catalog?.ops || DEFAULT_OPS;
    const cooldowns = esp.cooldowns || {};

    const head = el('div', null, 'covert-section-head');
    head.append(
      el('h4', 'Rival Park Targets & Covert Operations'),
      badge(targets.length + (targets.length === 1 ? ' Rival' : ' Rivals'), targets.length ? 'warning' : 'empty')
    );
    section.append(head);

    if (!targets.length) {
      section.append(el('p', 'You are currently the only park in this world. Once rival companies join, their dossiers and covert operations will appear here.', 'covert-empty-state'));
      return section;
    }

    const grid = el('div', null, 'covert-target-grid');
    for (const target of targets) {
      const card = el('article', null, 'covert-target-card');
      const cardHead = el('div', null, 'covert-target-head');
      const identity = el('div', null, 'covert-target-identity');
      identity.append(el('h5', target.parkName), el('span', formatRegion(target.region), 'covert-region-tag'));
      cardHead.append(identity, badge(target.open ? 'Open' : 'Closed', target.open ? 'success' : 'empty'));
      card.append(cardHead);

      if (target.lastKnownIntel) {
        card.append(renderDossier(target.lastKnownIntel, snap));
      } else {
        card.append(el('p', 'CLASSIFIED — Run Industrial Recon to uncover intel.', 'covert-classified-box'));
      }

      const opsList = el('div', null, 'covert-ops-list');
      for (const opKey of OPS_ORDER) {
        const op = opsCatalog[opKey] || DEFAULT_OPS[opKey];
        if (!op) continue;
        const readyAt = Number(cooldowns[opKey] || 0);
        const remMs = Math.max(0, readyAt - nowMs);
        const onCooldown = remMs > 0;
        const risk = estimateRisk(op, esp, target);

        const row = el('div', null, 'covert-op-row');
        const info = el('div', null, 'covert-op-info');
        const titleLine = el('div', null, 'covert-op-title-line');
        titleLine.append(
          el('strong', op.label, 'covert-op-name'),
          el('span', money(op.cost), 'covert-cost-pill'),
          el('span', (risk.estimated ? 'Est. risk ' : 'Min. est. risk ') + risk.pct + '%', 'covert-risk-pill ' + riskBadgeVariant(risk.raw))
        );
        const desc = el('p', op.description, 'covert-op-desc');
        info.append(titleLine, desc);

        const btn = el('button', onCooldown ? 'Cooldown ' + formatCountdown(remMs) : op.label, 'covert-btn ' + (opKey === 'sabotage' ? 'covert-btn-danger' : 'covert-btn-primary'));
        btn.type = 'button';
        btn.disabled = onCooldown;
        if (onCooldown) {
          btn.dataset.countdownUntil = String(readyAt);
          btn.dataset.countdownPrefix = 'Cooldown ';
        }
        btn.addEventListener('click',event => runAction(async () => {
          const highRiskOrCost = op.cost >= 1500 || op.baseRisk >= 0.25;
          if (highRiskOrCost) {
            const fine = Math.round(op.cost * 0.5);
            const ok = await confirmOp(
              'Execute ' + op.label + ' against ' + target.parkName + ' for ' + money(op.cost) + '? ' +
              '(Risk ~' + risk.pct + '%; if caught, you pay an extra ' + money(fine) + ' scandal fine.)'
            );
            if (!ok) return;
          }
          await dispatchEspionage(
            { type: opKey, targetMemberId: target.memberId },
            { kind: 'op', opKey, opLabel: op.label, targetName: target.parkName }
          );
        }, event));

        row.append(info, btn);
        opsList.append(row);
      }

      card.append(opsList);
      grid.append(card);
    }

    section.append(grid);
    return section;
  }

  function renderMissionLog(esp) {
    const section = el('section', null, 'covert-section covert-log-section');
    const log = Array.isArray(esp.log) ? esp.log : [];
    const opsCatalog = esp.catalog?.ops || DEFAULT_OPS;

    const head = el('div', null, 'covert-section-head');
    head.append(el('h4', 'Mission Log'), badge(log.length + ' Entries', 'empty'));
    section.append(head);

    if (!log.length) {
      section.append(el('p', 'No covert operations logged yet.', 'covert-empty-state'));
      return section;
    }

    const list = el('ul', null, 'covert-log-list');
    for (const entry of log) {
      const isCaught = entry.outcome === 'caught';
      const isIntercepted = entry.outcome === 'intercepted';
      const li = el('li', null, 'covert-log-item ' + (isCaught ? 'is-caught' : 'is-success'));
      const row = el('div', null, 'badge-row');
      const opLabel = opsCatalog[entry.op]?.label || entry.op || 'Operation';
      const badgeLabel = isCaught ? 'CAUGHT' : isIntercepted ? 'INTERCEPTED' : 'SUCCESS';
      const badgeVariant = isCaught ? 'danger' : 'success';
      const whoLabel = isIntercepted
        ? 'Attacker: ' + (entry.attackerName || entry.targetName || 'Unknown')
        : 'Target: ' + (entry.targetName || 'Unknown');
      row.append(
        badge(badgeLabel, badgeVariant),
        el('strong', opLabel),
        el('span', whoLabel, 'covert-log-target'),
        el('span', formatTimestamp(entry.atMs), 'covert-muted-time')
      );
      li.append(row, el('p', entry.summary || ''));
      list.append(li);
    }
    section.append(list);
    return section;
  }

  function render() {
    updateHeaderBadge();
    if (!body) return;
    stopCountdownTimer();
    body.replaceChildren();

    const toolbar = el('div', null, 'covert-toolbar');
    toolbar.append(el('p', 'Deploy covert operatives, gather rival dossiers, and harden your perimeter. High-heat operations raise detection odds and trigger scandal fines if caught.', 'notice'));
    const refreshBtn = el('button', 'Refresh War Room', 'secondary covert-btn');
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click',event => runAction(() => refresh(), event));
    toolbar.append(refreshBtn);
    body.append(toolbar);

    if (!espionageData) {
      body.append(el('p', 'Connect to a world and open or refresh the War Room to load intelligence telemetry.', 'covert-empty-state'));
      return;
    }

    const currentNowMs = nowMs();
    body.append(
      renderCommandStrip(espionageData, currentNowMs),
      renderIncidentsSection(espionageData, currentNowMs),
      renderTargetsSection(espionageData, currentNowMs),
      renderMissionLog(espionageData)
    );
    startCountdownTimer();
  }

  async function refresh(explicitWorldId) {
    const world = explicitWorldId || getWorld();
    if (!world) return null;
    worldId = world;
    const data = await api.espionage(world);
    if ((explicitWorldId || getWorld()) !== world) return null;
    espionageData = data?.espionage || data || null;
    syncClockOffset(espionageData);
    if (data?.ownPark) {
      onSnapshot?.(data);
    }
    render();
    return espionageData;
  }

  function update(nextSnapshot) {
    snapshot = nextSnapshot || null;
    if (nextSnapshot?.worldId) worldId = nextSnapshot.worldId;
    if (!nextSnapshot) {
      worldId = null;
      espionageData = null;
      clockOffsetMs = 0;
      stopCountdownTimer();
      render();
      return;
    }
    updateHeaderBadge();
  }

  function clear() {
    espionageData = null;
    clockOffsetMs = 0;
    stopCountdownTimer();
    render();
  }

  render();

  return {
    refresh,
    update,
    clear,
    render,
    getData: () => espionageData
  };
}
