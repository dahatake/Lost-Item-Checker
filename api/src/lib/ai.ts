import { credential } from './store';

const SCOPE = 'https://cognitiveservices.azure.com/.default';
const MAX_CANDIDATES = 12;

export interface Candidate {
  name: string; // Japanese display name
  nameEn: string;
  where: string; // Japanese location hint
  category: string;
}

export interface ScoredCandidate extends Candidate {
  belongingProb: number | null;
  hotelProb: number | null;
  valuableProb: number | null;
  bucket: Bucket;
}

export type Bucket = 'suggested' | 'review' | 'fixture';

/** Thresholds chosen so that ambiguous objects are surfaced for the user instead of being silently dropped. */
export function bucketOf(belongingProb: number | null, hotelProb: number | null): Bucket {
  if (belongingProb === null || hotelProb === null) return 'suggested';
  if (belongingProb >= 0.6) return 'suggested';
  if (hotelProb >= 0.75) return 'fixture';
  return 'review';
}

function endpoint(): string {
  return (process.env.FOUNDRY_ENDPOINT ?? '').replace(/\/+$/, '');
}

async function bearer(): Promise<string> {
  const t = await credential.getToken(SCOPE);
  return `Bearer ${t.token}`;
}

const CANDIDATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'nameEn', 'where', 'category'],
        properties: {
          name: { type: 'string', description: '日本語の短い品名 (例: iPhone充電器)' },
          nameEn: { type: 'string', description: 'Short English name' },
          where: { type: 'string', description: '写真内の場所 (例: ベッド脇のコンセント)' },
          category: {
            type: 'string',
            enum: ['electronics', 'documents', 'wallet_cards', 'clothing', 'toiletries', 'medicine', 'accessories', 'bags', 'other'],
          },
        },
      },
    },
  },
} as const;

const SYSTEM_PROMPT = `あなたは旅行者の忘れ物防止を手伝うアシスタントです。
ホテルの客室で宿泊者がチェックイン時に撮影した写真から、宿泊者が持ち込んだ「持ち帰るべき私物」を列挙してください。
- 客室の備品(家具、テレビ、照明、ケトル、ドライヤー、備え付けアメニティ、リモコン、電話、ハンガー等)は含めない。判断が難しい物は含めてよい。
- 同じ物を重複させない。最大${MAX_CANDIDATES}件。見えない物を推測で追加しない。
- 人物・顔・書類の文字内容は記述しない。品名と場所だけを書く。`;

export async function proposeCandidates(imageB64: string): Promise<Candidate[]> {
  const res = await fetch(`${endpoint()}/openai/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: await bearer() },
    body: JSON.stringify({
      model: process.env.CHAT_DEPLOYMENT ?? 'gpt-6.2-sol',
      reasoning_effort: 'low',
      max_completion_tokens: 4000,
      response_format: { type: 'json_schema', json_schema: { name: 'candidates', strict: true, schema: CANDIDATE_SCHEMA } },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'この写真に写っている、宿泊者の持ち物を列挙してください。' },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imageB64}`, detail: 'high' } },
          ],
        },
      ],
    }),
  });
  if (!res.ok) throw Object.assign(new Error(`chat ${res.status}`), { upstream: res.status });
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new Error('chat_missing_content');
  const parsed = JSON.parse(content) as { items?: unknown };
  if (!Array.isArray(parsed.items)) throw new Error('chat_invalid_items');
  const seen = new Set<string>();
  return parsed.items
    .filter((c) => c && typeof c.name === 'string' && c.name.trim())
    .filter((c) => (seen.has(c.name) ? false : (seen.add(c.name), true)))
    .slice(0, MAX_CANDIDATES)
    .map((c) => ({
      name: c.name.trim().slice(0, 40),
      nameEn: String(c.nameEn ?? '').trim().slice(0, 60),
      where: String(c.where ?? '').trim().slice(0, 40),
      category: String(c.category ?? 'other'),
    }));
}

export interface DecisionAnswer {
  type: string;
  noul?: number;
  choice?: string;
  probabilities?: Record<string, number>;
}

export function buildDecisionRequest(cands: Candidate[], imageB64: string | null) {
  const listing = cands.map((c, i) => `#${i}: ${c.nameEn || c.name} (${c.name}) — ${c.where}`).join('\n');
  const questions: Record<string, unknown> = {};
  cands.forEach((c, i) => {
    const label = `object #${i} "${c.nameEn || c.name}" located at "${c.where}"`;
    questions[`own_${i}`] = {
      type: 'choice',
      instructions: `Who owns ${label}? Decide whether the traveler must pack it when leaving the hotel room.`,
      criteria: {
        guest: "Traveler's own portable belonging brought into the room; must be packed before leaving.",
        hotel: 'Hotel property, furniture, fixture or complimentary amenity that stays in the room.',
        unknown: 'Cannot tell from the photo and description.',
      },
    };
    questions[`val_${i}`] = {
      type: 'noul',
      instructions: `Would leaving ${label} behind be costly, hard to replace, or disrupt the rest of the trip?`,
      criteria: {
        true: 'Valuable, travel-critical, or hard to replace (e.g. passport, wallet, phone, charger, keys, medicine).',
        false: 'Cheap or easy to replace.',
      },
    };
  });
  const state = imageB64
    ? `A traveler photographed a hotel room at check-in: image:room.jpg\nObjects detected in the photo:\n${listing}`
    : `Objects a traveler listed for a hotel room:\n${listing}`;
  const body: Record<string, unknown> = {
    model: process.env.DECISION_DEPLOYMENT ?? 'decision-1-1',
    state,
    questions,
  };
  if (imageB64) body.assets = { 'room.jpg': { type: 'image', format: 'jpeg', data_base64: imageB64 } };
  return body;
}

export async function decide(body: Record<string, unknown>): Promise<Record<string, DecisionAnswer>> {
  const res = await fetch(`${endpoint()}/providers/microsoft/v1/systemone`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: await bearer() },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Object.assign(new Error(`decision ${res.status}`), { upstream: res.status });
  const out = (await res.json()) as { answers?: Record<string, DecisionAnswer> };
  if (!out.answers || typeof out.answers !== 'object') throw new Error('decision_missing_answers');
  return out.answers;
}

export function applyDecisions(cands: Candidate[], answers: Record<string, DecisionAnswer> | null): ScoredCandidate[] {
  return cands.map((c, i) => {
    const own = answers?.[`own_${i}`]?.probabilities;
    const val = answers?.[`val_${i}`]?.noul;
    const belongingProb = typeof own?.guest === 'number' ? own.guest : null;
    const hotelProb = typeof own?.hotel === 'number' ? own.hotel : null;
    return {
      ...c,
      belongingProb,
      hotelProb,
      valuableProb: typeof val === 'number' ? val : null,
      bucket: bucketOf(belongingProb, hotelProb),
    };
  });
}

export async function analyzePhoto(imageB64: string, log: (m: string) => void): Promise<{ items: ScoredCandidate[]; decision: boolean }> {
  const cands = await proposeCandidates(imageB64);
  if (cands.length === 0) return { items: [], decision: false };
  try {
    const answers = await decide(buildDecisionRequest(cands, imageB64));
    if (cands.some((_, i) => {
      const probabilities = answers[`own_${i}`]?.probabilities;
      return !probabilities || !['guest', 'hotel', 'unknown'].every((k) =>
        Number.isFinite(probabilities[k]) && probabilities[k] >= 0 && probabilities[k] <= 1);
    })) throw new Error('decision_invalid_probabilities');
    return { items: applyDecisions(cands, answers), decision: true };
  } catch (e) {
    log(`decision unavailable: ${(e as Error).message}`);
    return { items: applyDecisions(cands, null), decision: false };
  }
}
