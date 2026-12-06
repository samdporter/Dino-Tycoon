import { config } from './config.mjs';
import { createApi } from './api.mjs';

const api = createApi(config);
const $ = id => document.getElementById(id);
let busy = false, activeWorld = null, latest = null, tile = null, viewerReady = false, poll = null;
function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}
function signedOut() {
  leavePark();
  api.clear();
  $('account').hidden = false;
  $('lobby').hidden = true;
  $('world-list').replaceChildren();
  $('user').textContent = '';
  $('invite-code').value = '';
  $('invitation').hidden = true;
  $('create-form').reset();
  $('join-form').reset();
}
async function run(work) {
  if (busy) return;
  busy = true;
  const buttons = [...document.querySelectorAll('button')];
  buttons.forEach(b => b.disabled = true);
  try { await work(); }
  catch (error) {
    if (error.status === 401 && $('account').hidden) signedOut();
    status(error.message || 'Something went wrong.', true);
  } finally {
    busy = false;
    buttons.forEach(b => b.disabled = false);
    $('build-path').disabled = !tile;
  }
}
async function refresh() {
  const worlds = await api.list();
  const list = $('world-list');
  list.replaceChildren();
  if (!worlds.length) {
    const li = document.createElement('li');
    li.textContent = 'No worlds yet. Create one or join a friend.';
    list.append(li);
    return;
  }
  for (const world of worlds) {
    const li = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = world.name;
    const detail = document.createElement('span');
    detail.textContent = world.parkName + ' · ' + (world.isHost ? 'Host' : 'Member') + ' · Up to ' + world.maxPlayers + ' players';
    const play = document.createElement('button');
    play.type = 'button';
    play.textContent = 'Open park';
    play.addEventListener('click', () => run(() => enterPark(world.id)));
    li.append(title, detail, play);
    list.append(li);
  }
}
// Only authenticated server snapshots enter the renderer. No local save is read or written.
function sendSnapshot() {
  if (viewerReady && latest) $('park-view').contentWindow.postMessage({
    type: 'park-snapshot', checkpoint: latest.ownPark
  }, location.origin);
}
function applySnapshot(snapshot) {
  latest = snapshot;
  const state = snapshot.ownPark.s;
  $('park-title').textContent = snapshot.parkName;
  $('park-stats').textContent = 'Balance: ' + Math.round(state.money).toLocaleString('en-GB', {style:'currency', currency:'GBP', maximumFractionDigits:0}) +
    ' · Staff: ' + state.staff.length + ' · World time: ' + Math.floor(snapshot.ticks / 20) + 's';
  $('park-members').textContent = snapshot.name + ' · Parks: ' + snapshot.members.join(', ');
  sendSnapshot();
}
function leavePark() {
  clearInterval(poll);
  poll = null;
  activeWorld = latest = tile = null;
  viewerReady = false;
  $('park').hidden = true;
  $('park-view').removeAttribute('src');
  $('tile').value = '';
  $('build-path').disabled = true;
}
async function enterPark(id) {
  const snapshot = await api.snapshot(id);
  activeWorld = id;
  $('lobby').hidden = true;
  $('park').hidden = false;
  applySnapshot(snapshot);
  $('park-view').src = 'live-park.html';
  status('Connected to world.');
  poll = setInterval(() => {
    if (!busy && activeWorld && !document.hidden) run(refreshPark);
  }, 10000);
}
async function refreshPark() {
  if (activeWorld) applySnapshot(await api.snapshot(activeWorld));
}
async function sendCommand(action) {
  if (!activeWorld) return;
  const response = await api.command(activeWorld, action);
  applySnapshot(response);
  status(response.result.ok ? 'Park updated and saved.' : (response.result.msg || 'Action rejected.'), !response.result.ok);
}
window.addEventListener('message', event => {
  if (!activeWorld || event.origin !== location.origin || event.source !== $('park-view').contentWindow) return;
  if (event.data?.type === 'viewer-ready') { viewerReady = true; sendSnapshot(); }
  if (event.data?.type === 'viewer-error') status('The 3D viewer could not render this park. Try reopening it.', true);
  if (event.data?.type === 'viewer-tile' && Number.isInteger(event.data.i) && Number.isInteger(event.data.j)) {
    tile = { i: event.data.i, j: event.data.j };
    $('tile').value = tile.i + ', ' + tile.j;
    $('build-path').disabled = busy;
  }
});
$('leave-park').addEventListener('click', () => run(async () => {
  leavePark();
  $('lobby').hidden = false;
  status('');
  await refresh();
}));
$('refresh-park').addEventListener('click', () => run(refreshPark));
$('path-form').addEventListener('submit', event => {
  event.preventDefault();
  const path = new FormData(event.currentTarget).get('path');
  if (tile) run(() => sendCommand({ type: 'placePath', ...tile, path }));
});
$('staff-form').addEventListener('submit', event => {
  event.preventDefault();
  const staff = new FormData(event.currentTarget).get('staff');
  run(() => sendCommand({ type: 'hireStaff', staff }));
});

$('auth-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const { email, password } = Object.fromEntries(new FormData(form));
  const signup = event.submitter?.value === 'signup';
  form.elements.password.value = '';
  run(async () => {
    status('');
    if (signup) {
      await api.signUp(email, password, new URL('live.html', location.href).href);
      status('Account request submitted. Check your email for a confirmation link, then return here and sign in.');
      return;
    }
    const user = await api.signIn(email, password);
    $('user').textContent = user.email || 'Signed in';
    $('account').hidden = true;
    $('lobby').hidden = false;
    await refresh();
    status('');
  });
});
$('create-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  run(async () => {
    if (!$('invitation').hidden && !confirm('Create another world? Copy the previous invitation before replacing it.')) return;
    const result = await api.create({ name: values.name, parkName: values.parkName, maxPlayers: Number(values.maxPlayers) });
    $('invite-code').value = result.invite;
    $('invitation').hidden = false;
    form.reset();
    status('World created. Save your invitation.');
    await refresh();
  });
});
$('join-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  run(async () => {
    await api.join(values);
    form.reset();
    status('World joined.');
    await refresh();
  });
});
$('refresh').addEventListener('click', () => run(async () => { await refresh(); status('Worlds refreshed.'); }));
$('sign-out').addEventListener('click', () => run(async () => {
  try { await api.signOut(); }
  finally { signedOut(); }
  status('Signed out.');
}));
$('copy-invite').addEventListener('click', () => run(async () => {
  try { await navigator.clipboard.writeText($('invite-code').value); status('Invitation copied.'); }
  catch { $('invite-code').select(); status('Select and copy the invitation manually.'); }
}));
// Confirmation links may include a session fragment. This preview uses an
// explicit sign-in rather than storing credentials or tokens in browser storage.
if (location.hash) {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const message = fragment.get('error_description');
  history.replaceState(null, '', location.pathname + location.search);
  status(message || 'Return to sign in after confirming your email.', Boolean(message));
}
