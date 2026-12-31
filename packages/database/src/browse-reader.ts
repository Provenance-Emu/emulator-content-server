import { Worker } from 'node:worker_threads';
import { DomainError } from '@ecs/domain';
import type { CatalogDatabase } from './catalog.js';
import type { BrowseSelection } from './library-browse.js';

type Page = ReturnType<CatalogDatabase['browseLibrary']>;
type Answer =
  | { page: Page }
  | { error: Pick<DomainError, 'code' | 'status' | 'message' | 'details'> };
type Pending = { resolve: (page: Page) => void; reject: (reason: Error) => void };

/** One serial SQLite reader per catalog. Worker messages and replies are FIFO. */
export class BrowseReader {
  private worker?: Worker;
  private readonly pending: Pending[] = [];

  read(filename: string, input: BrowseSelection): Promise<Page> {
    if (this.pending.length >= 32)
      throw new DomainError('server-busy', 503, 'Library busy. Try again shortly.');
    const worker = this.worker ?? this.start(filename);
    return new Promise<Page>((resolve, reject) => {
      worker.postMessage(input);
      this.pending.push({ resolve, reject });
      worker.ref();
    });
  }

  close(): void {
    this.worker?.postMessage(null);
  }

  private start(filename: string): Worker {
    const worker = new Worker(new URL('./browse-worker.js', import.meta.url), {
      workerData: filename,
    });
    this.worker = worker;
    const fail = (reason: Error) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      for (const request of this.pending.splice(0)) request.reject(reason);
    };
    worker.once('error', fail);
    worker.once('exit', () => fail(new Error('Catalog reader stopped')));
    worker.on('message', (answer: Answer) => {
      if (this.worker !== worker) return;
      const request = this.pending.shift();
      if (!this.pending.length) worker.unref();
      if ('error' in answer) {
        const { code, status, message, details } = answer.error;
        request?.reject(new DomainError(code, status, message, details));
      } else request?.resolve(answer.page);
    });
    return worker;
  }
}
