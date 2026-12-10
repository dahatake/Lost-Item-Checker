import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../api/package.json', import.meta.url));
const { CosmosClient } = require('@azure/cosmos');
const { DefaultAzureCredential } = require('@azure/identity');

const endpoint = process.env.COSMOS_ENDPOINT;
if (!endpoint) throw new Error('COSMOS_ENDPOINT is required. Run from a network with access to the private endpoint.');
const client = new CosmosClient({ endpoint, aadCredentials: new DefaultAzureCredential() });
const container = client.database('lic').container('data');
let inspected = 0;
const counts = { stay: 0, photo: 0, item: 0 };
const sealed = (value) => {
  assert.equal(typeof value?.iv, 'string', 'Missing IV');
  assert.equal(Buffer.from(value.iv, 'base64').length, 12, 'Invalid IV length');
  assert.equal(typeof value?.ct, 'string', 'Missing ciphertext');
  const bytes = Buffer.from(value.ct, 'base64');
  assert.ok(bytes.length >= 16, 'Ciphertext must include an authentication tag');
  assert.notEqual(bytes.subarray(0, 3).toString('hex'), 'ffd8ff', 'Unexpected unencrypted JPEG header');
};
try {
  const iterator = container.items.query('SELECT * FROM c WHERE c.type != "quota"', { maxItemCount: 20 });
  for await (const page of iterator.getAsyncIterator()) {
    for (const doc of page.resources) {
      assert.ok(Number.isInteger(doc.ttl) && doc.ttl > 0, 'Missing positive TTL');
      assert.ok(Number.isFinite(doc.expiresAt), 'Missing expiry');
      assert.ok(Math.abs((doc._ts + doc.ttl) * 1000 - doc.expiresAt) < 60_000, 'TTL differs from absolute expiry');
      assert.equal(doc.key, undefined, 'Key must never be stored on the server');
      if (doc.type === 'stay') sealed(doc.title);
      else if (doc.type === 'item') sealed(doc.label);
      else if (doc.type === 'photo') { sealed(doc.blob); sealed(doc.thumb); }
      else throw new Error('Unexpected document type');
      counts[doc.type]++;
      inspected++;
    }
  }
  assert.ok(inspected > 0, 'No data inspected: create a synthetic stay and photo first. Empty data is not a pass.');
  console.log(JSON.stringify({ passed: true, inspected, counts, note: 'Shape/TTL checks only; see browser crypto tests for decryption and key isolation.' }));
} finally {
  client.dispose();
}
