// Same-origin proxy for Docker hosting. No private keys enter this file.
import { config as defaults } from './default-config.mjs';
const api = new URL('../../live-api', import.meta.url).href;
export const config = Object.freeze({ ...defaults, lobbyUrl: api, simulationUrl: api });
