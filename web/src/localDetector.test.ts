import { expect, it } from 'vitest';
import { localCandidates } from './localDetector';

it('offers portable detected objects in Japanese without claiming ownership', () => {
  const object = (name: string) => ({ class: name, bbox: [0, 0, 10, 10] as [number, number, number, number], score: 0.8 });
  expect(localCandidates([object('bed'), object('laptop'), object('laptop'), object('cell phone')]))
    .toMatchObject([
      { name: 'ノートパソコン', bucket: 'review', belongingProb: null },
      { name: '携帯電話', bucket: 'review', belongingProb: null },
    ]);
});
