// Works out the plan off the main thread, so the page stays quick while it searches.
import { buildSchedule } from './scheduler.js';

self.onmessage = ({ data }) => {
  const { score, ...plan } = buildSchedule(data);
  self.postMessage({ ...plan, points: Object.fromEntries(plan.ranked.map(rid => [rid, score(rid)])) });
};
