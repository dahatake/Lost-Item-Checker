import { app } from '@azure/functions';
import { BlobInfo, expiredBlobs, parseExpires } from '../lib/retention';
import { data, deleteBlob } from '../lib/store';

// Hourly sweep that deletes every blob whose stay has ended. Read paths also reject expired data,
// so a late sweep never exposes it; the storage lifecycle rule is only a last-resort backstop.
app.timer('purge', {
  schedule: '0 0 * * * *',
  runOnStartup: false,
  handler: async (_timer, context) => {
    const now = Date.now();
    const blobs: BlobInfo[] = [];
    for await (const b of data().listBlobsFlat({ includeMetadata: true })) {
      blobs.push({
        name: b.name,
        expiresAt: parseExpires(b.metadata),
        lastModified: b.properties.lastModified.getTime(),
      });
    }
    let deleted = 0;
    for (const name of expiredBlobs(blobs, now)) if (await deleteBlob(name)) deleted++;
    context.log(`purge: scanned=${blobs.length} deleted=${deleted}`);
  },
});
