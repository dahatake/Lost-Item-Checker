import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./store', () => ({ credential: { getToken: vi.fn().mockResolvedValue({ token: 'synthetic-token' }) } }));
import { analyzePhoto, proposeCandidates } from './ai';

afterEach(() => vi.unstubAllGlobals());

describe('AI response validation', () => {
  it('does not present a missing chat response as a successful empty checklist', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ choices: [] })));
    await expect(proposeCandidates('/9j/synthetic')).rejects.toThrow('chat_missing_content');
  });

  it('rejects invalid item structures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      choices: [{ message: { content: '{"items":null}' } }],
    })));
    await expect(proposeCandidates('/9j/synthetic')).rejects.toThrow('chat_invalid_items');
  });

  it('makes Decision failure visible and preserves candidates for manual review', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({
        choices: [{ message: { content: JSON.stringify({ items: [
          { name: '充電器', nameEn: 'charger', where: '机', category: 'electronics' },
        ] }) } }],
      }))
      .mockResolvedValueOnce(Response.json({ answers: {} })));
    const warn = vi.fn();
    const result = await analyzePhoto('/9j/synthetic', warn);
    expect(result.decision).toBe(false);
    expect(result.items[0]).toMatchObject({ name: '充電器', bucket: 'suggested', belongingProb: null });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('decision_invalid_probabilities'));
  });
});
