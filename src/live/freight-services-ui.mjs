import { money, el, badge } from './commerce-helpers.mjs';

const ASSET_LABELS = {
  amber: 'Amber',
  egg: 'Egg',
  dinosaur: 'Dinosaur',
  commodity: 'Commodity'
};

function formatReliabilityText(entry, fallbackMap) {
  const raw = entry?.reliability ?? fallbackMap?.[entry?.carrierId];
  if (raw && typeof raw === 'object') {
    const pct = Math.round((raw.reliability ?? 0.5) * 100);
    const n = raw.resolvedCount ?? raw.sampleSize ?? raw.n ?? 0;
    return 'R ' + pct + '% (n=' + n + ')';
  }
  const pct = Math.round((typeof raw === 'number' ? raw : 0.5) * 100);
  const n = entry?.resolvedCount ?? entry?.reliabilityCount ?? entry?.sampleSize ?? entry?.n ?? 0;
  return 'R ' + pct + '% (n=' + n + ')';
}

/**
 * Creates the Carrier Tariffs & Competitive Freight panel controller.
 */
export function createFreightServicesPanel({
  root,
  api,
  onUpdate,
  onBooked,
  run: runProp,
  getWorld: getWorldProp,
  status: statusProp
} = {}) {
  const panel = root || document.getElementById('freight-panel');
  const run = runProp || (fn => fn());
  const status = statusProp || (() => {});
  let worldId = null;
  const getWorld = getWorldProp || (() => worldId);

  let data = null;

  let body = panel.querySelector('[data-panel-body]');
  if (!body) {
    body = el('div', null, 'panel-body');
    body.dataset.panelBody = 'true';
    panel.append(body);
  }
  body.replaceChildren();

  const intro = el('p', 'Publish standing carriage tariffs by cargo class and speed tier, compare published carrier reliability, and book competitive freight for unassigned shipments.', 'notice');
  const refreshBtn = el('button', 'Refresh freight services', 'secondary');
  refreshBtn.type = 'button';

  // Publish standing tariff form
  const tariffSection = el('section', null, 'commerce-subsection');
  tariffSection.append(el('h4', 'Publish standing tariff'));
  const tariffForm = document.createElement('form');

  const kindLabel = el('label', 'Asset kind');
  const kindSelect = document.createElement('select');
  kindSelect.name = 'assetKind';
  for (const [val, label] of Object.entries(ASSET_LABELS)) {
    kindSelect.add(new Option(label, val));
  }
  kindLabel.append(kindSelect);

  const tierLabel = el('label', 'Speed tier');
  const tierSelect = document.createElement('select');
  tierSelect.name = 'speedTier';
  tierSelect.add(new Option('Standard', 'standard'));
  tierSelect.add(new Option('Express', 'express'));
  tierLabel.append(tierSelect);

  const baseLabel = el('label', 'Base charge (£)');
  const baseInput = document.createElement('input');
  baseInput.name = 'baseCharge';
  baseInput.type = 'number';
  baseInput.min = '1';
  baseInput.max = '5000';
  baseInput.step = '1';
  baseInput.value = '20';
  baseInput.required = true;
  baseLabel.append(baseInput);

  const rateLabel = el('label', 'Rate per 100 km (£)');
  const rateInput = document.createElement('input');
  rateInput.name = 'ratePer100Km';
  rateInput.type = 'number';
  rateInput.min = '0';
  rateInput.max = '2000';
  rateInput.step = '1';
  rateInput.value = '15';
  rateInput.required = true;
  rateLabel.append(rateInput);

  const activeLabel = el('label', null, 'visit-toggle');
  const activeInput = document.createElement('input');
  activeInput.name = 'active';
  activeInput.type = 'checkbox';
  activeInput.checked = true;
  activeLabel.append(activeInput, document.createTextNode('Active tariff'));

  const submitBtn = el('button', 'Publish tariff');
  submitBtn.type = 'submit';
  tariffForm.append(kindLabel, tierLabel, baseLabel, rateLabel, activeLabel, submitBtn);
  tariffSection.append(tariffForm);

  // Published carrier services
  const servicesHeading = el('h4', 'Published carrier services');
  const servicesList = el('ul', null, 'commerce-list');

  // Competitive carrier booking
  const bookingHeading = el('h4', 'Competitive carrier booking');
  const bookingList = el('ul', null, 'commerce-list');

  body.append(intro, refreshBtn, tariffSection, servicesHeading, servicesList, bookingHeading, bookingList);

  function renderServices() {
    servicesList.replaceChildren();
    const activeServices = data?.services || [];
    const seenIds = new Set(activeServices.map(s => s.id).filter(Boolean));
    const inactiveMine = (data?.myServices || []).filter(s => !seenIds.has(s.id));
    const allServices = [...activeServices, ...inactiveMine];

    if (!allServices.length) {
      servicesList.append(el('li', 'No carrier services published yet.'));
      return;
    }

    for (const svc of allServices) {
      const li = document.createElement('li');
      const header = el('div', null, 'badge-row');
      const speed = svc.speedTier === 'express' ? 'Express' : 'Standard';
      header.append(
        el('strong', svc.carrierName || 'Carrier'),
        badge(ASSET_LABELS[svc.assetKind] || svc.assetKind),
        badge(speed, svc.speedTier === 'express' ? 'warning' : '')
      );
      if (svc.mine) header.append(badge('Your service', 'success'));
      if (svc.active === false) header.append(badge('Inactive', 'empty'));

      const tariffLine = el('p',
        money(svc.baseCharge) + ' + ' + money(svc.ratePer100Km) + '/100km' +
        (svc.availableVehicles !== null && svc.availableVehicles !== undefined
          ? ' · ' + svc.availableVehicles + ' vehicle(s) available'
          : '')
      );
      const reliabilityLine = el('p', 'Freight reliability: ' + formatReliabilityText(svc, data?.reliability));

      li.append(header, tariffLine, reliabilityLine);
      servicesList.append(li);
    }
  }

  function renderBookings() {
    bookingList.replaceChildren();
    const shipments = data?.activeShipments || [];
    if (!shipments.length) {
      bookingList.append(el('li', 'No unassigned shipments awaiting carrier booking.'));
      return;
    }

    for (const sh of shipments) {
      const li = document.createElement('li');
      const header = el('div', null, 'badge-row');
      header.append(
        el('strong', (ASSET_LABELS[sh.kind] || sh.kind) + ' · ' + sh.from + ' → ' + sh.to),
        badge((sh.km ?? 0) + ' km')
      );
      li.append(header);

      const npc = sh.comparison?.npcFallback;
      if (npc) {
        const npcCard = el('div', null, 'obligation-card');
        npcCard.append(
          el('strong', (npc.carrierName || 'NPC Freight') + ' (Fallback)'),
          el('p', money(npc.price) + ' · ' + npc.deliveryMinutes + ' min ETA · Standard')
        );
        li.append(npcCard);
      }

      const quotes = sh.comparison?.quotes || [];
      if (!quotes.length) {
        li.append(el('p', 'No competing player carrier quotes available.', 'notice'));
      } else {
        for (const q of quotes) {
          const card = el('div', null, 'obligation-card');
          const row = el('div', null, 'badge-row');
          const speed = q.speedTier === 'express' ? 'Express' : 'Standard';
          row.append(
            el('strong', q.carrierName || 'Carrier'),
            badge(speed, q.speedTier === 'express' ? 'warning' : '')
          );
          const detail = el('p',
            money(q.price) +
            ' · ' + q.deliveryMinutes + ' min ETA' +
            ' · Freight reliability: ' + formatReliabilityText(q, data?.reliability)
          );
          const bookBtn = el('button', 'Book carrier');
          bookBtn.type = 'button';
          bookBtn.addEventListener('click',event => run(async () => {
            const world = getWorld();
            if (!world) return;
            const result = await api.freightCommand(world, {
              type: 'bookService',
              shipmentId: sh.id,
              serviceId: q.serviceId
            });
            onUpdate?.(result);
            status('Carrier booked for shipment.');
            await refresh(world);
            await onBooked?.(result);
          }, event));
          card.append(row, detail, bookBtn);
          li.append(card);
        }
      }

      bookingList.append(li);
    }
  }

  function render() {
    renderServices();
    renderBookings();
  }

  async function refresh(explicitWorldId) {
    const world = explicitWorldId || getWorld();
    if (!world) return;
    worldId = world;
    const next = await api.freightServices(world);
    if ((explicitWorldId || getWorld()) !== world) return;
    data = next;
    render();
  }

  refreshBtn.addEventListener('click',event => run(() => refresh(), event));

  tariffForm.addEventListener('submit', event => {
    event.preventDefault();
    const world = getWorld();
    if (!world) return;
    const payload = {
      type: 'upsertService',
      assetKind: kindSelect.value,
      speedTier: tierSelect.value,
      baseCharge: Math.floor(Number(baseInput.value)),
      ratePer100Km: Math.floor(Number(rateInput.value)),
      active: Boolean(activeInput.checked)
    };
    run(async () => {
      const result = await api.freightCommand(world, payload);
      onUpdate?.(result);
      status('Carrier tariff published.');
      await refresh(world);
    }, event);
  });

  render();

  return {
    update(value) {
      if (value?.worldId) worldId = value.worldId;
      if (!value) {
        worldId = null;
        data = null;
        tariffForm.reset();
        activeInput.checked = true;
      }
      render();
    },
    refresh,
    clear() {
      data = null;
      if ('open' in panel) panel.open = false;
      render();
    }
  };
}
