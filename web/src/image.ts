// Image preparation. Re-encoding through a canvas drops all metadata (EXIF, GPS, device info)
// before anything is encrypted or sent for analysis.

export const MAX_SIDE = 1568; // Microsoft-Decision image limit: 280..1568 px per side
const MIN_SIDE = 280;
const THUMB_SIDE = 320;
const MAX_PHOTO_BYTES = 1_300_000;

export interface PreparedPhoto {
  jpeg: Uint8Array<ArrayBuffer>;
  thumb: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('image_decode_failed'));
    };
    img.src = url;
  });
}

export function fitSize(w: number, h: number, maxSide: number, minSide = 0): { w: number; h: number } {
  const scale = Math.min(1, maxSide / Math.max(w, h));
  let nw = Math.round(w * scale);
  let nh = Math.round(h * scale);
  if (minSide && Math.min(nw, nh) < minSide) {
    // Pad small images and extreme panoramas without distortion.
    nw = Math.max(minSide, nw);
    nh = Math.max(minSide, nh);
  }
  return { w: Math.max(1, nw), h: Math.max(1, nh) };
}

async function encode(img: HTMLImageElement, maxSide: number, quality: number, minSide = 0): Promise<Uint8Array<ArrayBuffer>> {
  const { w, h } = fitSize(img.naturalWidth, img.naturalHeight, maxSide, minSide);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas_unavailable');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  const s = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * s;
  const dh = img.naturalHeight * s;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('encode_failed');
  return new Uint8Array(await blob.arrayBuffer());
}

export async function preparePhoto(file: Blob): Promise<PreparedPhoto> {
  const img = await loadImage(file);
  let quality = 0.82;
  let jpeg = await encode(img, MAX_SIDE, quality, MIN_SIDE);
  while (jpeg.length > MAX_PHOTO_BYTES && quality > 0.4) {
    quality -= 0.15;
    jpeg = await encode(img, MAX_SIDE, quality, MIN_SIDE);
  }
  if (jpeg.length > MAX_PHOTO_BYTES) throw new Error('写真の容量が大きすぎます。範囲を狭めて撮影してください。');
  const thumb = await encode(img, THUMB_SIDE, 0.7);
  return { jpeg, thumb, width: img.naturalWidth, height: img.naturalHeight };
}

export function jpegUrl(bytes: Uint8Array<ArrayBuffer>): string {
  return URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
}
