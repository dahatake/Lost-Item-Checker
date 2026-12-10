import assert from 'node:assert/strict';
import { randomUUID, webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../api/package.json', import.meta.url));
const { CosmosClient } = require('@azure/cosmos');
const { DefaultAzureCredential } = require('@azure/identity');
if (!process.env.COSMOS_ENDPOINT) throw new Error('COSMOS_ENDPOINT is required');
const client = new CosmosClient({
  endpoint: process.env.COSMOS_ENDPOINT,
  aadCredentials: new DefaultAzureCredential(),
});
const container = client.database('lic').container('data');
const owner = `audit-synthetic:${randomUUID()}`;
const id = randomUUID();
let created = false;
try {
  const key = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const plaintext = Buffer.from('synthetic audit label, not a user photo');
  const ciphertext = Buffer.from(await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext));
  const doc = { id, userId: owner, type: 'item', stayId: randomUUID(),
    label: { iv: Buffer.from(iv).toString('base64'), ct: ciphertext.toString('base64') },
    expiresAt: Date.now() + 60_000, ttl: 60 };
  // Managed identity role propagation may lag immediately after a temporary audit identity is created.
  for (let attempt = 0; ; attempt++) {
    try { await container.items.create(doc); created = true; break; }
    catch (e) {
      if (e.code !== 403 || attempt >= 5) throw e;
      await new Promise((resolve) => setTimeout(resolve, 20_000));
    }
  }
  const { resource } = await container.item(id, owner).read();
  assert.equal(resource.label.ct, doc.label.ct);
  assert.ok(!JSON.stringify(resource).includes(plaintext.toString()));
  assert.equal(resource.key, undefined);
  assert.equal(resource.ttl, 60);
  const decrypted = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, Buffer.from(resource.label.ct, 'base64'));
  assert.deepEqual(Buffer.from(decrypted), plaintext);
  const wrong = await container.item(id, `${owner}-other`).read();
  assert.equal(wrong.resource, undefined);
  const { resources } = await container.items.query(
    { query: 'SELECT * FROM c WHERE c.id = @id', parameters: [{ name: '@id', value: id }] },
    { partitionKey: owner },
  ).fetchAll();
  assert.equal(resources.length, 1);
  console.log('PASS: private Cosmos CRUD, ciphertext round-trip, TTL, and partition isolation (synthetic data only)');
} finally {
  if (created) await container.item(id, owner).delete();
  client.dispose();
}
