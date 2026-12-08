// Small dependency-free browser client. Only public credentials are used here.
export function createApi(config, fetchImpl = fetch, onMutation = () => {}) {
  let token = null;
  async function request(url, { method = 'GET', body, authenticated = false, useKey = true } = {}) {
    const headers = useKey ? { apikey: config.publishableKey } : {};
    if (authenticated) {
      if (!token) throw new Error('Sign in first.');
      headers.Authorization = 'Bearer ' + token;
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', redirect: 'error' });
    } catch { throw new Error('Cannot connect. Check your internet connection and try again.'); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error_description || data.msg || data.message || data.error || 'Request failed.');
      error.status = response.status;
      throw error;
    }
    return data;
  }
  const auth = (path, options) => request(config.supabaseUrl + '/auth/v1/' + path, options);
  const lobby = (path, options = {}) => request(config.lobbyUrl + path, { ...options, authenticated: true });
  const simulation = (id, suffix = '', options = {}) => {
    if (!config.simulationUrl) throw new Error('The simulation server is not connected yet.');
    return request(config.simulationUrl + '/worlds/' + encodeURIComponent(id) + suffix, { ...options, authenticated: true, useKey: false }).then(data => {
      if (options.method === 'POST' && data?.result?.ok !== false) onMutation(id);
      return data;
    });
  };
  return {
    async signIn(email, password) {
      const data = await auth('token?grant_type=password', { method: 'POST', body: { email, password } });
      if (!data.access_token || !data.user) throw new Error('Sign-in did not return a session.');
      token = data.access_token;
      return data.user;
    },
    async signUp(email, password, redirectTo) {
      await auth('signup?redirect_to=' + encodeURIComponent(redirectTo), { method: 'POST', body: { email, password } });
    },
    async signOut() {
      try { if (token) await auth('logout', { method: 'POST', authenticated: true }); }
      finally { token = null; }
    },
    clear() { token = null; },
    list: () => lobby('/worlds'),
    create: body => lobby('/worlds', { method: 'POST', body }),
    join: body => lobby('/worlds/join', { method: 'POST', body }),
    snapshot: id => simulation(id, '/park'),
    command: (id, body) => simulation(id, '/park/command', { method: 'POST', body }),
    companies: id => simulation(id,'/companies'),
    companyCommand: (id,body) => simulation(id,'/companies',{method:'POST',body}),
    loans: id => simulation(id, '/loans'),
    loanCommand: (id,body) => simulation(id,'/loans',{method:'POST',body}),
    patents: id => simulation(id, '/patents'),
    patentCommand: (id,body) => simulation(id, '/patents', {method:'POST',body}),
    consortium: id => simulation(id, '/consortium'),
    consortiumCommand: (id,body) => simulation(id, '/consortium', {method:'POST',body}),
    contracts: id => simulation(id, '/contracts'),
    contractCommand: (id, body) => simulation(id, '/contracts', { method:'POST', body }),
    visits: id => simulation(id,'/visits'),
    visit: (id,parkId) => simulation(id,'/visits',{method:'POST',body:{parkId}}),
    shipments: id => simulation(id,'/shipments'),
    shipmentCommand: (id,body) => simulation(id,'/shipments',{method:'POST',body}),
    market: id => simulation(id, '/market'),
    receipts: id => simulation(id, '/market/receipts'),
    marketCommand: (id, body) => simulation(id, '/market', { method: 'POST', body }),
    exchange: id => simulation(id, '/exchange'),
    exchangeCommand: (id, body) => simulation(id, '/exchange', { method: 'POST', body }),
    procurement: id => simulation(id, '/procurement'),
    procurementCommand: (id, body) => simulation(id, '/procurement', { method: 'POST', body }),
    proposals: id => simulation(id, '/proposals'),
    proposalCommand: (id, body) => simulation(id, '/proposals', { method: 'POST', body }),
    supply: id => simulation(id, '/supply'),
    supplyCommand: (id, body) => simulation(id, '/supply', { method: 'POST', body }),
    economy: id => simulation(id, '/economy'),
    warehouses: id => simulation(id, '/warehouses'),
    warehouseCommand: (id, body) => simulation(id, '/warehouses', { method: 'POST', body }),
    freightServices: id => simulation(id, '/freight'),
    freightCommand: (id, body) => simulation(id, '/freight', { method: 'POST', body }),
    production: id => simulation(id, '/production'),
    productionCommand: (id, body) => simulation(id, '/production', { method: 'POST', body }),
    espionage: (idOrToken, maybeId) => simulation(maybeId || idOrToken, '/espionage'),
    espionageAction: (idOrToken, actionOrId, maybeAction) => maybeAction !== undefined
      ? simulation(actionOrId, '/espionage', { method: 'POST', body: maybeAction })
      : simulation(idOrToken, '/espionage', { method: 'POST', body: actionOrId })
  };
}
