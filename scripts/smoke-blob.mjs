import assert from 'node:assert/strict';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../api/package.json', import.meta.url));
const { BlobServiceClient } = require('@azure/storage-blob');
const { DefaultAzureCredential } = require('@azure/identity');
if (!process.env.DATA_ACCOUNT_URL) throw new Error('DATA_ACCOUNT_URL is required');
const container = new BlobServiceClient(process.env.DATA_ACCOUNT_URL, new DefaultAzureCredential())
  .getContainerClient(process.env.DATA_CONTAINER ?? 'data');
const owner = createHash('sha256').update(`audit-synthetic:${randomUUID()}`).digest('hex');
const blob = container.getBlockBlobClient(`u/${owner}/s/${randomUUID()}/stay.json`);
let created = false;
try {
  const key = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const plaintext = Buffer.from('synthetic audit label, not a user photo');
  const ciphertext = Buffer.from(await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext));
  const expiresAt = Date.now() + 60_000;
  const doc = { title: { iv: Buffer.from(iv).toString('base64'), ct: ciphertext.toString('base64') }, expiresAt, items: [], photos: [] };
  const body = Buffer.from(JSON.stringify(doc));
  // Role propagation may lag immediately after a temporary audit identity is created.
  for (let attempt = 0; ; attempt++) {
    try {
      await blob.upload(body, body.length, { metadata: { expiresat: String(expiresAt) }, conditions: { ifNoneMatch: '*' } });
      created = true;
      break;
    } catch (e) {
      if (e.statusCode !== 403 || attempt >= 5) throw e;
      await new Promise((resolve) => setTimeout(resolve, 20_000));
    }
  }
  const props = await blob.getProperties();
  assert.equal(props.metadata.expiresat, String(expiresAt));
  const stored = (await blob.downloadToBuffer()).toString('utf8');
  assert.ok(!stored.includes(plaintext.toString()));
  const read = JSON.parse(stored);
  assert.equal(read.key, undefined);
  const decrypted = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, Buffer.from(read.title.ct, 'base64'));
  assert.deepEqual(Buffer.from(decrypted), plaintext);
  await assert.rejects(blob.upload(body, body.length, { conditions: { ifNoneMatch: '*' } }), (e) => e.statusCode === 409);
  console.log('PASS: private Blob CRUD, ciphertext round-trip, expiry metadata, and create-only conditions (synthetic data only)');
} finally {
  if (created) await blob.deleteIfExists();
}
