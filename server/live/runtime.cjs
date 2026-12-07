const { randomInt, createHash } = require('node:crypto');
const { createPark } = require('./park.cjs');
const { LobbyError } = require('./lobby.cjs');
const { stageDinosaurSale, stageAmberSale, stageGenomeSale, stageEggSale, stageStudSale } = require('./trade.cjs');
const { stageContract, uuid: contractIdPattern } = require('./contracts.cjs');
const {terms:consortiumTerms,stageImport}=require('./consortium.cjs');
const {terms:patentTerms,checkSplice,stageLicence}=require('./patents.cjs');
const {loanTerms}=require('./loans.cjs');
const {companyTerms}=require('./companies.cjs');
const {worldMap,freightQuote,location}=require('./geography.cjs');
const visits=require('./visits.cjs');
const industry=require('./industry.cjs');
const {quote:shippingQuote,stageDispatch,stageCollection,shipmentView}=require('./shipments.cjs');
const {
  validateOrderTerms,
  validateIdempotencyKey,
  stageCreateOrder,
  stageFillOrder,
  stageCancelOrder,
  orderBookView
} = require('./exchange.cjs');
const {
  validateProposalTerms,
  stageCreateProposal,
  stageAcceptProposal,
  stageRefundProposal,
  proposalView
} = require('./proposals.cjs');
const {
  validateAgreementTerms,
  stageFundObligation,
  stageDeliverObligation,
  computeReputation
} = require('./supply-agreements.cjs');
const { summarizeEconomy } = require('./economy-ledger.cjs');
const offerIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const buildParksMap = (w, overrides = new Map()) => Object.fromEntries(
  [...w.parks].map(([key, p]) => [key, JSON.parse((overrides.get(key) || p.engine).checkpoint())])
);

const normalizeObligationForStats = ob => ({
  ...ob,
  quantity: ob.quantity ?? ob.quantity_required,
  delivered_quantity: ob.delivered_quantity ?? ob.quantity_delivered,
  escrow_funded: ob.escrow_funded ?? ob.escrow_remaining,
  fulfilled_at: ob.fulfilled_at ?? (ob.status === 'fulfilled' ? ob.resolved_at : null)
});

const normalizeFillForStats = f => ({
  ...f,
  site: f.site ?? f.sample?.site ?? f.sample_metadata?.[0]?.site ?? null
});

const EVENT_TYPE_ALIASES = {
  proposal_accept: 'proposal_fill',
  supply_delivery: 'supply_fill'
};

const normalizeEventForStats = e => (
  EVENT_TYPE_ALIASES[e.event_type]
    ? { ...e, event_type: EVENT_TYPE_ALIASES[e.event_type] }
    : e
);

function availableAmberSamples(w, actor, sellOffers = [], proposals = []) {
  const samples = JSON.parse(w.parks.get(actor).engine.checkpoint()).s?.research?.samples || [];
  const excluded = new Set();
  for (const o of sellOffers) {
    if (o.seller_id === actor && o.asset_kind === 'amber' && (!o.status || o.status === 'open')) {
      excluded.add(o.animal_id);
    }
  }
  for (const p of proposals) {
    if (p.seller_id === actor && ['open', 'pending'].includes(p.status) && Array.isArray(p.reserved_sample_ids)) {
      for (const sid of p.reserved_sample_ids) excluded.add(Number(sid));
    }
  }
  return samples
    .filter(s => !excluded.has(s.id))
    .map(s => ({ id: s.id, site: s.site, grade: s.grade, day: s.day, degraded: Boolean(s.degraded) }));
}

// A single active runtime per deployment is recommended. Database revision checks
// prevent stale writers from overwriting a committed world.
function createRuntime({ store, makePark = createPark, now = () => performance.now(),
  idleMs = 60000, saveMs = 10000, maxWorlds = 4 } = {}) {
  const worlds = new Map(), queues = new Map();
  let timer, pulsing = false;
  function serial(id, fn) {
    const previous = queues.get(id) || Promise.resolve();
    const job = previous.catch(() => {}).then(fn);
    queues.set(id, job);
    return job.finally(() => { if (queues.get(id) === job) queues.delete(id); });
  }
  function advance(w) {
    const t = now();
    const elapsed = Math.max(0, Math.min(1000, t - w.lastTick));
    const n = Math.floor(elapsed / 50);
    if (!n) return;
    w.lastTick = t - (elapsed % 50);
    for (let i = 0; i < n; i++) {
      for (const p of w.parks.values()) p.engine.tick(0.05);
      w.ticks++;
    }
    w.dirty = true;
  }
  async function save(w) {
    if (!w.dirty) return;
    const parks = Object.fromEntries([...w.parks].map(([id, p]) =>
      [id, JSON.parse(p.engine.checkpoint())]));
    try {
      if (!await store.commitWorld(w.id, w.revision, w.ticks, parks)) {
        throw new LobbyError(409, 'World changed. Reopen your park.');
      }
      w.revision++;
      w.lastSaved = now();
      w.dirty = false;
    } catch (e) {
      worlds.delete(w.id); // Never continue from uncertain, uncommitted state.
      throw e;
    }
  }
  async function open(id, actor) {
    // Recheck membership in the database at every external operation.
    const row = await store.loadWorld(id);
    if (!row || !row.members.some(m => m.id === actor)) {
      throw new LobbyError(404, 'World not found');
    }
    let w = worlds.get(id);
    const current = w && w.revision === row.revision &&
      w.parks.size === row.members.length && row.members.every(m => w.parks.has(m.id));
    if (!current) {
      worlds.delete(id);
      if (worlds.size >= maxWorlds) throw new LobbyError(503, 'All simulation slots are busy');
      const t = now();
      w = { id, name: row.name, revision: row.revision, ticks: row.ticks,
        lastTick: t, lastSaved: t, lastActive: t, dirty: false, parks: new Map() };
      for (const m of row.members) {
        const identity = createHash('sha256').update(id + ':' + m.id).digest('hex').slice(0,32);
        const region=location(id,m.id).region;
        const engine = m.checkpoint
          ? makePark({ save: JSON.stringify(m.checkpoint), identity,region })
          : makePark({ seed: randomInt(1, 0x7fffffff), identity,region });
        w.parks.set(m.id, { name: m.name, engine });
        if (!m.checkpoint) w.dirty = true;
        else if (!m.checkpoint.s?.liveIdentity || m.checkpoint.s.liveRegion!==region || m.checkpoint.s.animals?.some(a=>!a.lineageId)) {
          // Persist newly assigned legacy identities before any public listing.
          if (JSON.parse(engine.checkpoint()).s?.liveIdentity) w.dirty = true;
        }
      }
      await save(w); // First access creates durable checkpoints, not just memory state.
      worlds.set(id, w);
    }
    // Reconcile expired obligations before exposing or changing any park.
    // Initialise new member checkpoints first, and flush dirty simulation state
    // so the database does not settle against an older balance.
    if (store.reconcileContracts && row.next_contract_deadline &&
        Date.parse(row.next_contract_deadline)<=Date.parse(row.economic_now)) {
      await save(w);
      try {
        const changed=await store.reconcileContracts(id,actor);
        if(changed<0) throw new LobbyError(409,'Contract reconciliation failed');
        if(changed>0) {
          worlds.delete(id);
          return open(id,actor);
        }
      } catch(error) { worlds.delete(id); throw error; }
    }
    if(store.reconcileLoans && row.next_loan_deadline &&
        Date.parse(row.next_loan_deadline)<=Date.parse(row.economic_now)) {
      await save(w);
      try {
        const changed=await store.reconcileLoans(id,actor);
        if(changed<0) throw new LobbyError(409,'Loan reconciliation failed');
        if(changed>0){worlds.delete(id);return open(id,actor);}
      } catch(error){worlds.delete(id);throw error;}
    }
    if (store.reconcileEconomy && row.next_economy_deadline &&
        Date.parse(row.next_economy_deadline) <= Date.parse(row.economic_now)) {
      await save(w);
      try {
        const changed = await store.reconcileEconomy(id, actor);
        if (changed < 0) throw new LobbyError(409, 'Economy reconciliation failed');
        if (changed > 0) { worlds.delete(id); return open(id, actor); }
      } catch (error) { worlds.delete(id); throw error; }
    }
    w.commercial=row.commercial||{};
    w.economicNow=Date.parse(row.economic_now)||Date.now();
    w.lastActive = now();
    advance(w);
    return w;
  }
  function view(w, actor) {
    const p = w.parks.get(actor);
    const industryById=new Map([...w.parks].map(([id,park])=>[id,park.engine.industry?.()]));
    return { industry:industryById.get(actor),industryDirectory:industry.directory(w,actor,industryById),worldId: w.id, name: w.name, parkName: p.name, ticks: w.ticks,
      members: [...w.parks.values()].map(p => p.name),
      geography: worldMap(w.id,w.parks,actor),
      visitSettings:p.engine.visitSettings?.(),
      catalog: p.engine.catalog?.(),
      research: p.engine.research?.(),
      commercial: w.commercial?.[actor],
      ownPark: JSON.parse(p.engine.checkpoint()) };
  }
  async function pulse() {
    if (pulsing) return;
    pulsing = true;
    try {
      await Promise.all([...worlds.keys()].map(id => serial(id, async () => {
        const w = worlds.get(id);
        if (!w) return;
        try {
          advance(w);
          const idle = now() - w.lastActive >= idleMs;
          if (idle || now() - w.lastSaved >= saveMs) await save(w);
          if (idle) worlds.delete(id);
        } catch {
          worlds.delete(id);
          // A later request restores the latest committed state.
        }
      })));
    } finally { pulsing = false; }
  }
  return {
    async visits(token,id) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>visits.directory(await open(id,actor),actor));
    },
    async visit(token,id,input) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{
        const w=await open(id,actor);
        const target=visits.resolveTarget(w,actor,input.parkId);
        return {parkId:input.parkId,parkName:target.name,scene:target.engine.visitorScene()};
      });
    },
    async snapshot(token, id) {
      const actor = await store.authenticate(token);
      return serial(id, async () => view(await open(id, actor), actor));
    },
    async command(token, id, action) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        if (action?.type === 'researchExtract') {
          const sampleId = Number(action.sampleId);
          let locked = false;
          if (store.listActiveAmberLocks) {
            locked = (await store.listActiveAmberLocks(id, actor)).some(sid => Number(sid) === sampleId);
          } else if (store.isAmberLocked && Number.isSafeInteger(sampleId) && sampleId > 0) {
            locked = await store.isAmberLocked(id, actor, sampleId);
          } else {
            const [offers, proposals] = await Promise.all([
              store.listOffers ? store.listOffers(id) : [],
              store.listProposals ? store.listProposals(id, actor) : []
            ]);
            locked = offers.some(o =>
              o.seller_id === actor && o.asset_kind === 'amber' && (!o.status || o.status === 'open') && Number(o.animal_id) === sampleId
            ) || proposals.some(p =>
              p.seller_id === actor && ['open', 'pending'].includes(p.status) &&
              Array.isArray(p.reserved_sample_ids) && p.reserved_sample_ids.some(sid => Number(sid) === sampleId)
            );
          }
          if (locked) {
            throw new LobbyError(409, 'Sample is listed or reserved in an active trade. Cancel the listing or proposal first.');
          }
        }
        if(action.type==='researchSplice'&&store.patentView) checkSplice(action,await store.patentView(id,actor));
        const incubation=action.type==='addAnimal'&&store.commitIncubation;
        if(incubation) await save(w);
        let result;
        try { result = w.parks.get(actor).engine.command(action); }
        catch { worlds.delete(id); throw new LobbyError(400, 'Unsupported or invalid park action'); }
        if(incubation&&result.ok) {
          const parks=Object.fromEntries([...w.parks].map(([key,p])=>[key,JSON.parse(p.engine.checkpoint())]));
          try {
            if(!await store.commitIncubation(id,actor,w.revision,w.ticks,action.species,result.eggId,parks))
              throw new LobbyError(409,'Incubation rejected: insufficient funds for royalties or world changed.');
            worlds.delete(id);
            return {result,...view(await open(id,actor),actor)};
          } catch(error){worlds.delete(id);throw error;}
        }
        // Even a rejected game action may change transient engine state.
        w.dirty = true;
        await save(w);
        return { result, ...view(w, actor) };
      });
    },
    async companies(token,id) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{await open(id,actor);return store.companyView(id,actor);});
    },
    async companyCommand(token,id,input) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{
        const w=await open(id,actor);
        const action=companyTerms(input);
        await save(w);
        try {
          const companyResult=await store.companyAction(id,actor,w.revision,action);
          if(!companyResult) throw new LobbyError(409,'Company action rejected. Refresh the register and check terms and funds.');
          worlds.delete(id);
          return {companyResult,...view(await open(id,actor),actor)};
        } catch(error){worlds.delete(id);throw error;}
      });
    },
    async loans(token,id) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{await open(id,actor);return store.loanView(id,actor);});
    },
    async loanCommand(token,id,input) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{
        const w=await open(id,actor);
        const action=loanTerms(input);
        await save(w);
        try {
          const loanId=await store.loanAction(id,actor,w.revision,action);
          if(!loanId) throw new LobbyError(409,'Loan action rejected. Check your funds, debts and terms.');
          worlds.delete(id);
          return {loanId,...view(await open(id,actor),actor)};
        } catch(error){worlds.delete(id);throw error;}
      });
    },
    async patents(token,id) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{
        await open(id,actor);
        return store.patentView(id,actor);
      });
    },
    async patentCommand(token,id,input) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{
        const w=await open(id,actor);
        const action=patentTerms(input);
        await save(w);
        let parks=null;
        if(action.type==='register'&&!w.parks.get(actor).engine.patentTrait(action.species,action.trait))
          throw new LobbyError(409,'Research the trait before registering a patent');
        if(action.type==='buy') parks=stageLicence({world:w,actor,action,
          patent:await store.getPatent(id,action.patentId),makePark});
        try {
          const patentId=await store.patentAction(id,actor,w.revision,action,parks);
          if(!patentId) throw new LobbyError(409,'Patent action rejected. Refresh the register.');
          worlds.delete(id);
          return {patentId,...view(await open(id,actor),actor)};
        } catch(error) {worlds.delete(id);throw error;}
      });
    },
    async consortium(token,id) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{
        const w=await open(id,actor);
        if(store.jointView) await save(w);
        const data=await store.consortiumView(id,actor);
        if(store.jointView) {
          data.expeditions=await store.jointView(id,actor);
          const park=w.parks.get(actor).engine;
          data.expeditionQuotes=data.organisations.length
            ? park.research().sites.map(site=>({id:site.id,name:site.name,...park.sharedExpeditionQuote(site.id)}))
            : [];
        }
        return data;
      });
    },
    async consortiumCommand(token,id,input) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{
        const w=await open(id,actor);
        const action=consortiumTerms(input);
        await save(w);
        if(['proposeExpedition','voteExpedition','launchExpedition','cancelExpedition','claimExpeditionSample'].includes(action.type)) {
          let parks=null, jobId=null, cost=null, capacity=null, budget=null;
          const park=w.parks.get(actor).engine;
          if(action.type==='proposeExpedition') {
            const quote=park.sharedExpeditionQuote(action.site);
            if(!quote.canStart) throw new LobbyError(409,quote.why||quote.msg||'Site unavailable');
            budget=quote.cost;
          }
          if(action.type==='launchExpedition') {
            const project=(await store.jointView(id,actor)).find(e=>e.id===action.projectId&&e.groupId===action.groupId);
            if(!project?.mine||project.status!=='approved') throw new LobbyError(409,'Approved expedition unavailable');
            const staged=makePark({save:park.checkpoint()});
            const result=staged.launchSharedExpedition(project.site,project.id,project.budget);
            if(!result.ok) throw new LobbyError(409,result.msg);
            jobId=result.jobId;cost=result.cost;
            parks=Object.fromEntries([...w.parks].map(([key,p])=>[key,JSON.parse((key===actor?staged:p.engine).checkpoint())]));
          }
          if(action.type==='claimExpeditionSample') capacity=park.research().summary.sampleCap;
          try {
            const projectId=await store.jointAction(id,actor,w.revision,w.ticks,action,{parks,jobId,cost,capacity,budget});
            if(!projectId) throw new LobbyError(409,'Expedition action rejected. Refresh the consortium.');
            worlds.delete(id);
            return {projectId,...view(await open(id,actor),actor)};
          } catch(error){worlds.delete(id);throw error;}
        }
        if(['proposeGrant','proposeLeader','vote'].includes(action.type)) {
          try {
            const proposalId=await store.governanceAction(id,actor,w.revision,action);
            if(!proposalId) throw new LobbyError(409,'Governance action rejected');
            worlds.delete(id);
            return {proposalId,...view(await open(id,actor),actor)};
          } catch(error) {worlds.delete(id);throw error;}
        }
        let parks=null;
        if(action.type==='publish'&&!w.parks.get(actor).engine.contractSpecies(action.species))
          throw new LobbyError(409,'Species unavailable for sharing');
        if(action.type==='import') parks=stageImport({world:w,actor,action,
          view:await store.consortiumView(id,actor),makePark});
        try {
          const groupId=await store.consortiumAction(id,actor,w.revision,action,parks);
          if(!groupId) throw new LobbyError(409,'Consortium action rejected');
          if(['contribute','grant','import'].includes(action.type)) {
            worlds.delete(id);
            return {groupId,...view(await open(id,actor),actor)};
          }
          return {groupId,...view(w,actor)};
        } catch(error) {worlds.delete(id);throw error;}
      });
    },
    async contracts(token,id) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{
        const w=await open(id,actor);
        const rows=await store.listContracts(id,actor);
        return rows.filter(c=>c.status==='open'||c.customer_id===actor||c.provider_id===actor).map(c=>({
          id:c.id,species:c.species,target:c.target,reward:c.reward,status:c.status,
          customer:w.parks.get(c.customer_id)?.name||'Former member',
          provider:c.provider_id?(w.parks.get(c.provider_id)?.name||'Former member'):null,
          mine:c.customer_id===actor,assigned:c.provider_id===actor,
          deadlineAt:c.deadline_at, minutesLeft:Math.max(0,(Date.parse(c.deadline_at)-w.economicNow)/60000),
          penaltyDue:c.penalty_due||0, penaltyPaid:c.penalty_paid||0, defaultReason:c.default_reason||null
        }));
      });
    },
    async contractCommand(token,id,input) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{
        const w=await open(id,actor);
        const creating=input.type==='create';
        if(!creating && (typeof input.contractId!=='string'||!contractIdPattern.test(input.contractId)))
          throw new LobbyError(400,'Invalid contract ID');
        const contract=creating?null:await store.getContract(id,input.contractId);
        // Flush the clock and finances first so escrow deltas are relative to
        // the same durable revision that the database will validate.
        await save(w);
        // Default settlements and debt repayments are calculated from durable
        // balances by PostgreSQL, not from a client-supplied amount.
        if(input.type==='abandon'||input.type==='repay') {
          if(!contract||contract.provider_id!==actor) throw new LobbyError(409,'Contract action unavailable');
          try {
            const changed=await store.reconcileContracts(id,actor,input.contractId,input.type);
            if(changed<=0) throw new LobbyError(409,'No settlement available or insufficient funds');
            worlds.delete(id);
            return {contractId:input.contractId,...view(await open(id,actor),actor)};
          } catch(error) {worlds.delete(id);throw error;}
        }
        if(input.type==='claim'&&(w.commercial?.[actor]?.debt>0||w.commercial?.[actor]?.loanDebt>0)) throw new LobbyError(409,'Pay outstanding compensation before claiming research contracts');
        const {staged,terms}=stageContract({world:w,actor,input,contract,makePark,wallNow:w.economicNow});
        const parks=Object.fromEntries([...w.parks].map(([key,p])=>
          [key,JSON.parse((staged.get(key)||p.engine).checkpoint())]));
        let result;
        try {
          result=creating
            ? await store.createContract(id,actor,w.revision,w.ticks,terms,parks)
            : await store.transitionContract(id,actor,input.contractId,input.type,w.revision,w.ticks,parks);
          if(!result) throw new LobbyError(409,'Contract changed or limit reached. Refresh contracts.');
        } catch(error) {
          worlds.delete(id);
          throw error;
        }
        if(staged.size) {
          for(const [key,engine] of staged) w.parks.get(key).engine=engine;
          w.revision++;
          w.lastSaved=now();
          w.dirty=false;
        }
        return {contractId:creating?result:input.contractId,...view(w,actor)};
      });
    },
    async shipments(token,id) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{
        const w=await open(id,actor);
        const rows=await store.listShipments(id,actor,new Date(w.economicNow).toISOString());
        const info=w.parks.get(actor).engine.industry?.();
        if(!store.takeIndustrialCarriage||!info)return rows.map(row=>shipmentView(row,w.parks,actor,w.economicNow));
        const active=await store.countActiveCarriage(id,actor,new Date(w.economicNow).toISOString());
        const balance=JSON.parse(w.parks.get(actor).engine.checkpoint()).s.money;
        return rows.map(row=>{
          const view=shipmentView(row,w.parks,actor,w.economicNow);
          if(!view.canCarry)return view;
          const terms=industry.carriageTerms(info,row,active,balance);
          return {...view,canCarry:!terms.reason,carriageCost:terms.cost,carriageProfit:terms.profit,carriageBlocked:terms.reason};
        });
      });
    },
    async shipmentCommand(token,id,input) {
      const actor=await store.authenticate(token);
      return serial(id,async()=>{
        const w=await open(id,actor);
        if(typeof input.shipmentId!=='string'||!offerIdPattern.test(input.shipmentId)||!['collect','carry','pay'].includes(input.type))
          throw new LobbyError(400,'Invalid shipment action');
        await save(w);
        try {
          let accepted;
          const parks=Object.fromEntries([...w.parks].map(([key,p])=>[key,JSON.parse(p.engine.checkpoint())]));
          if(input.type==='collect') {
            const shipment=await store.getShipment(id,actor,input.shipmentId);
            if(!shipment||shipment.collected_at||Date.parse(shipment.arrives_at)>w.economicNow)
              throw new LobbyError(409,'Shipment is not ready for collection');
            const staged=stageCollection({buyer:w.parks.get(actor).engine,shipment,input,makePark});
            parks[actor]=JSON.parse(staged.buyer.checkpoint());
            accepted=await store.collectShipment(id,actor,input.shipmentId,w.revision,w.ticks,parks,staged.newId);
          } else if(input.type==='carry') {
            if(store.takeIndustrialCarriage){
              const engine=w.parks.get(actor).engine;
              const rows=await store.listShipments(id,actor,new Date(w.economicNow).toISOString());
              const row=rows.find(s=>s.id===input.shipmentId);
              if(!row||!shipmentView(row,w.parks,actor,w.economicNow).canCarry)throw new LobbyError(409,'Carriage job is unavailable.');
              const active=await store.countActiveCarriage(id,actor,new Date(w.economicNow).toISOString());
              const terms=industry.requireCarriage(engine.industry(),row,active,JSON.parse(engine.checkpoint()).s.money);
              if(input.carriageCost!==terms.cost)throw new LobbyError(409,'Operating cost quote changed. Refresh the freight board.');
              // Line 406 already flushed dirty state; the SQL function checks the actor checkpoint against the committed revision.
              accepted=await store.takeIndustrialCarriage(id,actor,input.shipmentId,w.revision,w.ticks,terms.capacity,terms.cost,parks);
            }else accepted=await store.takeCarriage(id,actor,input.shipmentId);
          } else {
            accepted=await store.payCarriage(id,actor,input.shipmentId,w.revision,w.ticks,parks);
          }
          if(!accepted)throw new LobbyError(409,'Shipment action rejected. Refresh the freight board.');
          worlds.delete(id);
          return {shipmentId:input.shipmentId,...view(await open(id,actor),actor)};
        } catch(error){worlds.delete(id);throw error;}
      });
    },
    async market(token, id) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        const offers = await store.listOffers(id);
        return offers.filter(o => w.parks.has(o.seller_id)).map(o => ({
          id: o.id, seller: w.parks.get(o.seller_id).name, mine: o.seller_id === actor,
          species: o.species, name: o.animal_name, price: o.price,
          ...(store.acceptFreightedOffer && !['genome','stud'].includes(o.asset_kind) && o.seller_id!==actor
            ? {freight:(store.dispatchShipment?shippingQuote:freightQuote)(id,o.seller_id,actor,o.asset_kind||'dinosaur')} : {}),
          ...(['amber','genome','egg','stud'].includes(o.asset_kind) ? { kind: o.asset_kind, metadata: o.asset_metadata } : {})
        }));
      });
    },
    async receipts(token, id) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        const rows = await store.listReceipts(id, actor);
        return rows.filter(r => r.seller_id === actor || r.buyer_id === actor).map(r => ({
          id: r.id, direction: r.seller_id === actor ? 'sold' : 'bought',
          counterparty: w.parks.get(r.seller_id === actor ? r.buyer_id : r.seller_id)?.name || 'Former member',
          name: r.animal_name, species: r.species, price: r.price, date: r.closed_at,
          ...(r.freight_km!=null?{freight:{km:r.freight_km,fee:r.freight_fee}}:{}),
          ...(['amber','genome','egg','stud'].includes(r.asset_kind) ? { kind: r.asset_kind, metadata: r.asset_metadata } : {})
        }));
      });
    },
    async marketCommand(token, id, input) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        if (input.type === 'listGenome') {
          if (typeof input.species !== 'string' || input.species.length > 100 ||
              !Number.isSafeInteger(input.price) || input.price < 1 || input.price > 1000000) {
            throw new LobbyError(400, 'Invalid genome listing');
          }
          const park = w.parks.get(actor).engine;
          const quality = JSON.parse(park.checkpoint()).s.research.genomes[input.species];
          const probe = makePark({ save: park.checkpoint() }).licenseGenome(input.species, quality, input.price);
          if (!probe.ok) throw new LobbyError(409, probe.msg);
          await save(w);
          const offerId = await store.createGenomeOffer(id, actor, w.revision, input.species, probe.name + ' genome', input.price);
          if (!offerId) throw new LobbyError(409, 'Genome unavailable or already listed');
          return { offerId };
        }
        if (input.type === 'listStud') {
          if (!Number.isSafeInteger(input.animalId) || input.animalId<1 ||
              !Number.isSafeInteger(input.price) || input.price<1 || input.price>1000000)
            throw new LobbyError(400,'Invalid breeding service listing');
          const park=w.parks.get(actor).engine;
          const probe=makePark({save:park.checkpoint()}).releaseStud(input.animalId,input.price);
          if(!probe.ok) throw new LobbyError(409,probe.msg);
          await save(w);
          const offerId=await store.createStudOffer(id,actor,w.revision,input.animalId,input.price,probe.sire);
          if(!offerId) throw new LobbyError(409,'Breeding service unavailable or already listed');
          return {offerId};
        }
        if (input.type === 'listEgg') {
          if (!Number.isSafeInteger(input.eggId) || input.eggId < 1 ||
              !Number.isSafeInteger(input.price) || input.price < 1 || input.price > 1000000)
            throw new LobbyError(400, 'Invalid egg listing');
          const park = w.parks.get(actor).engine;
          const probe = makePark({ save: park.checkpoint() }).releaseEgg(input.eggId, input.price);
          if (!probe.ok) throw new LobbyError(409, probe.msg);
          await save(w);
          const offerId = await store.createEggOffer(id, actor, w.revision, input.eggId, input.price);
          if (!offerId) throw new LobbyError(409, 'Egg unavailable or already listed');
          return { offerId };
        }
        if (input.type === 'listAmber') {
          if (!Number.isSafeInteger(input.sampleId) || input.sampleId < 1 ||
              !Number.isSafeInteger(input.price) || input.price < 1 || input.price > 1000000) {
            throw new LobbyError(400, 'Invalid amber listing');
          }
          const park = w.parks.get(actor).engine;
          const probe = makePark({ save: park.checkpoint() }).releaseAmber(input.sampleId, input.price);
          if (!probe.ok) throw new LobbyError(409, probe.msg);
          await save(w);
          const offerId = await store.createAmberOffer(id, actor, w.revision, input.sampleId, input.price);
          if (!offerId) throw new LobbyError(409, 'Sample unavailable or already listed');
          return { offerId };
        }
        if (input.type === 'list') {
          if (!Number.isSafeInteger(input.animalId) || input.animalId < 1 ||
              !Number.isSafeInteger(input.price) || input.price < 1 || input.price > 1000000) {
            throw new LobbyError(400, 'Invalid listing');
          }
          const park = w.parks.get(actor).engine;
          // Validate eligibility on a copy, not the live park.
          const probe = makePark({ save: park.checkpoint() }).releaseForSale(input.animalId, input.price);
          if (!probe.ok) throw new LobbyError(409, probe.msg);
          await save(w);
          const offerId = await store.createOffer(id, actor, w.revision,
            { ...probe.animal, id: input.animalId }, input.price);
          if (!offerId) throw new LobbyError(409, 'Listing unavailable or already listed');
          return { offerId };
        }
        if (typeof input.offerId !== 'string' || !offerIdPattern.test(input.offerId)) {
          throw new LobbyError(400, 'Invalid offer ID');
        }
        if (input.type === 'cancel') {
          if (!await store.cancelOffer(id, actor, input.offerId)) throw new LobbyError(409, 'Offer cannot be cancelled');
          return { cancelled: true };
        }
        if (input.type !== 'buy') {
          throw new LobbyError(400, 'Invalid market action');
        }
        const offer = await store.getOffer(id, input.offerId);
        if (!offer || offer.seller_id === actor || !w.parks.has(offer.seller_id)) {
          throw new LobbyError(409, 'Offer unavailable');
        }
        // Price and animal identity come exclusively from the persisted offer.
        const amber = offer.asset_kind === 'amber';
        const genome = offer.asset_kind === 'genome';
        const egg = offer.asset_kind === 'egg';
        const stud = offer.asset_kind === 'stud';
        const freight=store.acceptFreightedOffer?freightQuote(id,offer.seller_id,actor,offer.asset_kind||'dinosaur'):null;
        if(freight && input.freightFee!==freight.fee) throw new LobbyError(409,'Freight quote changed. Refresh the market.');
        if(freight&&store.dispatchShipment) {
          await save(w);
          const staged=stageDispatch({seller:w.parks.get(offer.seller_id).engine,buyer:w.parks.get(actor).engine,offer,freight,makePark});
          const parks=Object.fromEntries([...w.parks].map(([key,p])=>[key,JSON.parse((key===actor?staged.buyer:key===offer.seller_id?staged.seller:p.engine).checkpoint())]));
          try {
            if(!await store.dispatchShipment(id,actor,offer.id,w.revision,w.ticks,parks,staged.cargo,freight.fee))
              throw new LobbyError(409,'Dispatch rejected. Refresh the market.');
            worlds.delete(id);
            return {shipmentId:offer.id,...view(await open(id,actor),actor)};
          } catch(error){worlds.delete(id);throw error;}
        }
        if (!amber && !genome && !stud && (!Number.isInteger(input.i) || !Number.isInteger(input.j))) {
          throw new LobbyError(400, 'Select an enclosure tile');
        }
        if (stud && (!Number.isSafeInteger(input.femaleId) || input.femaleId<1))
          throw new LobbyError(400,'Select a female dinosaur');
        if (stud) await save(w);
        const parties = { seller: w.parks.get(offer.seller_id).engine, buyer: w.parks.get(actor).engine, makePark };
        const sale = genome
          ? stageGenomeSale({ ...parties, offer: { species: offer.species, quality: offer.asset_metadata?.quality, price: offer.price } })
          : amber
          ? stageAmberSale({ ...parties, offer: { sampleId: offer.animal_id, price: offer.price, metadata: offer.asset_metadata } })
          : stud
          ? stageStudSale({ ...parties, offer:{animalId:offer.animal_id,price:offer.price,metadata:offer.asset_metadata},femaleId:input.femaleId })
          : egg
          ? stageEggSale({ ...parties, offer: { eggId: offer.animal_id, price: offer.price, metadata: offer.asset_metadata },
              destination: { i: input.i, j: input.j } })
          : stageDinosaurSale({ ...parties, offer: { animalId: offer.animal_id, price: offer.price },
              destination: { i: input.i, j: input.j } });
        if (!sale.ok) throw new LobbyError(409, sale.msg);
        if(freight && JSON.parse(sale.buyer.checkpoint()).s.money<freight.fee)
          throw new LobbyError(409,'Insufficient funds for freight.');
        const parks = Object.fromEntries([...w.parks].map(([key,p]) => [
          key, JSON.parse((key === actor ? sale.buyer : key === offer.seller_id ? sale.seller : p.engine).checkpoint())
        ]));
        try {
          const accepted = freight
            ? await store.acceptFreightedOffer(id,actor,offer.id,w.revision,w.ticks,parks,
                sale.receipt.newSampleId??sale.receipt.newEggId??sale.receipt.newAnimalId,freight.fee)
            : genome
            ? await store.acceptGenomeOffer(id, actor, offer.id, w.revision, w.ticks, parks)
            : amber
            ? await store.acceptAmberOffer(id, actor, offer.id, w.revision, w.ticks, parks, sale.receipt.newSampleId)
            : stud
            ? await store.acceptStudOffer(id,actor,offer.id,w.revision,w.ticks,parks,sale.receipt.femaleId)
            : egg
            ? await store.acceptEggOffer(id, actor, offer.id, w.revision, w.ticks, parks, sale.receipt.newEggId)
            : await store.acceptOffer(id, actor, offer.id, w.revision, w.ticks, parks, sale.receipt.newAnimalId);
          if (!accepted) {
            throw new LobbyError(409, 'Sale changed. Refresh the market.');
          }
        } catch (error) {
          // A lost response may hide a successful commit. Reload, never retry blindly.
          worlds.delete(id);
          throw error;
        }
        if(freight) {
          worlds.delete(id);
          return {receipt:{...sale.receipt,offerId:offer.id,freight},...view(await open(id,actor),actor)};
        }
        w.parks.get(actor).engine = sale.buyer;
        w.parks.get(offer.seller_id).engine = sale.seller;
        w.revision++;
        w.lastSaved = now();
        w.dirty = false;
        return { receipt: { ...sale.receipt, offerId: offer.id }, ...view(w, actor) };
      });
    },
    async exchange(token, id) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        const [orders, sellOffers, fills, proposals] = await Promise.all([
          store.listPurchaseOrders(id),
          store.listOffers ? store.listOffers(id) : [],
          store.listOrderFills ? store.listOrderFills(id) : [],
          store.listProposals ? store.listProposals(id, actor) : []
        ]);
        const book = orderBookView({
          orders,
          sellOffers,
          fills: fills.map(normalizeFillForStats),
          parks: w.parks,
          actor,
          worldId: id,
          now: w.economicNow
        });
        return {
          ...book,
          mySamples: availableAmberSamples(w, actor, sellOffers, proposals)
        };
      });
    },
    async exchangeCommand(token, id, input) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        if (!input || typeof input !== 'object' || Array.isArray(input) ||
            !['createOrder', 'fillOrder', 'cancelOrder'].includes(input.type)) {
          throw new LobbyError(400, 'Invalid exchange action');
        }
        if (input.type === 'createOrder') {
          const terms = validateOrderTerms(input);
          if (terms.idempotencyKey && store.listPurchaseOrders) {
            const existing = (await store.listPurchaseOrders(id)).find(
              o => o.buyer_id === actor && o.idempotency_key === terms.idempotencyKey
            );
            if (existing) return { orderId: existing.id, ...view(w, actor) };
          }
          await save(w);
          const staged = stageCreateOrder({ buyer: w.parks.get(actor).engine, terms, makePark });
          const parks = buildParksMap(w, new Map([[actor, staged.buyer]]));
          try {
            const orderId = await store.createPurchaseOrder(id, actor, w.revision, w.ticks, parks, terms);
            if (!orderId) throw new LobbyError(409, 'Purchase order rejected. Check funds and terms.');
            worlds.delete(id);
            return { orderId, ...view(await open(id, actor), actor) };
          } catch (error) { worlds.delete(id); throw error; }
        }
        if (typeof input.orderId !== 'string' || !offerIdPattern.test(input.orderId)) {
          throw new LobbyError(400, 'Invalid order ID');
        }
        if (input.type === 'fillOrder') {
          const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
          if (idempotencyKey && store.listOrderFills) {
            const existing = (await store.listOrderFills(id)).find(
              f => f.seller_id === actor && f.idempotency_key === idempotencyKey
            );
            if (existing) {
              return {
                fillId: existing.id,
                shipmentIds: existing.shipment_ids || [],
                buyerRefund: existing.buyer_refund ?? 0,
                ...view(w, actor)
              };
            }
          }
          const order = await store.getPurchaseOrder(id, input.orderId);
          if (!order || order.status !== 'open') throw new LobbyError(409, 'Purchase order unavailable');
          if (order.expires_at && Date.parse(order.expires_at) <= w.economicNow) {
            throw new LobbyError(409, 'Purchase order expired');
          }
          if (order.buyer_id === actor) throw new LobbyError(409, 'Cannot fill your own purchase order');
          if (!w.parks.has(order.buyer_id)) throw new LobbyError(409, 'Buyer is no longer in this world');
          const quote = freightQuote(id, actor, order.buyer_id, 'amber');
          if (!quote) throw new LobbyError(409, 'Freight route unavailable');
          await save(w);
          const staged = stageFillOrder({
            seller: w.parks.get(actor).engine,
            buyer: w.parks.get(order.buyer_id).engine,
            order,
            sampleIds: input.sampleIds,
            unitPrice: input.unitPrice,
            freightPerUnit: quote.fee,
            makePark
          });
          const parks = buildParksMap(w, new Map([[actor, staged.seller], [order.buyer_id, staged.buyer]]));
          try {
            const result = await store.fillPurchaseOrder(
              id, actor, order.id, w.revision, w.ticks, parks, input.sampleIds, input.unitPrice, idempotencyKey
            );
            if (!result) throw new LobbyError(409, 'Order fill rejected. Refresh the exchange.');
            worlds.delete(id);
            return { ...result, ...view(await open(id, actor), actor) };
          } catch (error) { worlds.delete(id); throw error; }
        }
        const order = await store.getPurchaseOrder(id, input.orderId);
        if (!order || order.buyer_id !== actor || order.status !== 'open') {
          throw new LobbyError(409, 'Purchase order cannot be cancelled');
        }
        await save(w);
        const staged = stageCancelOrder({ buyer: w.parks.get(actor).engine, order, makePark });
        const parks = buildParksMap(w, new Map([[actor, staged.buyer]]));
        try {
          const cancelled = await store.cancelPurchaseOrder(id, actor, order.id, w.revision, w.ticks, parks);
          if (!cancelled) throw new LobbyError(409, 'Purchase order cannot be cancelled');
          worlds.delete(id);
          return { orderId: order.id, cancelled: true, refund: staged.refund, ...view(await open(id, actor), actor) };
        } catch (error) { worlds.delete(id); throw error; }
      });
    },
    async proposals(token, id) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        const [rows, obligations, fills, sellOffers] = await Promise.all([
          store.listProposals(id, actor),
          store.listWorldObligationsForReputation ? store.listWorldObligationsForReputation(id) : [],
          store.listOrderFills ? store.listOrderFills(id) : [],
          store.listOffers ? store.listOffers(id) : []
        ]);
        const industryById = new Map([...w.parks].map(([mid, park]) => [mid, park.engine.industry?.()]));
        const repById = computeReputation(obligations.map(normalizeObligationForStats), fills, [...w.parks.keys()]);
        const directory = industry.businessDirectory(w, actor, industryById, repById).map(entry => ({
          ...entry,
          freightEstimate: freightQuote(id, actor, entry.memberId, 'amber')
        }));
        const members = [...w.parks]
          .filter(([mid]) => mid !== actor)
          .map(([mid, park]) => ({
            id: mid,
            name: park.name,
            region: location(id, mid).region,
            freightEstimate: freightQuote(id, actor, mid, 'amber')
          }));
        return {
          proposals: rows.map(r => proposalView(r, w.parks, actor, w.economicNow)),
          directory,
          members,
          mySamples: availableAmberSamples(w, actor, sellOffers, rows)
        };
      });
    },
    async proposalCommand(token, id, input) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        if (!input || typeof input !== 'object' || Array.isArray(input) ||
            !['create', 'accept', 'reject', 'cancel', 'counter'].includes(input.type)) {
          throw new LobbyError(400, 'Invalid proposal action');
        }
        if (input.type === 'create') {
          const terms = validateProposalTerms(input);
          if (terms.counterpartyId === actor) throw new LobbyError(409, 'Cannot propose a trade with yourself');
          if (!w.parks.has(terms.counterpartyId)) throw new LobbyError(404, 'Counterparty is not in this world');
          if (terms.idempotencyKey && store.listProposals) {
            const existing = (await store.listProposals(id, actor)).find(
              p => p.proposer_id === actor && p.idempotency_key === terms.idempotencyKey
            );
            if (existing) return { proposalId: existing.id, status: existing.status, ...view(w, actor) };
          }
          const buyerId = terms.direction === 'buy' ? actor : terms.counterpartyId;
          const sellerId = terms.direction === 'sell' ? actor : terms.counterpartyId;
          const quote = freightQuote(id, sellerId, buyerId, 'amber');
          if (!quote) throw new LobbyError(409, 'Freight route unavailable');
          await save(w);
          const staged = stageCreateProposal({
            proposer: w.parks.get(actor).engine,
            buyerId,
            sellerId,
            terms,
            freightPerUnit: quote.fee,
            makePark
          });
          const parks = buildParksMap(w, new Map([[actor, staged.proposer]]));
          try {
            const proposalId = await store.createProposal(id, actor, w.revision, w.ticks, parks, {
              recipientId: terms.counterpartyId,
              buyerId,
              sellerId,
              site: terms.site,
              minGrade: terms.minGrade,
              allowDegraded: terms.allowDegraded,
              quantity: terms.quantity,
              unitPrice: terms.unitPrice,
              sampleIds: terms.sampleIds.length ? terms.sampleIds : null,
              expiresHours: terms.expiresHours,
              note: terms.note,
              idempotencyKey: terms.idempotencyKey
            });
            if (!proposalId) throw new LobbyError(409, 'Proposal rejected. Check funds, samples, and terms.');
            worlds.delete(id);
            return { proposalId, ...view(await open(id, actor), actor) };
          } catch (error) { worlds.delete(id); throw error; }
        }
        if (typeof input.proposalId !== 'string' || !offerIdPattern.test(input.proposalId)) {
          throw new LobbyError(400, 'Invalid proposal ID');
        }
        const idempotencyKey = input.type === 'counter' ? validateIdempotencyKey(input.idempotencyKey) : null;
        if (idempotencyKey && store.listProposals) {
          const existing = (await store.listProposals(id, actor)).find(
            p => p.proposer_id === actor && p.idempotency_key === idempotencyKey
          );
          if (existing) {
            return { proposalId: existing.id, parentId: existing.parent_id, status: existing.status, ...view(w, actor) };
          }
        }
        const proposal = await store.getProposal(id, actor, input.proposalId);
        if (!proposal) throw new LobbyError(404, 'Proposal not found');
        if (proposal.proposer_id !== actor && proposal.recipient_id !== actor) {
          throw new LobbyError(403, 'Not a party to this proposal');
        }
        if (proposal.status !== 'open') throw new LobbyError(409, 'Proposal is no longer open');
        if (proposal.expires_at && Date.parse(proposal.expires_at) <= w.economicNow) {
          throw new LobbyError(409, 'Proposal has expired');
        }
        let parks = null;
        let payload = {};
        if (input.type === 'cancel' || input.type === 'reject') {
          if (input.type === 'cancel' && proposal.proposer_id !== actor) {
            throw new LobbyError(403, 'Only the proposer can cancel');
          }
          if (input.type === 'reject' && proposal.recipient_id !== actor) {
            throw new LobbyError(403, 'Only the recipient can reject');
          }
          if (proposal.escrow_amount > 0 && !w.parks.has(proposal.buyer_id)) {
            throw new LobbyError(409, 'Buyer is no longer in this world');
          }
          await save(w);
          if (proposal.escrow_amount > 0) {
            const staged = stageRefundProposal({
              buyer: w.parks.get(proposal.buyer_id).engine,
              escrowAmount: proposal.escrow_amount,
              makePark
            });
            parks = buildParksMap(w, new Map([[proposal.buyer_id, staged.buyer]]));
          }
        } else {
          if (!w.parks.has(proposal.buyer_id) || !w.parks.has(proposal.seller_id)) {
            throw new LobbyError(409, 'Counterparty is no longer in this world');
          }
          if (proposal.recipient_id !== actor) {
            throw new LobbyError(403, `Only the recipient can ${input.type}`);
          }
          if (input.type === 'accept') {
            const sellerInitiated = proposal.proposer_id === proposal.seller_id;
            const reserved = proposal.reserved_sample_ids || proposal.sample_ids || [];
            if (sellerInitiated && input.sampleIds !== undefined && input.sampleIds !== null) {
              if (!Array.isArray(input.sampleIds)) {
                throw new LobbyError(400, 'sampleIds must be an array');
              }
              const given = [...input.sampleIds].sort((a, b) => a - b);
              const expected = [...reserved].sort((a, b) => a - b);
              if (given.length !== expected.length || given.some((v, idx) => v !== expected[idx])) {
                throw new LobbyError(409, 'Selected samples do not match seller reservation');
              }
            }
            const sampleIds = sellerInitiated ? reserved : input.sampleIds;
            await save(w);
            const staged = stageAcceptProposal({
              seller: w.parks.get(proposal.seller_id).engine,
              buyer: w.parks.get(proposal.buyer_id).engine,
              proposal,
              sampleIds,
              makePark
            });
            parks = buildParksMap(w, new Map([[proposal.seller_id, staged.seller], [proposal.buyer_id, staged.buyer]]));
            payload = { sampleIds: sellerInitiated ? null : sampleIds };
          } else {
            const direction = actor === proposal.buyer_id ? 'buy' : 'sell';
            const terms = validateProposalTerms({
              counterpartyId: proposal.proposer_id,
              direction,
              site: input.site === undefined ? proposal.site : input.site,
              minGrade: input.minGrade ?? proposal.min_grade,
              allowDegraded: input.allowDegraded ?? Boolean(proposal.allow_degraded),
              quantity: input.quantity ?? proposal.quantity,
              unitPrice: input.unitPrice ?? proposal.unit_price,
              expiresHours: input.expiresHours ?? 24,
              sampleIds: direction === 'sell' ? input.sampleIds : undefined,
              note: input.note ?? '',
              idempotencyKey: input.idempotencyKey
            });
            const quote = freightQuote(id, proposal.seller_id, proposal.buyer_id, 'amber');
            if (!quote) throw new LobbyError(409, 'Freight route unavailable');
            await save(w);
            const staged = stageCreateProposal({
              proposer: w.parks.get(actor).engine,
              buyerId: proposal.buyer_id,
              sellerId: proposal.seller_id,
              terms,
              freightPerUnit: quote.fee,
              makePark
            });
            const overrides = new Map();
            if (actor === proposal.buyer_id) {
              overrides.set(proposal.buyer_id, staged.proposer);
            } else if (proposal.escrow_amount > 0) {
              const refunded = stageRefundProposal({
                buyer: w.parks.get(proposal.buyer_id).engine,
                escrowAmount: proposal.escrow_amount,
                makePark
              });
              overrides.set(proposal.buyer_id, refunded.buyer);
            }
            if (overrides.size > 0) parks = buildParksMap(w, overrides);
            payload = {
              sampleIds: terms.sampleIds.length ? terms.sampleIds : null,
              site: input.site === undefined ? undefined : terms.site,
              minGrade: terms.minGrade,
              allowDegraded: terms.allowDegraded,
              quantity: terms.quantity,
              unitPrice: terms.unitPrice,
              expiresHours: terms.expiresHours,
              note: terms.note,
              idempotencyKey: terms.idempotencyKey
            };
          }
        }
        try {
          const result = await store.respondProposal(
            id, actor, proposal.id, input.type, w.revision, w.ticks, parks, payload
          );
          if (!result) throw new LobbyError(409, 'Proposal action rejected. Refresh proposals.');
          worlds.delete(id);
          return { ...result, ...view(await open(id, actor), actor) };
        } catch (error) { worlds.delete(id); throw error; }
      });
    },
    async supply(token, id) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        const [agreements, obligations, worldObligations, fills, sellOffers, proposals] = await Promise.all([
          store.listSupplyAgreements(id, actor),
          store.listSupplyObligations(id, actor),
          store.listWorldObligationsForReputation ? store.listWorldObligationsForReputation(id) : [],
          store.listOrderFills ? store.listOrderFills(id) : [],
          store.listOffers ? store.listOffers(id) : [],
          store.listProposals ? store.listProposals(id, actor) : []
        ]);
        const nameOf = mid => w.parks.get(mid)?.name || 'Former member';
        const repSource = store.listWorldObligationsForReputation ? worldObligations : obligations;
        const reputation = computeReputation(repSource.map(normalizeObligationForStats), fills, [actor]).get(actor) || null;
        const members = [...w.parks]
          .filter(([mid]) => mid !== actor)
          .map(([mid, park]) => ({
            id: mid,
            name: park.name,
            region: location(id, mid).region,
            freightEstimate: freightQuote(id, actor, mid, 'amber')
          }));
        return {
          agreements: agreements.map(ag => ({
            ...ag,
            buyer: nameOf(ag.buyer_id),
            seller: nameOf(ag.seller_id),
            role: ag.buyer_id === actor ? 'buyer' : 'seller',
            mine: ag.proposer_id === actor,
            canAccept: ag.status === 'proposed' && ag.proposer_id !== actor,
            canCancel: ag.status === 'proposed' || ag.status === 'active'
          })),
          obligations: obligations.map(ob => {
            const openWindow = !ob.grace_until || Date.parse(ob.grace_until) > w.economicNow;
            return {
              ...ob,
              buyer: nameOf(ob.buyer_id),
              seller: nameOf(ob.seller_id),
              role: ob.buyer_id === actor ? 'buyer' : 'seller',
              canFund: ob.status === 'funding_required' && ob.buyer_id === actor && openWindow,
              canDeliver: ob.status === 'funded' && ob.seller_id === actor && openWindow
            };
          }),
          reputation,
          members,
          mySamples: availableAmberSamples(w, actor, sellOffers, proposals)
        };
      });
    },
    async supplyCommand(token, id, input) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        if (!input || typeof input !== 'object' || Array.isArray(input) ||
            !['propose', 'accept', 'cancel', 'fund', 'deliver'].includes(input.type)) {
          throw new LobbyError(400, 'Invalid supply action');
        }
        let parks = null;
        let payload = {};
        if (input.type === 'propose') {
          const terms = validateAgreementTerms(input);
          if (terms.counterpartyId === actor) throw new LobbyError(409, 'Cannot propose a supply agreement with yourself');
          if (!w.parks.has(terms.counterpartyId)) throw new LobbyError(404, 'Counterparty is not in this world');
          if (terms.idempotencyKey && store.listSupplyAgreements) {
            const existing = (await store.listSupplyAgreements(id, actor)).find(
              a => a.proposer_id === actor && a.idempotency_key === terms.idempotencyKey
            );
            if (existing) return { agreementId: existing.id, status: existing.status, ...view(w, actor) };
          }
          const buyerId = terms.direction === 'buy' ? actor : terms.counterpartyId;
          const sellerId = terms.direction === 'sell' ? actor : terms.counterpartyId;
          if (!freightQuote(id, sellerId, buyerId, 'amber')) throw new LobbyError(409, 'Freight route unavailable');
          await save(w);
          payload = { ...terms, buyerId, sellerId };
        } else if (input.type === 'accept' || input.type === 'cancel') {
          if (typeof input.agreementId !== 'string' || !offerIdPattern.test(input.agreementId)) {
            throw new LobbyError(400, 'Invalid agreement ID');
          }
          const ag = store.getSupplyAgreement
            ? await store.getSupplyAgreement(id, actor, input.agreementId)
            : (await store.listSupplyAgreements(id, actor)).find(a => a.id === input.agreementId);
          if (!ag) throw new LobbyError(404, 'Supply agreement not found');
          if (ag.buyer_id !== actor && ag.seller_id !== actor) throw new LobbyError(403, 'Not a party to this agreement');
          if (input.type === 'accept') {
            if (!w.parks.has(ag.buyer_id) || !w.parks.has(ag.seller_id)) {
              throw new LobbyError(409, 'Counterparty is no longer in this world');
            }
            if (ag.status !== 'proposed') throw new LobbyError(409, 'Supply agreement unavailable');
            if (ag.proposer_id === actor) throw new LobbyError(403, 'Only the recipient can accept');
            await save(w);
          } else {
            if (!['proposed', 'active'].includes(ag.status)) {
              throw new LobbyError(409, 'Supply agreement cannot be cancelled');
            }
            const activeOb = ag.status === 'active'
              ? (store.getActiveSupplyObligation
                  ? await store.getActiveSupplyObligation(id, ag.id)
                  : (await store.listSupplyObligations(id, actor)).find(
                      ob => ob.agreement_id === ag.id && ['funding_required', 'funded'].includes(ob.status)
                    ))
              : null;
            if (activeOb?.grace_until && Date.parse(activeOb.grace_until) <= w.economicNow) {
              throw new LobbyError(409, 'Obligation grace period has expired');
            }
            if (activeOb && activeOb.status === 'funded' && activeOb.escrow_funded > 0) {
              if (!w.parks.has(ag.buyer_id)) {
                throw new LobbyError(409, 'Buyer is no longer in this world');
              }
              await save(w);
              const refunded = stageRefundProposal({
                buyer: w.parks.get(ag.buyer_id).engine,
                escrowAmount: activeOb.escrow_funded,
                makePark
              });
              parks = buildParksMap(w, new Map([[ag.buyer_id, refunded.buyer]]));
            } else {
              await save(w);
            }
          }
          payload = { agreementId: ag.id };
        } else {
          if (typeof input.obligationId !== 'string' || !offerIdPattern.test(input.obligationId)) {
            throw new LobbyError(400, 'Invalid obligation ID');
          }
          const ob = store.getSupplyObligation
            ? await store.getSupplyObligation(id, actor, input.obligationId)
            : (await store.listSupplyObligations(id, actor)).find(row => row.id === input.obligationId);
          if (!ob) throw new LobbyError(404, 'Supply obligation not found');
          if (ob.grace_until && Date.parse(ob.grace_until) <= w.economicNow) {
            throw new LobbyError(409, 'Obligation grace period has expired');
          }
          if (input.type === 'fund') {
            if (ob.buyer_id !== actor) throw new LobbyError(403, 'Only the buyer can fund this obligation');
            if (ob.status !== 'funding_required') throw new LobbyError(409, 'Obligation is not awaiting funding');
            await save(w);
            const staged = stageFundObligation({
              buyer: w.parks.get(actor).engine,
              amount: ob.escrow_required,
              makePark
            });
            parks = buildParksMap(w, new Map([[actor, staged.buyer]]));
            payload = { obligationId: ob.id };
          } else {
            if (ob.seller_id !== actor) throw new LobbyError(403, 'Only the seller can deliver this obligation');
            if (ob.status !== 'funded') throw new LobbyError(409, 'Obligation is not funded for delivery');
            if (!w.parks.has(ob.buyer_id)) throw new LobbyError(409, 'Buyer is no longer in this world');
            const ag = store.getSupplyAgreement
              ? await store.getSupplyAgreement(id, actor, ob.agreement_id)
              : (await store.listSupplyAgreements(id, actor)).find(a => a.id === ob.agreement_id);
            if (!ag || ag.status !== 'active') throw new LobbyError(409, 'Supply agreement is not active');
            await save(w);
            const staged = stageDeliverObligation({
              seller: w.parks.get(ob.seller_id).engine,
              buyer: w.parks.get(ob.buyer_id).engine,
              obligation: normalizeObligationForStats(ob),
              spec: { site: ag.site || null, minGrade: ag.min_grade, allowDegraded: Boolean(ag.allow_degraded) },
              sampleIds: input.sampleIds,
              allowPartial: Boolean(ag.allow_partial),
              makePark
            });
            parks = buildParksMap(w, new Map([[ob.seller_id, staged.seller], [ob.buyer_id, staged.buyer]]));
            payload = { obligationId: ob.id, sampleIds: input.sampleIds };
          }
        }
        try {
          const result = await store.supplyAction(id, actor, input.type, w.revision, w.ticks, parks, payload);
          if (!result) throw new LobbyError(409, 'Supply action rejected. Refresh agreements.');
          worlds.delete(id);
          return { ...result, ...view(await open(id, actor), actor) };
        } catch (error) { worlds.delete(id); throw error; }
      });
    },
    async economy(token, id) {
      const actor = await store.authenticate(token);
      return serial(id, async () => {
        const w = await open(id, actor);
        const [events, orders, fills, rawAgreements, rawObligations, openProposals] = await Promise.all([
          store.listEconomicEvents ? store.listEconomicEvents(id) : [],
          store.listPurchaseOrders ? store.listPurchaseOrders(id) : [],
          store.listOrderFills ? store.listOrderFills(id) : [],
          store.countWorldActiveAgreements
            ? store.countWorldActiveAgreements(id)
            : (store.listSupplyAgreements ? store.listSupplyAgreements(id, actor) : []),
          store.listWorldObligationsForReputation
            ? store.listWorldObligationsForReputation(id)
            : (store.listSupplyObligations ? store.listSupplyObligations(id, actor) : []),
          store.listWorldOpenProposalEscrow
            ? store.listWorldOpenProposalEscrow(id)
            : (store.listProposals ? store.listProposals(id, actor) : [])
        ]);
        const agreements = Array.isArray(rawAgreements)
          ? rawAgreements
          : Array.from({ length: Number(rawAgreements) || 0 }, () => ({ status: 'active' }));
        const normalizedEvents = events.map(normalizeEventForStats);
        const normalizedFills = fills.map(normalizeFillForStats);
        const obligations = rawObligations.map(normalizeObligationForStats);
        const summary = summarizeEconomy({
          events: normalizedEvents,
          orders,
          fills: normalizedFills,
          agreements,
          obligations,
          proposals: openProposals,
          parks: w.parks
        });
        const activity = summary.recentActivity(actor);
        const { recentActivity: _omit, ...metrics } = summary;
        const industryById = new Map([...w.parks].map(([mid, park]) => [mid, park.engine.industry?.()]));
        const repById = computeReputation(obligations, normalizedFills, [...w.parks.keys()]);
        return {
          ...metrics,
          activity,
          directory: industry.businessDirectory(w, actor, industryById, repById)
        };
      });
    },
    pulse,
    start() { if (!timer) timer = setInterval(() => { void pulse(); }, 100); },
    async stop() {
      clearInterval(timer);
      timer = undefined;
      await Promise.all([...worlds.keys()].map(id => serial(id, async () => {
        const w = worlds.get(id);
        if (w) await save(w);
        worlds.delete(id);
      })));
    }
  };
}
module.exports = { createRuntime };
