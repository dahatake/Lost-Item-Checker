import { Container, CosmosClient } from '@azure/cosmos';
import { DefaultAzureCredential } from '@azure/identity';

export const credential = new DefaultAzureCredential();

let container: Container | undefined;
export function data(): Container {
  if (!container) {
    const client = new CosmosClient({ endpoint: process.env.COSMOS_ENDPOINT!, aadCredentials: credential });
    container = client.database(process.env.COSMOS_DATABASE ?? 'lic').container(process.env.COSMOS_CONTAINER ?? 'data');
  }
  return container;
}

/** Encrypted blob produced in the browser (AES-256-GCM). The server never sees the key. */
export interface Sealed {
  iv: string; // base64, 12 bytes
  ct: string; // base64 ciphertext+tag
}

interface Base {
  id: string;
  userId: string;
  type: string;
  expiresAt: number; // epoch ms
  ttl: number; // seconds, relative to last write
}

export interface StayDoc extends Base {
  type: 'stay';
  checkIn: string;
  checkOut: string;
  timeZone: string;
  title: Sealed;
  createdAt: number;
}

export interface PhotoDoc extends Base {
  type: 'photo';
  stayId: string;
  blob: Sealed;
  thumb: Sealed;
  createdAt: number;
}

export interface ItemDoc extends Base {
  type: 'item';
  stayId: string;
  photoId: string | null;
  label: Sealed;
  source: 'ai' | 'manual';
  belongingProb: number | null;
  valuableProb: number | null;
  checked: boolean;
  checkedAt: number | null;
  createdAt: number;
}

export interface QuotaDoc extends Base {
  type: 'quota';
  count: number;
}

export type AnyDoc = StayDoc | PhotoDoc | ItemDoc | QuotaDoc;
