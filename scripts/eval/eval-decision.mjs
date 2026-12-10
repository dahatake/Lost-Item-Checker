// Evaluates Microsoft-Decision-1.1 as the "guest belonging vs hotel property" gate,
// using the production request builder (api/dist/src/lib/ai.js), and compares it with gpt-6.2-sol.
// Usage: FOUNDRY_ENDPOINT=... node scripts/eval/eval-decision.mjs  (requires `az login` and `npm run build` in api/)
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { CASES } from './cases.mjs';

const require = createRequire(import.meta.url);
const ai = require('../../api/dist/src/lib/ai.js');
const { credential } = require('../../api/dist/src/lib/store.js');

const endpoint = process.env.FOUNDRY_ENDPOINT.replace(/\/+$/, '');
const token = async () => (await credential.getToken('https://cognitiveservices.azure.com/.default')).token;

async function gptClassify(c) {
  const res = await fetch(`${endpoint}/openai/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await token()}` },
    body: JSON.stringify({
      model: 'gpt-6.2-sol',
      reasoning_effort: 'low',
      max_completion_tokens: 2000,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'own',
          strict: true,
          schema: {
            type: 'object', additionalProperties: false, required: ['owner'],
            properties: { owner: { type: 'string', enum: ['guest', 'hotel', 'unknown'] } },
          },
        },
      },
      messages: [
        { role: 'system', content: 'Classify an object seen in a hotel room photo. guest = traveler\'s own portable belonging that must be packed; hotel = hotel property/fixture/amenity that stays.' },
        { role: 'user', content: `Object: ${c.nameEn} (${c.name}) located at ${c.where}` },
      ],
    }),
  });
  if (!res.ok) throw new Error(`gpt ${res.status}`);
  return JSON.parse((await res.json()).choices[0].message.content).owner;
}

const brier = (rows, key) => rows.reduce((s, r) => s + (r[key] - (r.label === 'guest' ? 1 : 0)) ** 2, 0) / rows.length;

async function main() {
  const rows = [];
  // Production shape: one request per photo with several objects (batches of 10).
  for (let i = 0; i < CASES.length; i += 10) {
    const batch = CASES.slice(i, i + 10);
    const t0 = Date.now();
    const answers = await ai.decide(ai.buildDecisionRequest(batch, null));
    const ms = Date.now() - t0;
    ai.applyDecisions(batch, answers).forEach((s, j) => rows.push({ ...batch[j], ...s, batchMs: ms }));
  }
  for (const r of rows) r.gpt = await gptClassify(r);

  const n = rows.length;
  const decArg = rows.filter((r) => (r.belongingProb >= r.hotelProb ? 'guest' : 'hotel') === r.label).length;
  const gptAcc = rows.filter((r) => r.gpt === r.label).length;
  const guests = rows.filter((r) => r.label === 'guest');
  const hotels = rows.filter((r) => r.label === 'hotel');
  const hiddenGuests = guests.filter((r) => r.bucket === 'fixture');
  const suggestedHotels = hotels.filter((r) => r.bucket === 'suggested');
  const valuableRows = rows.filter((r) => r.label === 'guest');
  const valAcc = valuableRows.filter((r) => (r.valuableProb >= 0.5) === r.valuable).length;

  const summary = {
    n,
    decision_argmax_accuracy: +(decArg / n).toFixed(3),
    decision_brier_guest: +brier(rows, 'belongingProb').toFixed(3),
    gpt_label_accuracy: +(gptAcc / n).toFixed(3),
    buckets: {
      guest_in_suggested: guests.filter((r) => r.bucket === 'suggested').length,
      guest_in_review: guests.filter((r) => r.bucket === 'review').length,
      guest_hidden_as_fixture: hiddenGuests.length,
      hotel_in_fixture: hotels.filter((r) => r.bucket === 'fixture').length,
      hotel_in_review: hotels.filter((r) => r.bucket === 'review').length,
      hotel_in_suggested: suggestedHotels.length,
    },
    valuable_accuracy_on_guest_items: +(valAcc / valuableRows.length).toFixed(3),
    median_batch_latency_ms: rows.map((r) => r.batchMs).sort((a, b) => a - b)[Math.floor(n / 2)],
    errors: {
      hidden_guest_items: hiddenGuests.map((r) => r.name),
      hotel_items_suggested: suggestedHotels.map((r) => r.name),
      gpt_misses: rows.filter((r) => r.gpt !== r.label).map((r) => `${r.name}:${r.gpt}`),
    },
  };
  console.log(JSON.stringify(summary, null, 2));
  writeFileSync(new URL('./last-result.json', import.meta.url), JSON.stringify({ summary, rows }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
