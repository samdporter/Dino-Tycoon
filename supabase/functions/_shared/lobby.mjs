import { randomBytes, createHash } from 'node:crypto';

class LobbyError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const digest = code => createHash('sha256').update(code).digest('hex');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function name(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 60) {
    throw new LobbyError(400, 'Enter a name of 1–60 characters');
  }
  return value.trim();
}

// No external dependencies. Credentials stay on the server and are never
// returned to the client. Authentication and database calls use separate keys.
function createLobby({ url, publishableKey, secretKey, fetchImpl = fetch }) {
  const base = new URL(url);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))) {
    throw new Error('Use HTTPS for Supabase, or local loopback HTTP');
  }
  if (!publishableKey || !secretKey || publishableKey === secretKey) {
    throw new Error('Separate Supabase public and server keys are required');
  }
  const serverHeaders = { apikey: secretKey };
  // Support both current secret keys and legacy JWT keys for self-hosting.
  if (!secretKey.startsWith('sb_secret_')) serverHeaders.Authorization = 'Bearer ' + secretKey;

  async function request(path, headers, body) {
    let response;
    try {
      response = await fetchImpl(new URL(path, base), {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      });
    } catch {
      throw new LobbyError(503, 'Backend unavailable');
    }
    let data;
    try { data = await response.json(); }
    catch { throw new LobbyError(502, 'Invalid backend response'); }
    if (!response.ok) {
      if (path === '/auth/v1/user' && [401, 403].includes(response.status)) {
        throw new LobbyError(401, 'Sign in again');
      }
      if (path.endsWith('/live_join_world') && data.code === 'P0002') {
        throw new LobbyError(404, 'Invalid invitation');
      }
      if (path.endsWith('/live_join_world') && data.code === 'P0001') {
        throw new LobbyError(409, 'World is full');
      }
      throw new LobbyError(502, 'Backend request failed');
    }
    return data;
  }

  async function actor(token) {
    if (typeof token !== 'string' || !token || token.length > 8192 || /\s/.test(token)) {
      throw new LobbyError(401, 'Sign in first');
    }
    const user = await request('/auth/v1/user', {
      apikey: publishableKey, Authorization: 'Bearer ' + token
    });
    if (!uuid.test(user?.id || '') || user.is_anonymous || user.role !== 'authenticated') {
      throw new LobbyError(401, 'A registered account is required');
    }
    return user.id;
  }

  return Object.freeze({
    // Internal server methods; the public lobby transport does not expose these.
    authenticate: actor,
    async loadWorld(id) {
      if (!uuid.test(id)) throw new LobbyError(400, 'Invalid world ID');
      return request('/rest/v1/rpc/live_load_world', serverHeaders, { p_world: id });
    },
    async commitWorld(id, revision, ticks, parks) {
      return request('/rest/v1/rpc/live_commit_world', serverHeaders, {
        p_world: id, p_revision: revision, p_ticks: ticks, p_parks: parks
      });
    },
    async reconcileContracts(worldId, actorId, contractId=null, action=null) {
      return request('/rest/v1/rpc/live_reconcile_contracts',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_contract:contractId,p_action:action
      });
    },
    async companyView(worldId,actorId) {
      return request('/rest/v1/rpc/live_company_market_view',serverHeaders,{p_world:worldId,p_actor:actorId});
    },
    async companyAction(worldId,actorId,revision,action) {
      if(['listShares','buyShares','cancelShares'].includes(action.type)) {
        return request('/rest/v1/rpc/live_share_action',serverHeaders,{
          p_world:worldId,p_actor:actorId,p_revision:revision,p_action:action.type,
          p_company:action.companyId,p_offer:action.offerId??null,
          p_quantity:action.quantity??null,p_price:action.price??null
        });
      }
      return request('/rest/v1/rpc/live_company_action',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_revision:revision,p_action:action.type,
        p_company:action.companyId??null,p_proposal:action.proposalId??null,
        p_name:action.name??null,p_description:action.description??null,
        p_disclose:action.discloseCash??null,p_quantity:action.quantity??null,
        p_price:action.price??null,p_yes:action.yes??null
      });
    },
    async loanView(worldId,actorId) {
      return request('/rest/v1/rpc/live_loan_view',serverHeaders,{p_world:worldId,p_actor:actorId});
    },
    async loanAction(worldId,actorId,revision,action) {
      return request('/rest/v1/rpc/live_loan_action',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_revision:revision,p_action:action.type,
        p_loan:action.loanId??null,p_principal:action.principal??null,p_rate:action.rateBps??null,
        p_minutes:action.termMinutes??null,p_amount:action.amount??null
      });
    },
    async reconcileLoans(worldId,actorId) {
      return request('/rest/v1/rpc/live_reconcile_loans',serverHeaders,{p_world:worldId,p_actor:actorId});
    },
    async commitIncubation(worldId,actorId,revision,ticks,species,eggId,parks) {
      return request('/rest/v1/rpc/live_commit_incubation',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_revision:revision,p_ticks:ticks,p_species:species,p_egg:eggId,p_parks:parks
      });
    },
    async patentView(worldId,actorId) {
      return request('/rest/v1/rpc/live_patent_view',serverHeaders,{p_world:worldId,p_actor:actorId});
    },
    async patentAction(worldId,actorId,revision,action,parks=null) {
      return request('/rest/v1/rpc/live_patent_action',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_revision:revision,p_action:action.type,
        p_patent:action.patentId??null,p_species:action.species??null,p_trait:action.trait??null,
        p_price:action.price??null,p_parks:parks,p_royalty:action.royalty??0,p_exclusive:action.exclusive??false
      });
    },
    async getPatent(worldId,patentId) {
      if(!uuid.test(worldId)||!uuid.test(patentId)) throw new LobbyError(400,'Invalid patent ID');
      const params=new URLSearchParams({world_id:'eq.'+worldId,id:'eq.'+patentId,select:'id,owner_id,species,trait,price,royalty,exclusive'});
      const rows=await request('/rest/v1/live_trait_patents?'+params,serverHeaders);
      return rows[0]||null;
    },
    async jointView(worldId,actorId) {
      return request('/rest/v1/rpc/live_joint_view',serverHeaders,{p_world:worldId,p_actor:actorId});
    },
    async jointAction(worldId,actorId,revision,ticks,action,details) {
      return request('/rest/v1/rpc/live_joint_action',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_revision:revision,p_action:action.type,p_group:action.groupId,
        p_project:action.projectId??null,p_site:action.site??null,p_budget:details.budget??null,
        p_vote:action.approve??null,p_ticks:ticks,p_parks:details.parks??null,p_job:details.jobId??null,
        p_cost:details.cost??null,p_sample:action.sampleId??null,p_capacity:details.capacity??null
      });
    },
    async consortiumView(worldId, actorId) {
      return request('/rest/v1/rpc/live_consortium_view',serverHeaders,{p_world:worldId,p_actor:actorId});
    },
    async governanceAction(worldId, actorId, revision, action) {
      return request('/rest/v1/rpc/live_governance_action',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_revision:revision,p_group:action.groupId,
        p_action:action.type,p_proposal:action.proposalId??null,p_target:action.target??null,
        p_amount:action.amount??null,p_vote:action.approve??null
      });
    },
    async consortiumAction(worldId, actorId, revision, action, parks=null) {
      return request('/rest/v1/rpc/live_consortium_action',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_revision:revision,p_action:action.type,
        p_group:action.groupId??null,p_name:action.name??null,p_target:action.target??null,
        p_amount:action.amount??null,p_species:action.species??null,p_parks:parks
      });
    },
    async listContracts(worldId, actorId) {
      if (!uuid.test(worldId) || !uuid.test(actorId)) throw new LobbyError(400, 'Invalid ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        or: '(status.eq.open,customer_id.eq.' + actorId + ',provider_id.eq.' + actorId + ')',
        select: 'id,customer_id,provider_id,species,target,reward,status,deadline_at,penalty_due,penalty_paid,default_reason',
        order: 'created_at.desc,id.asc', limit: '500'
      });
      return request('/rest/v1/live_research_contracts?' + params, serverHeaders);
    },
    async getContract(worldId, contractId) {
      if (!uuid.test(worldId) || !uuid.test(contractId)) throw new LobbyError(400, 'Invalid contract ID');
      const params = new URLSearchParams({world_id:'eq.'+worldId,id:'eq.'+contractId,
        select:'id,customer_id,provider_id,species,target,reward,status,deadline_at,penalty_due,penalty_paid,default_reason'});
      const rows = await request('/rest/v1/live_research_contracts?' + params, serverHeaders);
      return rows[0] || null;
    },
    async createContract(worldId, actorId, revision, ticks, terms, parks) {
      return request('/rest/v1/rpc/live_create_contract',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_revision:revision,p_ticks:ticks,p_species:terms.species,
        p_target:terms.target,p_reward:terms.reward,p_minutes:terms.minutes,p_parks:parks
      });
    },
    async transitionContract(worldId, actorId, contractId, action, revision, ticks, parks) {
      return request('/rest/v1/rpc/live_transition_contract',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_contract:contractId,p_action:action,p_revision:revision,p_ticks:ticks,p_parks:parks
      });
    },
    async listOffers(worldId) {
      if (!uuid.test(worldId)) throw new LobbyError(400, 'Invalid world ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        status: 'eq.open',
        select: 'id,seller_id,animal_id,species,animal_name,price,asset_kind,asset_metadata',
        order: 'created_at.desc,id.asc',
        limit: '400'
      });
      return request('/rest/v1/live_sale_offers?' + params, serverHeaders);
    },
    async listReceipts(worldId, actorId) {
      if (!uuid.test(worldId) || !uuid.test(actorId)) throw new LobbyError(400, 'Invalid ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId, status: 'eq.sold',
        or: '(seller_id.eq.' + actorId + ',buyer_id.eq.' + actorId + ')',
        select: 'id,seller_id,buyer_id,species,animal_name,price,closed_at,asset_kind,asset_metadata,freight_fee,freight_km',
        order: 'closed_at.desc,id.asc', limit: '50'
      });
      return request('/rest/v1/live_sale_offers?' + params, serverHeaders);
    },
    async getOffer(worldId, offerId) {
      if (!uuid.test(worldId) || !uuid.test(offerId)) throw new LobbyError(400, 'Invalid offer ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId, id: 'eq.' + offerId, status: 'eq.open',
        select: 'id,seller_id,animal_id,species,animal_name,price,asset_kind,asset_metadata'
      });
      const rows = await request('/rest/v1/live_sale_offers?' + params, serverHeaders);
      return rows[0] || null;
    },
    async createOffer(worldId, sellerId, revision, animal, price) {
      return request('/rest/v1/rpc/live_create_sale', serverHeaders, {
        p_world: worldId, p_seller: sellerId, p_revision: revision,
        p_animal: animal.id, p_species: animal.species, p_name: animal.name, p_price: price
      });
    },
    async createStudOffer(worldId,sellerId,revision,animalId,price,sire) {
      return request('/rest/v1/rpc/live_create_stud_sale',serverHeaders,{
        p_world:worldId,p_seller:sellerId,p_revision:revision,p_animal:animalId,p_price:price,p_sire:sire
      });
    },
    async acceptStudOffer(worldId,buyerId,offerId,revision,ticks,parks,femaleId) {
      return request('/rest/v1/rpc/live_accept_stud_sale',serverHeaders,{
        p_world:worldId,p_buyer:buyerId,p_offer:offerId,p_revision:revision,p_ticks:ticks,p_parks:parks,p_female:femaleId
      });
    },
    async createEggOffer(worldId,sellerId,revision,eggId,price) {
      return request('/rest/v1/rpc/live_create_egg_sale',serverHeaders,{
        p_world:worldId,p_seller:sellerId,p_revision:revision,p_egg:eggId,p_price:price
      });
    },
    async acceptEggOffer(worldId,buyerId,offerId,revision,ticks,parks,newEggId) {
      return request('/rest/v1/rpc/live_accept_egg_sale',serverHeaders,{
        p_world:worldId,p_buyer:buyerId,p_offer:offerId,p_revision:revision,p_ticks:ticks,p_parks:parks,p_new_egg:newEggId
      });
    },
    async createAmberOffer(worldId, sellerId, revision, sampleId, price) {
      return request('/rest/v1/rpc/live_create_amber_sale', serverHeaders, {
        p_world: worldId, p_seller: sellerId, p_revision: revision, p_sample: sampleId, p_price: price
      });
    },
    async acceptAmberOffer(worldId, buyerId, offerId, revision, ticks, parks, newSampleId) {
      return request('/rest/v1/rpc/live_accept_amber_sale', serverHeaders, {
        p_world: worldId, p_buyer: buyerId, p_offer: offerId,
        p_revision: revision, p_ticks: ticks, p_parks: parks, p_new_sample: newSampleId
      });
    },
    async createGenomeOffer(worldId, sellerId, revision, species, name, price) {
      return request('/rest/v1/rpc/live_create_genome_sale', serverHeaders, {
        p_world: worldId, p_seller: sellerId, p_revision: revision, p_species: species, p_name: name, p_price: price
      });
    },
    async acceptGenomeOffer(worldId, buyerId, offerId, revision, ticks, parks) {
      return request('/rest/v1/rpc/live_accept_genome_sale', serverHeaders, {
        p_world: worldId, p_buyer: buyerId, p_offer: offerId, p_revision: revision, p_ticks: ticks, p_parks: parks
      });
    },
    async cancelOffer(worldId, sellerId, offerId) {
      return request('/rest/v1/rpc/live_cancel_sale', serverHeaders, {
        p_world: worldId, p_seller: sellerId, p_offer: offerId
      });
    },
    async listShipments(worldId,actorId,now) {
      if(!uuid.test(worldId)||!uuid.test(actorId))throw new LobbyError(400,'Invalid ID');
      const select='id,seller_id,buyer_id,kind,price,fee,km,arrives_at,collected_at,carrier_id,carrier_paid_at,source_kind,source_id,carrier_service_id,carrier_payout,carrier_speed_tier';
      const party='seller_id.eq.'+actorId+',buyer_id.eq.'+actorId+',carrier_id.eq.'+actorId;
      const relevant='or('+party+')';
      const jobs='and(carrier_id.is.null,arrives_at.gt.'+now+',seller_id.neq.'+actorId+',buyer_id.neq.'+actorId+')';
      const active=new URLSearchParams({world_id:'eq.'+worldId,select,
        or:'(and('+relevant+',collected_at.is.null),and(carrier_id.eq.'+actorId+',carrier_paid_at.is.null),'+jobs+')',
        order:'arrives_at.asc,id.asc',limit:'400'});
      const history=new URLSearchParams({world_id:'eq.'+worldId,select,
        or:'('+party+')',collected_at:'not.is.null',order:'collected_at.desc,id.asc',limit:'50'});
      const rows=await Promise.all([request('/rest/v1/live_shipments?'+active,serverHeaders),request('/rest/v1/live_shipments?'+history,serverHeaders)]);
      return [...new Map(rows.flat().map(row=>[row.id,row])).values()];
    },
    async getShipment(worldId,buyerId,shipmentId) {
      if(![worldId,buyerId,shipmentId].every(id=>uuid.test(id)))throw new LobbyError(400,'Invalid ID');
      const query=new URLSearchParams({world_id:'eq.'+worldId,buyer_id:'eq.'+buyerId,id:'eq.'+shipmentId,select:'id,kind,cargo,arrives_at,collected_at'});
      return (await request('/rest/v1/live_shipments?'+query,serverHeaders))[0]||null;
    },
    async dispatchShipment(worldId,buyerId,offerId,revision,ticks,parks,cargo,fee) {
      return request('/rest/v1/rpc/live_dispatch_shipment',serverHeaders,{
        p_world:worldId,p_buyer:buyerId,p_offer:offerId,p_revision:revision,p_ticks:ticks,p_parks:parks,p_cargo:cargo,p_fee:fee
      });
    },
    async collectShipment(worldId,buyerId,shipmentId,revision,ticks,parks,newId) {
      return request('/rest/v1/rpc/live_collect_shipment',serverHeaders,{
        p_world:worldId,p_buyer:buyerId,p_shipment:shipmentId,p_revision:revision,p_ticks:ticks,p_parks:parks,p_new_asset:newId
      });
    },
    async countActiveCarriage(worldId,actorId,now) {
      if(!uuid.test(worldId)||!uuid.test(actorId))throw new LobbyError(400,'Invalid ID');
      const query=new URLSearchParams({world_id:'eq.'+worldId,carrier_id:'eq.'+actorId,arrives_at:'gt.'+now,select:'id',limit:'21'});
      return (await request('/rest/v1/live_shipments?'+query,serverHeaders)).length;
    },
    async takeIndustrialCarriage(worldId,actorId,shipmentId,revision,ticks,capacity,cost,parks) {
      return request('/rest/v1/rpc/live_take_industrial_carriage',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_shipment:shipmentId,p_revision:revision,p_ticks:ticks,p_capacity:capacity,p_cost:cost,p_parks:parks
      });
    },
    async takeCarriage(worldId,actorId,shipmentId) {
      return request('/rest/v1/rpc/live_take_carriage',serverHeaders,{p_world:worldId,p_actor:actorId,p_shipment:shipmentId});
    },
    async payCarriage(worldId,actorId,shipmentId,revision,ticks,parks) {
      return request('/rest/v1/rpc/live_pay_carriage',serverHeaders,{
        p_world:worldId,p_actor:actorId,p_shipment:shipmentId,p_revision:revision,p_ticks:ticks,p_parks:parks
      });
    },
    async acceptFreightedOffer(worldId,buyerId,offerId,revision,ticks,parks,newAssetId,fee) {
      return request('/rest/v1/rpc/live_accept_freighted_sale',serverHeaders,{
        p_world:worldId,p_buyer:buyerId,p_offer:offerId,p_revision:revision,p_ticks:ticks,
        p_parks:parks,p_new_asset:newAssetId,p_fee:fee
      });
    },
    async acceptOffer(worldId, buyerId, offerId, revision, ticks, parks, newAnimalId) {
      return request('/rest/v1/rpc/live_accept_sale', serverHeaders, {
        p_world: worldId, p_buyer: buyerId, p_offer: offerId,
        p_revision: revision, p_ticks: ticks, p_parks: parks, p_new_animal: newAnimalId
      });
    },
    async listPurchaseOrders(worldId) {
      if (!uuid.test(worldId)) throw new LobbyError(400, 'Invalid world ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        order: 'created_at.desc',
        limit: '200'
      });
      return request('/rest/v1/live_purchase_orders?' + params, serverHeaders);
    },
    async listOrderFills(worldId) {
      if (!uuid.test(worldId)) throw new LobbyError(400, 'Invalid world ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        order: 'created_at.desc',
        limit: '200'
      });
      return request('/rest/v1/live_order_fills?' + params, serverHeaders);
    },
    async getPurchaseOrder(worldId, orderId) {
      if (!uuid.test(worldId) || !uuid.test(orderId)) throw new LobbyError(400, 'Invalid order ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        id: 'eq.' + orderId
      });
      const rows = await request('/rest/v1/live_purchase_orders?' + params, serverHeaders);
      return rows[0] || null;
    },
    async createPurchaseOrder(worldId, buyerId, revision, ticks, parks, terms) {
      return request('/rest/v1/rpc/live_create_purchase_order', serverHeaders, {
        p_world: worldId,
        p_buyer: buyerId,
        p_revision: revision,
        p_ticks: ticks,
        p_parks: parks,
        p_site: terms.site ?? null,
        p_min_grade: terms.minGrade,
        p_allow_degraded: terms.allowDegraded ?? false,
        p_quantity: terms.quantity,
        p_max_unit_price: terms.maxUnitPrice,
        p_max_freight_per_unit: terms.maxFreightPerUnit,
        p_expires_hours: terms.expiresHours ?? 48,
        p_idempotency_key: terms.idempotencyKey ?? null
      });
    },
    async fillPurchaseOrder(worldId, sellerId, orderId, revision, ticks, parks, sampleIds, unitPrice, idempotencyKey = null) {
      return request('/rest/v1/rpc/live_fill_purchase_order', serverHeaders, {
        p_world: worldId,
        p_seller: sellerId,
        p_order: orderId,
        p_revision: revision,
        p_ticks: ticks,
        p_parks: parks,
        p_sample_ids: sampleIds,
        p_unit_price: unitPrice,
        p_idempotency_key: idempotencyKey ?? null
      });
    },
    async cancelPurchaseOrder(worldId, buyerId, orderId, revision, ticks, parks) {
      return request('/rest/v1/rpc/live_cancel_purchase_order', serverHeaders, {
        p_world: worldId,
        p_buyer: buyerId,
        p_order: orderId,
        p_revision: revision,
        p_ticks: ticks,
        p_parks: parks
      });
    },
    async listActiveAmberLocks(worldId, ownerId) {
      if (!uuid.test(worldId) || !uuid.test(ownerId)) throw new LobbyError(400, 'Invalid ID');
      const offerParams = new URLSearchParams({
        world_id: 'eq.' + worldId,
        seller_id: 'eq.' + ownerId,
        asset_kind: 'eq.amber',
        status: 'eq.open',
        select: 'animal_id',
        limit: '200'
      });
      const resParams = new URLSearchParams({
        world_id: 'eq.' + worldId,
        owner_id: 'eq.' + ownerId,
        asset_kind: 'eq.amber',
        status: 'eq.active',
        select: 'asset_id',
        limit: '200'
      });
      const [offers, reservations] = await Promise.all([
        request('/rest/v1/live_sale_offers?' + offerParams, serverHeaders),
        request('/rest/v1/live_asset_reservations?' + resParams, serverHeaders)
      ]);
      return [...new Set([
        ...(Array.isArray(offers) ? offers : []).map(o => Number(o.animal_id)),
        ...(Array.isArray(reservations) ? reservations : []).map(r => Number(r.asset_id))
      ])].filter(Number.isSafeInteger);
    },
    async isAmberLocked(worldId, ownerId, sampleId) {
      if (!uuid.test(worldId) || !uuid.test(ownerId)) throw new LobbyError(400, 'Invalid ID');
      if (!Number.isSafeInteger(sampleId) || sampleId < 1) throw new LobbyError(400, 'Invalid sample ID');
      const offerParams = new URLSearchParams({
        world_id: 'eq.' + worldId,
        seller_id: 'eq.' + ownerId,
        asset_kind: 'eq.amber',
        animal_id: 'eq.' + sampleId,
        status: 'eq.open',
        select: 'id',
        limit: '1'
      });
      const resParams = new URLSearchParams({
        world_id: 'eq.' + worldId,
        owner_id: 'eq.' + ownerId,
        asset_kind: 'eq.amber',
        asset_id: 'eq.' + sampleId,
        status: 'eq.active',
        select: 'id',
        limit: '1'
      });
      const [offers, reservations] = await Promise.all([
        request('/rest/v1/live_sale_offers?' + offerParams, serverHeaders),
        request('/rest/v1/live_asset_reservations?' + resParams, serverHeaders)
      ]);
      return (offers?.length || 0) > 0 || (reservations?.length || 0) > 0;
    },
    async listProposals(worldId, actorId) {
      if (!uuid.test(worldId) || !uuid.test(actorId)) throw new LobbyError(400, 'Invalid ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        or: '(proposer_id.eq.' + actorId + ',recipient_id.eq.' + actorId + ')',
        order: 'created_at.desc',
        limit: '200'
      });
      return request('/rest/v1/live_commercial_proposals?' + params, serverHeaders);
    },
    async getProposal(worldId, actorId, proposalId) {
      if (!uuid.test(worldId) || !uuid.test(actorId) || !uuid.test(proposalId)) throw new LobbyError(400, 'Invalid ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        id: 'eq.' + proposalId,
        or: '(proposer_id.eq.' + actorId + ',recipient_id.eq.' + actorId + ')'
      });
      const rows = await request('/rest/v1/live_commercial_proposals?' + params, serverHeaders);
      return rows[0] || null;
    },
    async createProposal(worldId, proposerId, revision, ticks, parks, payload) {
      return request('/rest/v1/rpc/live_create_proposal', serverHeaders, {
        p_world: worldId,
        p_proposer: proposerId,
        p_recipient: payload.recipientId,
        p_buyer_id: payload.buyerId,
        p_seller_id: payload.sellerId,
        p_revision: revision,
        p_ticks: ticks,
        p_parks: parks,
        p_site: payload.site ?? null,
        p_min_grade: payload.minGrade,
        p_allow_degraded: payload.allowDegraded ?? false,
        p_quantity: payload.quantity,
        p_unit_price: payload.unitPrice,
        p_sample_ids: payload.sampleIds ?? null,
        p_expires_hours: payload.expiresHours ?? 24,
        p_note: payload.note ?? '',
        p_idempotency_key: payload.idempotencyKey ?? null
      });
    },
    async respondProposal(worldId, actorId, proposalId, action, revision, ticks, parks, payload = {}) {
      return request('/rest/v1/rpc/live_respond_proposal', serverHeaders, {
        p_world: worldId,
        p_actor: actorId,
        p_proposal: proposalId,
        p_action: action,
        p_revision: revision,
        p_ticks: ticks,
        p_parks: parks ?? null,
        p_sample_ids: payload.sampleIds ?? null,
        p_site: payload.site === undefined ? null : (payload.site ?? ''),
        p_min_grade: payload.minGrade ?? null,
        p_allow_degraded: payload.allowDegraded ?? null,
        p_quantity: payload.quantity ?? null,
        p_unit_price: payload.unitPrice ?? null,
        p_expires_hours: payload.expiresHours ?? 24,
        p_note: payload.note ?? '',
        p_idempotency_key: payload.idempotencyKey ?? null
      });
    },
    async listSupplyAgreements(worldId, actorId) {
      if (!uuid.test(worldId) || !uuid.test(actorId)) throw new LobbyError(400, 'Invalid ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        or: '(buyer_id.eq.' + actorId + ',seller_id.eq.' + actorId + ')',
        order: 'created_at.desc',
        limit: '200'
      });
      return request('/rest/v1/live_supply_agreements?' + params, serverHeaders);
    },
    async getSupplyAgreement(worldId, actorId, agreementId) {
      if (!uuid.test(worldId) || !uuid.test(actorId) || !uuid.test(agreementId)) throw new LobbyError(400, 'Invalid ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        id: 'eq.' + agreementId,
        or: '(buyer_id.eq.' + actorId + ',seller_id.eq.' + actorId + ')'
      });
      const rows = await request('/rest/v1/live_supply_agreements?' + params, serverHeaders);
      return rows[0] || null;
    },
    async listSupplyObligations(worldId, actorId) {
      if (!uuid.test(worldId) || !uuid.test(actorId)) throw new LobbyError(400, 'Invalid ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        or: '(buyer_id.eq.' + actorId + ',seller_id.eq.' + actorId + ')',
        order: 'period_number.asc,due_at.asc',
        limit: '300'
      });
      return request('/rest/v1/live_supply_obligations?' + params, serverHeaders);
    },
    async getSupplyObligation(worldId, actorId, obligationId) {
      if (!uuid.test(worldId) || !uuid.test(actorId) || !uuid.test(obligationId)) throw new LobbyError(400, 'Invalid ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        id: 'eq.' + obligationId,
        or: '(buyer_id.eq.' + actorId + ',seller_id.eq.' + actorId + ')'
      });
      const rows = await request('/rest/v1/live_supply_obligations?' + params, serverHeaders);
      return rows[0] || null;
    },
    async getActiveSupplyObligation(worldId, agreementId) {
      if (!uuid.test(worldId) || !uuid.test(agreementId)) throw new LobbyError(400, 'Invalid ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        agreement_id: 'eq.' + agreementId,
        status: 'in.(funding_required,funded)',
        order: 'period_number.desc',
        limit: '1'
      });
      const rows = await request('/rest/v1/live_supply_obligations?' + params, serverHeaders);
      return rows[0] || null;
    },
    async listWorldOpenProposalEscrow(worldId) {
      if (!uuid.test(worldId)) throw new LobbyError(400, 'Invalid world ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        status: 'eq.open',
        select: 'escrow_amount,status',
        limit: '500'
      });
      return request('/rest/v1/live_commercial_proposals?' + params, serverHeaders);
    },
    async countWorldActiveAgreements(worldId) {
      if (!uuid.test(worldId)) throw new LobbyError(400, 'Invalid world ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        status: 'eq.active',
        select: 'id,status',
        limit: '500'
      });
      const rows = await request('/rest/v1/live_supply_agreements?' + params, serverHeaders);
      return Array.isArray(rows) ? rows.length : 0;
    },
    async listWorldObligationsForReputation(worldId) {
      if (!uuid.test(worldId)) throw new LobbyError(400, 'Invalid world ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        select: 'buyer_id,seller_id,status,quantity_delivered,unit_price,resolved_at,due_at',
        limit: '500'
      });
      return request('/rest/v1/live_supply_obligations?' + params, serverHeaders);
    },
    async supplyAction(worldId, actorId, action, revision, ticks, parks, payload = {}) {
      return request('/rest/v1/rpc/live_supply_action', serverHeaders, {
        p_world: worldId,
        p_actor: actorId,
        p_action: action,
        p_revision: revision,
        p_ticks: ticks ?? null,
        p_parks: parks ?? null,
        p_agreement: payload.agreementId ?? null,
        p_obligation: payload.obligationId ?? null,
        p_buyer_id: payload.buyerId ?? null,
        p_seller_id: payload.sellerId ?? null,
        p_site: payload.site ?? null,
        p_min_grade: payload.minGrade ?? 1,
        p_allow_degraded: payload.allowDegraded ?? false,
        p_quantity_per_delivery: payload.quantityPerDelivery ?? null,
        p_unit_price: payload.unitPrice ?? null,
        p_interval_hours: payload.intervalHours ?? null,
        p_grace_hours: payload.graceHours ?? 6,
        p_total_deliveries: payload.totalDeliveries ?? null,
        p_allow_partial: payload.allowPartial ?? false,
        p_sample_ids: payload.sampleIds ?? null,
        p_idempotency_key: payload.idempotencyKey ?? null
      });
    },
    async listEconomicEvents(worldId) {
      if (!uuid.test(worldId)) throw new LobbyError(400, 'Invalid world ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        order: 'created_at.desc',
        limit: '300'
      });
      return request('/rest/v1/live_economic_events?' + params, serverHeaders);
    },
    async reconcileEconomy(worldId, actorId) {
      return request('/rest/v1/rpc/live_reconcile_economy', serverHeaders, {
        p_world: worldId,
        p_actor: actorId
      });
    },
    async ensureExchangeWarehouse(worldId, actorId) {
      return request('/rest/v1/rpc/live_ensure_exchange_warehouse', serverHeaders, {
        p_world: worldId,
        p_actor: actorId
      });
    },
    async listWarehouses(worldId) {
      if (!uuid.test(worldId)) throw new LobbyError(400, 'Invalid world ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        active: 'eq.true',
        order: 'created_at.asc',
        limit: '100'
      });
      return request('/rest/v1/live_warehouses?' + params, serverHeaders);
    },
    async listInventoryLots(worldId) {
      if (!uuid.test(worldId)) throw new LobbyError(400, 'Invalid world ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        status: 'in.(stored,listed)',
        order: 'created_at.desc',
        limit: '300'
      });
      return request('/rest/v1/live_inventory_lots?' + params, serverHeaders);
    },
    async getWarehouse(worldId, warehouseId) {
      if (!uuid.test(worldId) || !uuid.test(warehouseId)) throw new LobbyError(400, 'Invalid warehouse ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        id: 'eq.' + warehouseId
      });
      const rows = await request('/rest/v1/live_warehouses?' + params, serverHeaders);
      return rows[0] || null;
    },
    async getInventoryLot(worldId, lotId) {
      if (!uuid.test(worldId) || !uuid.test(lotId)) throw new LobbyError(400, 'Invalid lot ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        id: 'eq.' + lotId
      });
      const rows = await request('/rest/v1/live_inventory_lots?' + params, serverHeaders);
      return rows[0] || null;
    },
    async registerWarehouse(worldId, actorId, payload) {
      return request('/rest/v1/rpc/live_register_warehouse', serverHeaders, {
        p_world: worldId,
        p_actor: actorId,
        p_name: payload.name,
        p_type: payload.warehouseType ?? payload.type,
        p_region: payload.region,
        p_capacity: payload.capacity,
        p_handling_fee: payload.handlingFee
      });
    },
    async warehouseDeposit(worldId, actorId, warehouseId, revision, ticks, parks, payload) {
      return request('/rest/v1/rpc/live_warehouse_deposit', serverHeaders, {
        p_world: worldId,
        p_actor: actorId,
        p_warehouse: warehouseId,
        p_revision: revision,
        p_ticks: ticks,
        p_parks: parks,
        p_asset_kind: payload.assetKind,
        p_sample_id: payload.sampleId ?? null,
        p_quantity: payload.quantity ?? null
      });
    },
    async warehouseListLot(worldId, ownerId, lotId, askingUnitPrice) {
      return request('/rest/v1/rpc/live_warehouse_list_lot', serverHeaders, {
        p_world: worldId,
        p_owner: ownerId,
        p_lot: lotId,
        p_asking_unit_price: askingUnitPrice ?? null
      });
    },
    async warehouseBuyLot(worldId, buyerId, lotId, quantity, revision, ticks, parks) {
      return request('/rest/v1/rpc/live_warehouse_buy_lot', serverHeaders, {
        p_world: worldId,
        p_buyer: buyerId,
        p_lot: lotId,
        p_quantity: quantity,
        p_revision: revision,
        p_ticks: ticks,
        p_parks: parks
      });
    },
    async warehouseWithdraw(worldId, ownerId, lotId, quantity, revision, ticks, parks, payload) {
      return request('/rest/v1/rpc/live_warehouse_withdraw', serverHeaders, {
        p_world: worldId,
        p_owner: ownerId,
        p_lot: lotId,
        p_quantity: quantity,
        p_revision: revision,
        p_ticks: ticks,
        p_parks: parks,
        p_freight_fee: payload.freightFee,
        p_km: payload.km,
        p_carrier_service: payload.carrierServiceId ?? null,
        p_carrier_cost: payload.carrierCost ?? null
      });
    },
    async listCarrierServices(worldId) {
      if (!uuid.test(worldId)) throw new LobbyError(400, 'Invalid world ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        order: 'updated_at.desc',
        limit: '200'
      });
      return request('/rest/v1/live_carrier_services?' + params, serverHeaders);
    },
    async getCarrierService(worldId, serviceId) {
      if (!uuid.test(worldId) || !uuid.test(serviceId)) throw new LobbyError(400, 'Invalid service ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        id: 'eq.' + serviceId
      });
      const rows = await request('/rest/v1/live_carrier_services?' + params, serverHeaders);
      return rows[0] || null;
    },
    async upsertCarrierService(worldId, carrierId, payload) {
      return request('/rest/v1/rpc/live_upsert_carrier_service', serverHeaders, {
        p_world: worldId,
        p_carrier: carrierId,
        p_asset_kind: payload.assetKind,
        p_speed_tier: payload.speedTier,
        p_base_charge: payload.baseCharge,
        p_rate_per_100km: payload.ratePer100Km,
        p_active: payload.active
      });
    },
    async bookCarrierService(worldId, actorId, shipmentId, serviceId, revision, ticks, capacity, quotedFee, operatingCost, parks) {
      return request('/rest/v1/rpc/live_book_carrier_service', serverHeaders, {
        p_world: worldId,
        p_actor: actorId,
        p_shipment: shipmentId,
        p_service: serviceId,
        p_revision: revision,
        p_ticks: ticks,
        p_capacity: capacity,
        p_quoted_fee: quotedFee,
        p_operating_cost: operatingCost,
        p_parks: parks
      });
    },
    async listProductionJobs(worldId, ownerId) {
      if (!uuid.test(worldId) || !uuid.test(ownerId)) throw new LobbyError(400, 'Invalid ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        owner_id: 'eq.' + ownerId,
        order: 'started_at.desc',
        limit: '100'
      });
      return request('/rest/v1/live_production_jobs?' + params, serverHeaders);
    },
    async getProductionJob(worldId, ownerId, jobId) {
      if (!uuid.test(worldId) || !uuid.test(ownerId) || !uuid.test(jobId)) throw new LobbyError(400, 'Invalid ID');
      const params = new URLSearchParams({
        world_id: 'eq.' + worldId,
        owner_id: 'eq.' + ownerId,
        id: 'eq.' + jobId
      });
      const rows = await request('/rest/v1/live_production_jobs?' + params, serverHeaders);
      return rows[0] || null;
    },
    async startProductionJob(worldId, ownerId, revision, ticks, parks, payload) {
      return request('/rest/v1/rpc/live_start_production_job', serverHeaders, {
        p_world: worldId,
        p_owner: ownerId,
        p_revision: revision,
        p_ticks: ticks,
        p_parks: parks,
        p_recipe_id: payload.recipeId,
        p_facility_object_id: payload.facilityId ?? payload.facilityObjectId,
        p_input_cost: payload.inputCost,
        p_output_quantity: payload.outputQuantity,
        p_duration_minutes: payload.durationMinutes,
        p_idempotency_key: payload.idempotencyKey ?? null
      });
    },
    async collectProductionJob(worldId, ownerId, jobId, revision, ticks, parks) {
      return request('/rest/v1/rpc/live_collect_production_job', serverHeaders, {
        p_world: worldId,
        p_owner: ownerId,
        p_job: jobId,
        p_revision: revision,
        p_ticks: ticks,
        p_parks: parks
      });
    },
    async list(token) {
      const userId = await actor(token);
      const params = new URLSearchParams({
        select: 'park_name,world:live_worlds!inner(id,name,max_players,ticks,owner_id)',
        user_id: 'eq.' + userId,
        order: 'joined_at.desc'
      });
      const rows = await request('/rest/v1/live_members?' + params, serverHeaders);
      return rows.map(({ park_name, world }) => ({
        id: world.id, name: world.name, parkName: park_name,
        maxPlayers: world.max_players, ticks: world.ticks, isHost: world.owner_id === userId
      }));
    },
    async create(token, input = {}) {
      const userId = await actor(token);
      const maxPlayers = input.maxPlayers ?? 20;
      if (!Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > 20) {
        throw new LobbyError(400, 'Choose 2–20 players');
      }
      const invite = randomBytes(32).toString('base64url');
      const id = await request('/rest/v1/rpc/live_create_world', serverHeaders, {
        p_actor: userId, p_name: name(input.name), p_park_name: name(input.parkName),
        p_invite_digest: digest(invite), p_max_players: maxPlayers
      });
      return { id, invite };
    },
    async join(token, input = {}) {
      const userId = await actor(token);
      const invite = typeof input.invite === 'string' ? input.invite.trim() : '';
      if (!/^[A-Za-z0-9_-]{43}$/.test(invite)) throw new LobbyError(400, 'Invalid invitation');
      const id = await request('/rest/v1/rpc/live_join_world', serverHeaders, {
        p_actor: userId, p_invite_digest: digest(invite), p_park_name: name(input.parkName)
      });
      return { id };
    }
  });
}
export { createLobby, LobbyError };
