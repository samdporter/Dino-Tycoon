export function createWorldActions(document, world, { run, enterPark, openHq }) {
  const actions = document.createElement('div');
  actions.className = 'world-actions';
  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'enter-park-btn';
  play.textContent = 'Enter park';
  play.addEventListener('click', event => run(() => enterPark(world.id), event));
  const hq = document.createElement('button');
  hq.type = 'button';
  hq.className = 'secondary';
  hq.textContent = 'Company HQ';
  hq.addEventListener('click', event => run(() => openHq(world.id), event));
  actions.append(play, hq);
  return actions;
}

export function updateWorldInvitation(panel, input, invitation, worldId) {
  const visible = Boolean(invitation?.code && invitation.worldId === worldId);
  panel.hidden = !visible;
  input.value = visible ? invitation.code : '';
  return visible;
}

export async function enterWorldAfterMembership(operation, { beforeEnter, enterWorld, refresh }) {
  const result = await operation();
  if (beforeEnter) beforeEnter(result);
  if (typeof result?.id !== 'string' || !result.id) {
    await refresh();
    return { entered: false, location: 'worlds' };
  }
  try {
    return (await enterWorld(result.id)) === false
      ? { entered: false, location: 'hq' }
      : { entered: true, location: 'park' };
  } catch (error) {
    await refresh().catch(() => {});
    throw error;
  }
}
