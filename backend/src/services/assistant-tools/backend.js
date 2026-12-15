/**
 * Data backend for the copilot's tools: thin pointers at the existing services.
 *
 * Tools never import services directly; they call this object. Production uses the live
 * PostGIS-backed services below. The agent eval swaps in a fixture backend (setBackend) so its
 * cases are deterministic and do not need a database, while still exercising the real model.
 */

const liveBackend = {
  async scoreLocation({ lat, lng, sector }) {
    const orchestrator = require('../scoringOrchestrator');
    return orchestrator.scoreLocation({ lat, lng, sector }, { requestId: 'assistant-agent' });
  },
  async getOpportunities(query) {
    return require('../investor-opportunities.service').getOpportunities(query);
  },
  async getZoneBrief(id, opts) {
    return require('../investor-opportunities.service').getZoneBrief(id, opts);
  },
  async compareZones({ ids, sector }) {
    return require('../investor-opportunities.service').compareZones({ zones: ids.join(','), sector });
  },
  async retrievePolicy({ sector, keywords }) {
    return require('../policy-rag.service').retrievePolicyContext({ sector, keywords });
  },
};

let current = liveBackend;

function getBackend() {
  return current;
}

/** Replace the backend (tests / eval). Pass nothing to restore the live one. */
function setBackend(backend) {
  current = backend ? { ...liveBackend, ...backend } : liveBackend;
}

module.exports = { getBackend, setBackend, liveBackend };
