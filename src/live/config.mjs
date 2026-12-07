// Public configuration only. Never put a Supabase secret key here.
// For self-hosting, change these URLs and update the connect-src in live.html.
export const config = Object.freeze({
  supabaseUrl: 'https://ewpczljprkpgflasqlff.supabase.co',
  publishableKey: 'sb_publishable_Gh_0NRIxf4PkF3H6B0mVpw_zigckCXc',
  lobbyUrl: 'https://ewpczljprkpgflasqlff.supabase.co/functions/v1/dino-lobby',
  // Local development stays local; the official Pages site uses the hosted preview.
  simulationUrl: ['localhost', '127.0.0.1'].includes(location.hostname)
    ? 'http://127.0.0.1:8787'
    : location.hostname === 'samdporter.github.io' ? 'https://dino-live.onrender.com' : null
});
