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
const offerIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
              // The SQL function checks the actor checkpoint against the committed revision.
              w.dirty=true;await save(w);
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
