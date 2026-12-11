import { expect, test } from '@playwright/test';

test('public deployment protects API and exposes GitHub but not Microsoft sign-in', async ({ page, request }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'GitHub でログイン' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Microsoft.*ログイン/ })).toHaveCount(0);
  expect((await request.get('/.auth/login/aad', { maxRedirects: 0 })).status()).toBe(404);
  expect((await request.get('/api/me')).status()).toBe(401);
  const response = await request.get('/', { failOnStatusCode: true });
  expect(response.headers()['content-security-policy']).toContain("script-src 'self'");
  expect(errors).toEqual([]);
});

for (const mode of ['manual', 'local', 'cloud']) {
test(`mobile checklist and crypto-shredding (mock API, ${mode})`, async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const cloudPhotoAnalysis = mode === 'cloud';
  const expectedItem = mode === 'local' ? 'ノートパソコン' : '合成テスト充電器';
  const stays: Record<string, unknown>[] = [];
  const photos: Record<string, unknown>[] = [];
  const items: Record<string, unknown>[] = [];
  const writes: string[] = [];
  const errors: string[] = [];
  let analyzeCalls = 0;
  let failDelete = mode === 'manual';
  const offOrigin: string[] = [];
  const modelResponses: number[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== new URL(baseURL!).origin) offOrigin.push(url.origin);
  });
  page.on('response', (response) => {
    if (new URL(response.url()).pathname.startsWith('/models/coco-ssd/')) modelResponses.push(response.status());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/', '');
    const method = request.method();
    const body = request.postDataJSON() as Record<string, unknown> | null;
    if (method !== 'GET' && path !== 'analyze') writes.push(JSON.stringify(body));
    let response: unknown;
    if (path === 'me') response = { provider: 'github', name: 'synthetic-user', vaultId: 'github:test', analyzeDailyLimit: 30, cloudPhotoAnalysis };
    else if (path === 'stays' && method === 'POST') {
      stays.push({ ...body, id: 'stay-0001', createdAt: Date.now(), expiresAt: Date.now() + 86_400_000 });
      response = { stay: stays[0] };
    } else if (path === 'stays') response = { stays };
    else if (path === 'analyze') {
      analyzeCalls++;
      response = {
      decision: true,
      limit: 30,
      items: [{ name: '合成テスト充電器', nameEn: 'charger', where: '机の上', category: 'electronics',
        belongingProb: 0.9, hotelProb: 0.01, valuableProb: 0.8, bucket: 'suggested' }],
      };
    }
    else if (path.endsWith('/photos') && method === 'POST') {
      photos.push({ ...body, id: 'photo-0001', createdAt: Date.now() });
      response = { photo: photos[0] };
    } else if (path.includes('/photos/') && method === 'GET') response = { photo: photos[0] };
    else if (path.endsWith('/items') && method === 'POST') {
      for (const item of body?.items as Record<string, unknown>[]) {
        items.push({ ...item, id: `item-${items.length}`, checked: false, checkedAt: null, valuableProb: 0.8, createdAt: Date.now() });
      }
      response = { items };
    } else if (path.includes('/items/') && method === 'PATCH') {
      const item = items.find((item) => item.id === path.split('/').at(-1))!;
      Object.assign(item, body);
      response = { ok: true, checkedAt: body?.checked ? Date.now() : null };
    } else if (path === 'stays/stay-0001' && method === 'DELETE') {
      if (failDelete) {
        failDelete = false;
        await route.fulfill({ status: 500, json: { error: 'test_delete_failure' } });
        return;
      }
      stays.length = photos.length = items.length = 0;
      response = { deleted: 3 };
    } else if (path === 'stays/stay-0001') response = { stay: stays[0], photos, items };
    else throw new Error(`Unexpected mock request ${method} ${path}`);
    await route.fulfill({ json: response });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '＋ 新しい滞在を登録' }).click();
  await page.getByPlaceholder('例：〇〇ホテル 1203号室').fill('合成テストホテル');
  await page.getByRole('button', { name: '作成', exact: true }).click();
  await expect(page.getByRole('heading', { name: '合成テストホテル' })).toBeVisible();
  await page.locator('input[type=file]').last().setInputFiles(mode === 'local' ? 'tests/thinkpad-cc0.jpg' : 'public/icon-180.png');
  if (cloudPhotoAnalysis) {
    await page.getByRole('button', { name: /クラウドAIで候補を作る/ }).click();
    await page.getByRole('button', { name: '同意してAIで解析する' }).click();
    await expect(page.locator('.cand-body input')).toHaveValue('合成テスト充電器');
    await page.getByRole('button', { name: '選んだ1件をチェックリストに追加' }).click();
  } else {
    await expect(page.getByText('写真の平文をサーバーに送らないため、クラウドAI解析は無効です。')).toBeVisible();
    await expect(page.getByRole('button', { name: /クラウドAIで候補を作る/ })).toHaveCount(0);
    if (mode === 'local') {
      await page.getByRole('button', { name: '端末内AIで候補を作る' }).click();
      await expect(page.getByText('候補は端末内で検出しました。', { exact: false })).toBeVisible({ timeout: 45_000 });
      expect(modelResponses).toEqual([200, 200, 200, 200, 200, 200]);
      await expect(page.locator('.cand-body input').filter({ visible: true }).first()).toHaveValue(expectedItem);
      await page.getByRole('button', { name: /件をチェックリストに追加/ }).click();
    } else {
      await page.getByRole('button', { name: /手動で追加する/ }).click();
      await page.getByPlaceholder(/手動で追加/).fill(expectedItem);
      await page.getByRole('combobox', { name: '対応する写真' }).selectOption('photo-0001');
      await page.getByRole('button', { name: '追加', exact: true }).click();
    }
  }
  await expect(page.getByText(expectedItem, { exact: false })).toBeVisible();
  await page.reload();
  await expect(page.getByText(expectedItem, { exact: false })).toBeVisible();
  await page.getByRole('button', { name: /出発前チェックを始める/ }).click();
  await expect(page.getByRole('img', { name: `${expectedItem}を撮影した写真` })).toBeVisible();
  await page.getByRole('button', { name: new RegExp(expectedItem) }).click();
  await expect(page.getByText('登録した項目をすべて確認しました。', { exact: false })).toBeVisible();
  expect(writes.join('')).not.toContain('合成テスト');
  expect(writes.join('')).not.toContain(expectedItem);
  expect(writes.join('')).not.toContain('机の上');
  expect(analyzeCalls).toBe(cloudPhotoAnalysis ? 1 : 0);
  expect(offOrigin).toEqual([]);
  expect(String(photos[0].blob)).not.toContain('data:image');
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: /今すぐ削除して終了/ }).click();
  if (mode === 'manual') {
    await expect(page.locator('.error')).toBeVisible();
    await expect(page.getByRole('img', { name: `${expectedItem}を撮影した写真` })).toHaveCount(0);
    await expect(page.getByText(expectedItem, { exact: false })).toHaveCount(0);
    await page.getByRole('link', { name: /滞在の詳細に戻る/ }).click();
    await page.getByRole('button', { name: /この滞在のデータを今すぐ削除/ }).click();
  }
  await expect(page.getByText('登録されている滞在はありません。')).toBeVisible();
  const keys = await page.evaluate(async () => new Promise<unknown[]>((resolve, reject) => {
    const request = indexedDB.open('lic-keys', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('keys').objectStore('keys').getAll();
      read.onsuccess = () => { resolve(read.result); db.close(); };
    };
  }));
  expect(keys).toEqual([]);
  expect(errors).toEqual([]);
});
}
