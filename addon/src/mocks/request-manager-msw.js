import {
  macroCondition,
  dependencySatisfies,
  importSync,
} from '@embroider/macros';
import RequestWrapper from './request-wrapper';
import RequestManager, {
  getKey,
  getTypeUrl,
  assignMockId,
} from './request-manager';

// msw 3 stops asynchronously, and its workers share one service worker
// registration, so a start must not overlap the previous stop
let pendingStop;

// A stale mockServiceWorker.js never confirms a stop
function rejectAfter(stopped, timeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `[ember-data-factory-guy] The MSW worker did not stop within ${timeout}ms. mockServiceWorker.js is probably out of date: run 'npx msw init <PUBLIC_DIR>'.`,
        ),
      );
    }, timeout);
    Promise.resolve(stopped)
      .finally(() => clearTimeout(timer))
      .then(resolve, reject);
  });
}

export default class RequestManagerMSW extends RequestManager {
  // shorter than common test timeouts, so this error is the one reported
  static stopTimeout = 1500;

  _settings = {
    delay: 0,
    quiet: true, // quiet by default makes tests a lot faster
  };

  constructor(worker) {
    super();
    if (worker) {
      this.worker = worker;
      return;
    }

    if (macroCondition(dependencySatisfies('msw', '*'))) {
      const { setupWorker } = importSync('msw/browser');
      worker = new setupWorker();
      this.worker = worker;
    } else {
      throw new Error('RequestManagerMSW needs msw dependency');
    }
  }

  get handlers() {
    return this.worker.listHandlers();
  }

  addHandler(handler) {
    let http, delay;
    // msw 3 documents these subpaths as their home; msw 2 only has the root
    if (macroCondition(dependencySatisfies('msw', '^3.0.0'))) {
      ({ http } = importSync('msw/http'));
      ({ delay } = importSync('msw/utils/delay'));
    } else if (macroCondition(dependencySatisfies('msw', '*'))) {
      // unguarded, this breaks Embroider builds of apps without msw
      ({ http, delay } = importSync('msw'));
    }

    let { type, url } = getTypeUrl(handler),
      key = getKey(type, url),
      wrapper = this.wrappers[key];

    if (!wrapper) {
      wrapper = new RequestWrapper();
      const mswHandler = http[type.toLowerCase()](
        url,
        async ({ request, params }) => {
          await delay(this._settings.delay);
          return await wrapper.handleRequest({
            request: request.clone(),
            params,
          });
        },
      );
      this.worker.use(mswHandler);
      this.wrappers[key] = wrapper;
    }

    let index = wrapper.addHandler(handler);
    assignMockId(type, url, index, handler);
  }

  // readyState only exists on msw 3, which rejects a redundant start or stop
  // where msw 2 merely warns
  async start() {
    const starting = this._startWorker();
    this._starting = starting;
    try {
      await starting;
    } finally {
      if (this._starting === starting) this._starting = undefined;
    }
  }

  stop() {
    // msw 3 drops or half applies a stop made while its worker is starting
    if (this._starting && this.worker.readyState !== undefined) {
      const stopAfterStart = () => {
        // returning pendingStop here would make this promise wait on itself
        if (this.worker.readyState !== 0) return this._stopWorker();
      };
      const stopped = this._starting.then(stopAfterStart, stopAfterStart);
      pendingStop = stopped.catch(() => {});
      return stopped;
    }
    if (this.worker.readyState === 0) return pendingStop;
    return this._stopWorker();
  }

  async _startWorker() {
    await pendingStop;
    if (this.worker.readyState === 1) return;
    await this.worker.start({ quiet: this._settings.quiet });
  }

  _stopWorker() {
    const stopped = this.worker.stop();
    // msw 2 stops synchronously
    if (typeof stopped?.then !== 'function') return stopped;

    const bounded = rejectAfter(stopped, RequestManagerMSW.stopTimeout);
    pendingStop = bounded.catch(() => {});
    return bounded;
  }
}
