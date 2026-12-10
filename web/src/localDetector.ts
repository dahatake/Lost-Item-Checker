import type { DetectedObject, ObjectDetection } from '@tensorflow-models/coco-ssd';
import type { Candidate } from './api';

const labels: Readonly<Record<string, string>> = {
  backpack: 'リュック', handbag: 'ハンドバッグ', suitcase: 'スーツケース',
  umbrella: '傘', tie: 'ネクタイ', laptop: 'ノートパソコン',
  mouse: 'マウス', keyboard: 'キーボード', 'cell phone': '携帯電話',
  book: '本', toothbrush: '歯ブラシ', bottle: 'ボトル', scissors: 'はさみ',
  'teddy bear': 'ぬいぐるみ', 'sports ball': 'ボール',
};

export function localCandidates(detections: DetectedObject[]): Candidate[] {
  const seen = new Set<string>();
  const items: Candidate[] = [];
  for (const detection of detections) {
    if (!Object.hasOwn(labels, detection.class) || seen.has(detection.class)) continue;
    seen.add(detection.class);
    items.push({
      name: labels[detection.class], nameEn: detection.class, category: 'other', where: '',
      belongingProb: null, hotelProb: null, valuableProb: null, bucket: 'review',
    });
  }
  return items.slice(0, 12);
}

let loaded: Promise<ObjectDetection> | undefined;

async function loadDetector(): Promise<ObjectDetection> {
  const tf = await import('@tensorflow/tfjs-core');
  await import('@tensorflow/tfjs-backend-cpu');
  if (!(await tf.setBackend('cpu'))) throw new Error('端末内の画像解析を開始できませんでした。');
  const { load } = await import('@tensorflow-models/coco-ssd');
  return load({ modelUrl: '/models/coco-ssd/model.json' });
}

export async function detectLocally(previewUrl: string): Promise<Candidate[]> {
  const image = new Image();
  image.src = previewUrl;
  await image.decode();
  const canvas = document.createElement('canvas');
  const scale = 300 / Math.max(image.naturalWidth, image.naturalHeight);
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('写真を端末で読み取れませんでした。');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  try {
    loaded ??= loadDetector().catch((error) => { loaded = undefined; throw error; });
    const detector = await loaded;
    return localCandidates(await detector.detect(canvas, 20, 0.4));
  } finally {
    canvas.width = canvas.height = 0;
  }
}
