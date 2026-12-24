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

// A stale mockServiceWorker.js never confirms a stop, so the wait is bounded
async function waitForPendingStop(timeout) {
  const waitingFor = pendingStop;
  if (!waitingFor) return;

  let timer;
  const timedOut = await Promise.race([
    waitingFor,
    new Promise((resolve) => {
      timer = setTimeout(resolve, timeout, true);
    }),
  ]);
  clearTimeout(timer);

  if (pendingStop !== waitingFor) return;
  pendingStop = undefined;
  if (timedOut) {
    console.warn(
      `[ember-data-factory-guy] The previous MSW worker did not stop within ${timeout}ms, so the next one is starting anyway. If this repeats, mockServiceWorker.js is probably out of date: run 'npx msw init <PUBLIC_DIR>'.`,
    );
  }
}

export default class RequestManagerMSW extends RequestManager {
  // shorter than common test timeouts, so the warning appears before a failure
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
    } else {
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
    await waitForPendingStop(RequestManagerMSW.stopTimeout);
    if (this.worker.readyState === 1) return;
    await this.worker.start({ quiet: this._settings.quiet });
  }

  _stopWorker() {
    const stopped = this.worker.stop();
    pendingStop = Promise.resolve(stopped).catch(() => {});
    return stopped;
  }
}
