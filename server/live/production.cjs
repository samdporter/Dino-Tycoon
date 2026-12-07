const { LobbyError } = require('./lobby.cjs');
const { createPark } = require('./park.cjs');
const { reserveEscrowAmount } = require('./exchange.cjs');

const RECIPES = {
  lab_reagents: {
    id: 'lab_reagents',
    name: 'Laboratory Reagents',
    outputCommodity: 'lab_reagents',
    baseInputCost: 140,
    baseOutputQty: 4,
    commercialOutputQty: 5,
    durationMinutes: 5,
    eligibleFacilities: ['research_lab', 'live_cold_store']
  }
};

const PRESET_MODIFIERS = {
  independent: { commercialBonusQty: 0, commercialCostDiscount: 0.05 },
  cooperative: { commercialBonusQty: 1, commercialCostDiscount: 0.15 },
  industrial: { commercialBonusQty: 2, commercialCostDiscount: 0.25 }
};

function resolvePreset(preset) {
  const effective = preset === undefined || preset === null ? 'cooperative' : preset;
  if (typeof effective !== 'string' || !Object.prototype.hasOwnProperty.call(PRESET_MODIFIERS, effective)) {
    throw new LobbyError(400, 'Invalid collaboration preset');
  }
  return effective;
}

function quoteRecipe(recipeId, facility, preset = 'cooperative') {
  if (typeof recipeId !== 'string' || !Object.prototype.hasOwnProperty.call(RECIPES, recipeId)) {
    throw new LobbyError(400, 'Unknown production recipe');
  }
  const effectivePreset = resolvePreset(preset);
  const recipe = RECIPES[recipeId];
  const mod = PRESET_MODIFIERS[effectivePreset];
  const specialized = Boolean(facility && (facility.commercial || facility.type === 'live_cold_store'));

  const inputCost = specialized
    ? Math.round(recipe.baseInputCost * (1 - mod.commercialCostDiscount))
    : recipe.baseInputCost;
  const outputQuantity = specialized
    ? recipe.commercialOutputQty + mod.commercialBonusQty
    : recipe.baseOutputQty;
  const unitCost = Math.round(inputCost / outputQuantity);

  return {
    recipeId: recipe.id,
    name: recipe.name,
    outputCommodity: recipe.outputCommodity,
    inputCost,
    outputQuantity,
    unitCost,
    durationMinutes: recipe.durationMinutes,
    specialized,
    preset: effectivePreset
  };
}

function stageStartProduction({ ownerPark, facilityId, recipeId, industryView, preset = 'cooperative', makePark = createPark }) {
  if (!ownerPark || !industryView) throw new LobbyError(400, 'Invalid production request');
  if (!Number.isSafeInteger(facilityId) || facilityId < 1) {
    throw new LobbyError(400, 'Invalid facility ID');
  }
  if (typeof recipeId !== 'string' || !Object.prototype.hasOwnProperty.call(RECIPES, recipeId)) {
    throw new LobbyError(400, 'Unknown production recipe');
  }
  const recipe = RECIPES[recipeId];
  const facility = (industryView.facilities || []).find(f => f.id === facilityId);
  if (!facility) {
    throw new LobbyError(409, 'Production facility not found');
  }
  if (!recipe.eligibleFacilities.includes(facility.type)) {
    throw new LobbyError(409, 'Facility is not eligible for this production recipe');
  }
  if (!(facility.connected && facility.powered)) {
    throw new LobbyError(409, 'Connect and power the production facility first');
  }

  const rawCheckpoint = ownerPark.checkpoint();
  const ownerState = JSON.parse(rawCheckpoint).s || {};
  if (facility.type === 'research_lab' && (ownerState.research?.labOffline || 0) > 0) {
    throw new LobbyError(409, 'Laboratory is currently sealed/offline.');
  }

  const quote = quoteRecipe(recipeId, facility, preset);
  const owner = makePark({ save: rawCheckpoint });
  const debit = reserveEscrowAmount(owner, quote.inputCost);
  if (!debit.ok) throw new LobbyError(409, 'Insufficient funds to start production');

  return { owner, quote };
}

function stageCollectProduction({ ownerPark, job, makePark = createPark }) {
  if (!ownerPark || !job) throw new LobbyError(400, 'Invalid production collection request');
  const commodity = job.output_commodity ?? job.outputCommodity;
  const quantity = job.output_quantity ?? job.outputQuantity;
  if (typeof commodity !== 'string' || !Number.isSafeInteger(quantity) || quantity < 1) {
    throw new LobbyError(400, 'Invalid production job');
  }
  if (job.collected_at || job.collectedAt) {
    throw new LobbyError(409, 'Production job already collected');
  }

  const owner = makePark({ save: ownerPark.checkpoint() });
  const adj = owner.adjustCommodity(commodity, quantity);
  if (!adj.ok) throw new LobbyError(409, adj.msg);

  return { owner, newStock: adj.stock };
}

function productionView({ jobs = [], industryView, parkState, preset = 'cooperative', now = Date.now() } = {}) {
  const effectivePreset = resolvePreset(preset);
  const facilities = industryView?.facilities || [];

  const recipes = Object.values(RECIPES).map(recipe => {
    const eligibleOnline = facilities.filter(f =>
      recipe.eligibleFacilities.includes(f.type) && f.connected && f.powered
    );
    return {
      id: recipe.id,
      name: recipe.name,
      outputCommodity: recipe.outputCommodity,
      eligibleFacilities: [...recipe.eligibleFacilities],
      baseQuote: quoteRecipe(recipe.id, null, effectivePreset),
      facilityQuotes: eligibleOnline.map(f => ({
        facilityId: f.id,
        facilityType: f.type,
        facilityName: f.name,
        ...quoteRecipe(recipe.id, f, effectivePreset)
      }))
    };
  });

  const projectedJobs = (jobs || []).map(job => {
    const completesAt = job.completes_at ?? job.completesAt ?? null;
    const collectedAt = job.collected_at ?? job.collectedAt ?? null;
    const completesMs = completesAt === null
      ? NaN
      : (typeof completesAt === 'number' ? completesAt : Date.parse(completesAt));
    const readyToCollect = !collectedAt && Number.isFinite(completesMs) && completesMs <= now;
    return {
      id: job.id,
      recipeId: job.recipe_id ?? job.recipeId,
      facilityId: job.facility_id ?? job.facilityId,
      outputCommodity: job.output_commodity ?? job.outputCommodity,
      outputQuantity: job.output_quantity ?? job.outputQuantity,
      inputCost: job.input_cost ?? job.inputCost,
      specialized: Boolean(job.specialized),
      completesAt,
      collectedAt,
      readyToCollect,
      status: collectedAt ? 'collected' : readyToCollect ? 'ready' : 'in_progress'
    };
  });

  return {
    preset: effectivePreset,
    commodities: { lab_reagents: 0, ...(parkState?.liveCommodities || {}) },
    recipes,
    jobs: projectedJobs
  };
}

module.exports = {
  RECIPES,
  PRESET_MODIFIERS,
  quoteRecipe,
  stageStartProduction,
  stageCollectProduction,
  productionView
};
