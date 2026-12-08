const http = require('node:http');
const { createLobby, LobbyError } = require('./lobby.cjs');

async function readBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
    throw new LobbyError(415, 'JSON required');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw new LobbyError(413, 'Request too large');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new LobbyError(400, 'Invalid JSON object');
  }
}

function createServer({ lobby, runtime, allowedOrigin }) {
  return http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const send = (status, body) => {
      if (res.destroyed) return;
      res.writeHead(status);
      res.end(JSON.stringify(body));
    };
    const origin = req.headers.origin;
    if (origin) {
      if (origin !== allowedOrigin) return send(403, { error: 'Origin not allowed' });
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    }
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
    const method = req.method;
    const route = req.url;
    const parkRoute = /^\/worlds\/([0-9a-f-]{36})\/park(?:\/(command))?$/i.exec(route);
    const parkRequest = runtime && parkRoute && ((!parkRoute[2] && method === 'GET') || (parkRoute[2] && method === 'POST'));
    const marketRoute = /^\/worlds\/([0-9a-f-]{36})\/market(?:\/(receipts))?$/i.exec(route);
    const marketRequest = runtime && marketRoute && (method === 'GET' || (!marketRoute[2] && method === 'POST'));
    const contractRoute = /^\/worlds\/([0-9a-f-]{36})\/contracts$/i.exec(route);
    const contractRequest = runtime && contractRoute && ['GET','POST'].includes(method);
    const consortiumRoute = /^\/worlds\/([0-9a-f-]{36})\/consortium$/i.exec(route);
    const consortiumRequest = runtime && consortiumRoute && ['GET','POST'].includes(method);
    const patentRoute = /^\/worlds\/([0-9a-f-]{36})\/patents$/i.exec(route);
    const patentRequest = runtime && patentRoute && ['GET','POST'].includes(method);
    const loanRoute = /^\/worlds\/([0-9a-f-]{36})\/loans$/i.exec(route);
    const loanRequest = runtime && loanRoute && ['GET','POST'].includes(method);
    const visitRoute = /^\/worlds\/([0-9a-f-]{36})\/visits$/i.exec(route);
    const visitRequest = runtime && visitRoute && ['GET','POST'].includes(method);
    const shipmentRoute = /^\/worlds\/([0-9a-f-]{36})\/shipments$/i.exec(route);
    const shipmentRequest = runtime && shipmentRoute && ['GET','POST'].includes(method);
    const companyRoute = /^\/worlds\/([0-9a-f-]{36})\/companies$/i.exec(route);
    const companyRequest = runtime && companyRoute && ['GET','POST'].includes(method);
    const exchangeRoute = /^\/worlds\/([0-9a-f-]{36})\/exchange$/i.exec(route);
    const exchangeRequest = runtime && exchangeRoute && ['GET','POST'].includes(method);
    const procurementRoute = /^\/worlds\/([0-9a-f-]{36})\/procurement$/i.exec(route);
    const procurementRequest = runtime && procurementRoute && ['GET','POST'].includes(method);
    const proposalRoute = /^\/worlds\/([0-9a-f-]{36})\/proposals$/i.exec(route);
    const proposalRequest = runtime && proposalRoute && ['GET','POST'].includes(method);
    const supplyRoute = /^\/worlds\/([0-9a-f-]{36})\/supply$/i.exec(route);
    const supplyRequest = runtime && supplyRoute && ['GET','POST'].includes(method);
    const economyRoute = /^\/worlds\/([0-9a-f-]{36})\/economy$/i.exec(route);
    const economyRequest = runtime && economyRoute && method === 'GET';
    const warehouseRoute = /^\/worlds\/([0-9a-f-]{36})\/warehouses$/i.exec(route);
    const warehouseRequest = runtime && warehouseRoute && ['GET','POST'].includes(method);
    const freightRoute = /^\/worlds\/([0-9a-f-]{36})\/freight$/i.exec(route);
    const freightRequest = runtime && freightRoute && ['GET','POST'].includes(method);
    const productionRoute = /^\/worlds\/([0-9a-f-]{36})\/production$/i.exec(route);
    const productionRequest = runtime && productionRoute && ['GET','POST'].includes(method);
    const espionageRoute = /^\/worlds\/([0-9a-f-]{36})\/espionage$/i.exec(route);
    const espionageRequest = runtime && espionageRoute && ['GET','POST'].includes(method);
    if (!warehouseRequest && !freightRequest && !productionRequest && !espionageRequest && !exchangeRequest && !procurementRequest && !proposalRequest && !supplyRequest && !economyRequest && !visitRequest && !shipmentRequest && !companyRequest && !parkRequest && !marketRequest && !contractRequest && !consortiumRequest && !patentRequest && !loanRequest && !((method === 'GET' && route === '/worlds') ||
          (method === 'POST' && ['/worlds', '/worlds/join'].includes(route)))) {
      return send(404, { error: 'Not found' });
    }
    try {
      const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '')?.[1];
      if (!token) throw new LobbyError(401, 'Sign in first');
      if (warehouseRequest) {
        if (method === 'GET') return send(200, await runtime.warehouses(token, warehouseRoute[1]));
        return send(200, await runtime.warehouseCommand(token, warehouseRoute[1], await readBody(req)));
      }
      if (freightRequest) {
        if (method === 'GET') return send(200, await runtime.freightServices(token, freightRoute[1]));
        return send(200, await runtime.freightCommand(token, freightRoute[1], await readBody(req)));
      }
      if (productionRequest) {
        if (method === 'GET') return send(200, await runtime.production(token, productionRoute[1]));
        return send(200, await runtime.productionCommand(token, productionRoute[1], await readBody(req)));
      }
      if (espionageRequest) {
        if (method === 'GET') return send(200, await runtime.espionage(token, espionageRoute[1]));
        return send(200, await runtime.espionageAction(token, espionageRoute[1], await readBody(req)));
      }
      if (exchangeRequest) {
        if (method === 'GET') return send(200, await runtime.exchange(token, exchangeRoute[1]));
        return send(200, await runtime.exchangeCommand(token, exchangeRoute[1], await readBody(req)));
      }
      if (procurementRequest) {
        if (method === 'GET') return send(200, await runtime.procurement(token, procurementRoute[1]));
        return send(200, await runtime.procurementCommand(token, procurementRoute[1], await readBody(req)));
      }
      if (proposalRequest) {
        if (method === 'GET') return send(200, await runtime.proposals(token, proposalRoute[1]));
        return send(200, await runtime.proposalCommand(token, proposalRoute[1], await readBody(req)));
      }
      if (supplyRequest) {
        if (method === 'GET') return send(200, await runtime.supply(token, supplyRoute[1]));
        return send(200, await runtime.supplyCommand(token, supplyRoute[1], await readBody(req)));
      }
      if (economyRequest) {
        return send(200, await runtime.economy(token, economyRoute[1]));
      }
      if (visitRequest) {
        if(method==='GET')return send(200,await runtime.visits(token,visitRoute[1]));
        return send(200,await runtime.visit(token,visitRoute[1],await readBody(req)));
      }
      if (shipmentRequest) {
        if (method==='GET') return send(200,await runtime.shipments(token,shipmentRoute[1]));
        return send(200,await runtime.shipmentCommand(token,shipmentRoute[1],await readBody(req)));
      }
      if (companyRequest) {
        if (method === 'GET') return send(200,await runtime.companies(token,companyRoute[1]));
        return send(200,await runtime.companyCommand(token,companyRoute[1],await readBody(req)));
      }
      if (loanRequest) {
        if (method === 'GET') return send(200,await runtime.loans(token,loanRoute[1]));
        return send(200,await runtime.loanCommand(token,loanRoute[1],await readBody(req)));
      }
      if (patentRequest) {
        if (method === 'GET') return send(200, await runtime.patents(token,patentRoute[1]));
        return send(200, await runtime.patentCommand(token,patentRoute[1],await readBody(req)));
      }
      if (consortiumRequest) {
        if (method === 'GET') return send(200, await runtime.consortium(token,consortiumRoute[1]));
        return send(200, await runtime.consortiumCommand(token,consortiumRoute[1],await readBody(req)));
      }
      if (contractRequest) {
        if (method === 'GET') return send(200, await runtime.contracts(token,contractRoute[1]));
        return send(200, await runtime.contractCommand(token,contractRoute[1],await readBody(req)));
      }
      if (marketRequest) {
        if (method === 'GET') return send(200, await (marketRoute[2] ? runtime.receipts(token, marketRoute[1]) : runtime.market(token, marketRoute[1])));
        return send(200, await runtime.marketCommand(token, marketRoute[1], await readBody(req)));
      }
      if (parkRequest) {
        if (method === 'GET') return send(200, await runtime.snapshot(token, parkRoute[1]));
        return send(200, await runtime.command(token, parkRoute[1], await readBody(req)));
      }
      if (method === 'GET') return send(200, await lobby.list(token));
      const body = await readBody(req);
      if (route === '/worlds') return send(201, await lobby.create(token, body));
      return send(200, await lobby.join(token, body));
    } catch (error) {
      if (error instanceof LobbyError) return send(error.status, { error: error.message });
      // Do not log tokens, invitation codes or database errors.
      return send(500, { error: 'Unexpected server error' });
    }
  });
}

if (require.main === module) {
  const lobby = createLobby({
    url: process.env.SUPABASE_URL,
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
    secretKey: process.env.SUPABASE_SECRET_KEY
  });
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '127.0.0.1';
  const { createRuntime } = require('./runtime.cjs');
  const runtime = createRuntime({ store: lobby });
  const server = createServer({ lobby, runtime, allowedOrigin: process.env.DINO_LIVE_ORIGIN || 'http://127.0.0.1:8000' });
  server.listen(port, host, () => {
    runtime.start();
    console.log('Dino Live simulation listening on ' + host + ':' + port);
  });
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    server.close(async () => {
      try { await runtime.stop(); }
      catch { process.exitCode = 1; console.error('Final checkpoint failed'); }
    });
  }
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
}
module.exports = { createServer };
