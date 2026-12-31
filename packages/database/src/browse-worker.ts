import { parentPort, workerData } from 'node:worker_threads';
import { DomainError } from '@ecs/domain';
import { CatalogDatabase } from './catalog.js';
import type { BrowseSelection } from './library-browse.js';

const port = parentPort;
if (!port) throw new Error('Expected a browse worker');
const reader = new CatalogDatabase(workerData, {}, { readOnly: true });

port.on('message', (input: BrowseSelection | null) => {
  if (!input) {
    reader.close();
    port.close();
    return;
  }
  try {
    port.postMessage({ page: reader.browseLibrary(input) });
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    const { code, status, message, details } = error;
    port.postMessage({ error: { code, status, message, details } });
  }
});
