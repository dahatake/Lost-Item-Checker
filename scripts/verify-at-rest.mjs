import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../api/package.json', import.meta.url));
const { BlobServiceClient } = require('@azure/storage-blob');
const { DefaultAzureCredential } = require('@azure/identity');

const url = process.env.DATA_ACCOUNT_URL;
if (!url) throw new Error('DATA_ACCOUNT_URL is required. Run from a network with access to the private endpoint.');
const container = new BlobServiceClient(url, new DefaultAzureCredential()).getContainerClient(process.env.DATA_CONTAINER ?? 'data');
const counts = { stay: 0, item: 0, photo: 0, thumb: 0 };
let inspected = 0;
const sealed = (value) => {
  assert.equal(typeof value?.iv, 'string', 'Missing IV');
  assert.equal(Buffer.from(value.iv, 'base64').length, 12, 'Invalid IV length');
  assert.equal(typeof value?.ct, 'string', 'Missing ciphertext');
  const bytes = Buffer.from(value.ct, 'base64');
  assert.ok(bytes.length >= 16, 'Ciphertext must include an authentication tag');
  assert.notEqual(bytes.subarray(0, 3).toString('hex'), 'ffd8ff', 'Unexpected unencrypted JPEG header');
};
const readJson = async (name) => JSON.parse((await container.getBlobClient(name).downloadToBuffer()).toString('utf8'));

for await (const b of container.listBlobsFlat({ includeMetadata: true })) {
  assert.match(b.name, /^u\/[0-9a-f]{64}\//, 'Blob path must start with a hashed owner, never a raw identity');
  const expiresAt = Number(b.metadata?.expiresat);
  assert.ok(Number.isFinite(expiresAt) && expiresAt > 0, `Missing expiresat metadata: ${b.name}`);
  if (/\/q\/[^/]+\.json$/.test(b.name)) continue;
  const doc = await readJson(b.name);
  assert.equal(doc.key, undefined, 'Key must never be stored on the server');
  if (b.name.endsWith('/stay.json')) {
    assert.equal(doc.expiresAt, expiresAt, 'Metadata expiry differs from document expiry');
    sealed(doc.title);
    for (const item of doc.items) { sealed(item.label); counts.item++; }
    counts.stay++;
  } else if (/\/p\/[^/]+\.json$/.test(b.name)) { sealed(doc); counts.photo++; }
  else if (/\/t\/[^/]+\.json$/.test(b.name)) { sealed(doc); counts.thumb++; }
  else throw new Error('Unexpected blob layout');
  inspected++;
}
assert.ok(inspected > 0, 'No data inspected: create a synthetic stay and photo first. Empty data is not a pass.');
console.log(JSON.stringify({ passed: true, inspected, counts, note: 'Shape/expiry checks only; see browser crypto tests for decryption and key isolation.' }));
