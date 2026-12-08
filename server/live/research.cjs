// Explicit research commands. Never forward arbitrary options or method names.
function researchCommand(z, action) {
  const api = z.Sim.research;
  const id = value => Number.isSafeInteger(value) && value > 0;
  const known = (items, value) => typeof value === 'string' && items.some(item => item.id === value);
  const species = value => known(z.DATA.animals.filter(a => !a.modern), value);
  const scientist = value => value === undefined || id(value);
  switch (action.type) {
    case 'researchBuyLot':
      if (id(action.lotId)) return api.buyLot(action.lotId);
      break;
    case 'researchExtract':
      if (action.useReagent !== undefined && typeof action.useReagent !== 'boolean') break;
      if (id(action.sampleId) && scientist(action.staffId)) {
        return action.useReagent
          ? api.startExtraction(action.sampleId, action.staffId, { useReagent: true })
          : api.startExtraction(action.sampleId, action.staffId);
      }
      break;
    case 'researchExpedition':
      if (known(z.DATA.sites, action.site)) return api.startExpedition(action.site);
      break;
    case 'researchEquipment':
      if (known(z.DATA.equipment, action.equipment)) return api.buyEquipment(action.equipment);
      break;
    case 'researchHire':
      if (id(action.candidateId)) return api.hireScientist(action.candidateId);
      break;
    case 'researchCancel':
      if (id(action.jobId)) return api.cancelJob(action.jobId);
      break;
    case 'researchFocus':
      if (action.species === null || species(action.species)) return api.setFocus(action.species);
      break;
    case 'researchSplice':
      if (action.guide !== undefined && (typeof action.guide !== 'number' || !Number.isFinite(action.guide) || action.guide < 0 || action.guide > 1)) {
        throw new Error('Invalid research command');
      }
      if (species(action.species) && known(z.DATA.traits, action.trait) && scientist(action.staffId)) {
        const guideOpts = action.guide !== undefined ? { guide: action.guide } : undefined;
        return guideOpts
          ? api.startSplice(action.species, action.trait, action.staffId, guideOpts)
          : api.startSplice(action.species, action.trait, action.staffId);
      }
      break;
    default:
      throw new Error('Unsupported command');
  }
  throw new Error('Invalid research command');
}

function researchView(z) {
  const api = z.Sim.research;
  const items = list => list.map(({id, name}) => ({id, name}));
  return {
    summary: api.summary(),
    sites: api.sites().map(site=>{
      if(!z.state?.liveRegion||!api.expeditionInfo)return site;
      const q=api.expeditionInfo(site.id);
      return {
        ...site,
        expedition: {
          cost: q.cost, cashCost: q.cashCost,
          days: q.days, minDays: q.minDays, maxDays: q.maxDays,
          region: q.region, local: q.local, distant: Boolean(q.distant), discount: q.discount,
          canStart: q.canStart, why: q.why
        }
      };
    }),
    equipment: api.equipment(),
    traits: items(z.DATA.traits),
    species: items(z.DATA.animals.filter(a => !a.modern)),
    ...(z.state ? { commodities: z.state.liveCommodities || {} } : {})
  };
}
module.exports = { researchCommand, researchView };
