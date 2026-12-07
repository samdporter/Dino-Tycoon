export const DEFAULT_DIG_SITES = [
  { id: 'morrison', name: 'Morrison Formation' },
  { id: 'european', name: 'Solnhofen and Weald Clay' },
  { id: 'gobi', name: 'Djadochta Formation' },
  { id: 'polar', name: 'Dinosaur Cove and Hanson Formation' },
  { id: 'gondwana', name: 'Kem Kem Beds' },
  { id: 'laramidia', name: 'Hell Creek Formation' }
];

export const money = n => '£' + Number(n || 0).toLocaleString('en-GB');

export function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}

export function badge(label, variant = '') {
  return el('span', label, variant ? 'badge badge-' + variant : 'badge');
}

export function sitesFromSnapshot(snapshot) {
  const sites = snapshot?.research?.sites;
  return Array.isArray(sites) && sites.length ? sites : DEFAULT_DIG_SITES;
}

export function siteName(id, snapshot) {
  if (!id) return 'Any dig site';
  return sitesFromSnapshot(snapshot).find(s => s.id === id)?.name || id;
}

export function populateSiteSelect(select, snapshot, firstOption = { value: '', label: 'Any dig site' }) {
  if (!select) return;
  const sites = sitesFromSnapshot(snapshot);
  const sig = JSON.stringify([firstOption, sites.map(s => [s.id, s.name])]);
  if (select.dataset.siteSig === sig) return;
  select.dataset.siteSig = sig;
  const previous = select.value;
  select.replaceChildren();
  if (firstOption) select.add(new Option(firstOption.label, firstOption.value));
  for (const site of sites) select.add(new Option(site.name, site.id));
  if ([...select.options].some(o => o.value === previous)) select.value = previous;
}

export function sampleMatchesSpec(sample, spec) {
  return Boolean(sample) &&
    (!spec.site || sample.site === spec.site) &&
    Number(sample.grade) >= Number(spec.minGrade ?? 1) &&
    (Boolean(spec.allowDegraded) || !sample.degraded);
}

export function formatSampleLabel(sample, snapshot) {
  return 'Sample #' + sample.id + ' · ' + siteName(sample.site, snapshot) +
    ' · Grade ' + sample.grade + (sample.degraded ? ' · Degraded' : '');
}

export function renderSamplePicker(container, samples, spec, snapshot) {
  const selected = new Set([...container.querySelectorAll('input:checked')].map(input => input.value));
  container.replaceChildren();
  const matching = (samples || []).filter(s => sampleMatchesSpec(s, spec));
  if (!matching.length) {
    container.append(el('span', 'No matching amber samples available.', 'notice'));
    return [];
  }
  const boxes = [];
  for (const sample of matching) {
    const label = document.createElement('label');
    label.className = 'tag-option';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = String(sample.id);
    input.checked = selected.has(input.value);
    label.append(input, document.createTextNode(formatSampleLabel(sample, snapshot)));
    container.append(label);
    boxes.push(input);
  }
  return boxes;
}

export function jumpToPanel(panelId) {
  const panel = document.getElementById(panelId);
  if (!panel) return null;
  if ('open' in panel) panel.open = true;
  panel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  return panel;
}
