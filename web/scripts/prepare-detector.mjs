import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const source = 'https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/';
const target = new URL('../public/models/coco-ssd/', import.meta.url);
const files = {
  'model.json': '3770b2528339b1e3340cb74360e1e40401816b009779aeb8d0cce3a4353ea3a9',
  'group1-shard1of5': '0e7af0f713e98521252321f7f84892c31cefccccec3ac64c84e5065b75ed5646',
  'group1-shard2of5': '74cc6cfc2c4510c9cd81b8ad4cebf6f6a8f305119bb365ce0eb96276da38519a',
  'group1-shard3of5': '50383033f893eae136392a403e8f70ade5efd90867df5695c4ca5ac640e14f38',
  'group1-shard4of5': 'd856dc534c780068bbf6c666ce1516df2c8433d87578aa31fcdf197de7058cc2',
  'group1-shard5of5': '3d356f1fb6dfca6af78c56db34d9326706d0196e303f9de6b04f236ca79ed309',
  'LICENSE.txt': '58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd',
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
await mkdir(target, { recursive: true });
await Promise.all(Object.entries(files).map(async ([name, expected]) => {
  const destination = new URL(name, target);
  try {
    if (sha256(await readFile(destination)) === expected) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const url = name === 'LICENSE.txt' ? 'https://raw.githubusercontent.com/tensorflow/tfjs-models/master/LICENSE' : new URL(name, source);
  const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`Detector asset ${name}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== expected) throw new Error(`Detector asset ${name}: SHA-256 mismatch`);
  await writeFile(destination, bytes);
}));
