'use strict';

// Live-World Pacing Layer: deliberately paces solo progression in Dino Live
// so multiplayer systems (World Exchange, Supply Agreements, Consortiums,
// Lab Reagents, Commercial Lending, Company Equity, Freight, Covert Ops)
// are essential for mid/late progress. Never loaded by offline index.html.

const LIVE_PACING = Object.freeze({
  distantExpeditionDurationMult: 2.5,
  distantExpeditionCostMult: 1.6,
  soloExtractionSpeedMult: 0.45,
  reagentExtractionSpeedMult: 1.4,
  parkRevenueMult: 0.55,
  soloBankLoanCap: 15000,
  firstStarterDryosaurusEggHours: 1
});

/**
 * Configure non-destructive live pacing on a Dino Live engine instance `z`.
 * Sets `z.state.livePacing` (used by `20-sim.js` `earn()` for passive park revenue
 * and loan cap enforcement) and applies solo NPC bank debt cap wrappers when present.
 */
function applyLivePacing(z) {
  if (!z || typeof z !== 'object') return z;
  if (!z.state || typeof z.state !== 'object') z.state = {};
  z.state.livePacing = { ...LIVE_PACING };

  const sim = z.Sim;
  if (!sim || typeof sim !== 'object') return z;

  if (typeof sim.takeLoan === 'function' && !sim.takeLoan.__livePacingWrapped) {
    const origTakeLoan = sim.takeLoan;
    const wrappedTakeLoan = function pacedTakeLoan(amount) {
      const cap = z.state?.livePacing?.soloBankLoanCap ?? LIVE_PACING.soloBankLoanCap;
      const currentDebt = Number(z.state?.loan || 0);
      const requested = Math.round(Number(amount));
      if (Number.isFinite(requested) && requested > 0 && currentDebt + requested > cap) {
        return {
          ok: false,
          msg: `Solo bank loans are capped at £${cap.toLocaleString('en-GB')} in Live mode. Use Commercial Lending or Company Equity for larger financing.`
        };
      }
      return origTakeLoan.apply(this, arguments);
    };
    wrappedTakeLoan.__livePacingWrapped = true;
    sim.takeLoan = wrappedTakeLoan;
  }

  if (typeof sim.loanQuote === 'function' && !sim.loanQuote.__livePacingWrapped) {
    const origLoanQuote = sim.loanQuote;
    const wrappedLoanQuote = function pacedLoanQuote(amount) {
      const q = origLoanQuote.apply(this, arguments);
      const cap = z.state?.livePacing?.soloBankLoanCap ?? LIVE_PACING.soloBankLoanCap;
      const currentDebt = Number(z.state?.loan || 0);
      const maxBorrow = Math.max(0, cap - currentDebt);
      if (!q || !q.ok) {
        return q ? { ...q, maxBorrow: Math.min(q.maxBorrow ?? maxBorrow, maxBorrow) } : q;
      }
      const requested = Math.round(Number(amount));
      if (currentDebt + requested > cap) {
        return {
          ok: false,
          msg: `Solo bank loans are capped at £${cap.toLocaleString('en-GB')} in Live mode`,
          amount: requested,
          rate: 0,
          dailyInterest: 0,
          maxBorrow,
          factors: []
        };
      }
      return { ...q, maxBorrow: Math.min(q.maxBorrow ?? maxBorrow, maxBorrow) };
    };
    wrappedLoanQuote.__livePacingWrapped = true;
    sim.loanQuote = wrappedLoanQuote;
  }

  if (typeof sim.loanSummary === 'function' && !sim.loanSummary.__livePacingWrapped) {
    const origLoanSummary = sim.loanSummary;
    const wrappedLoanSummary = function pacedLoanSummary() {
      const s = origLoanSummary.apply(this, arguments);
      const cap = z.state?.livePacing?.soloBankLoanCap ?? LIVE_PACING.soloBankLoanCap;
      return s ? { ...s, max: Math.min(s.max ?? cap, cap) } : s;
    };
    wrappedLoanSummary.__livePacingWrapped = true;
    sim.loanSummary = wrappedLoanSummary;
  }

  return z;
}

/**
 * Return a concise, player-facing summary of active Live pacing multipliers and tips
 * for inclusion in world snapshots so the UI can display badges and tooltips.
 */
function describeLivePacing(region = null) {
  return {
    region: region || null,
    multipliers: {
      distantExpeditionDuration: LIVE_PACING.distantExpeditionDurationMult,
      distantExpeditionCost: LIVE_PACING.distantExpeditionCostMult,
      soloExtractionSpeed: LIVE_PACING.soloExtractionSpeedMult,
      reagentExtractionSpeed: LIVE_PACING.reagentExtractionSpeedMult,
      parkRevenue: LIVE_PACING.parkRevenueMult,
      soloBankLoanCap: LIVE_PACING.soloBankLoanCap
    },
    tips: [
      {
        id: 'distant_expeditions',
        title: 'Regional Dig Focus',
        summary: `Solo expeditions outside your home region cost ${LIVE_PACING.distantExpeditionCostMult}x and take ${LIVE_PACING.distantExpeditionDurationMult}x longer. Trade amber on the World Exchange or launch Consortium digs.`
      },
      {
        id: 'lab_reagents',
        title: 'Player-Synthesised Reagents',
        summary: `Solo DNA extraction runs at ${Math.round(LIVE_PACING.soloExtractionSpeedMult * 100)}% speed; player lab reagents boost extraction to ${LIVE_PACING.reagentExtractionSpeedMult}x speed and halve cash cost.`
      },
      {
        id: 'park_revenue',
        title: 'Live Park Pacing',
        summary: `Passive ticket & concession revenue ticks at ${Math.round(LIVE_PACING.parkRevenueMult * 100)}% solo pace. Fulfil Supply Agreements, Freight contracts, and Exchange trades to grow faster.`
      },
      {
        id: 'commercial_credit',
        title: 'Solo Bank Credit Cap',
        summary: `NPC bank debt is capped at £${LIVE_PACING.soloBankLoanCap.toLocaleString('en-GB')}. Raise larger capital via Commercial Lending or Company Equity.`
      }
    ]
  };
}

module.exports = {
  LIVE_PACING,
  applyLivePacing,
  describeLivePacing
};
