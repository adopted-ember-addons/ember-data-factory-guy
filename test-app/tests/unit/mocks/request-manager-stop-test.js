import { module, test } from 'qunit';
import { setupTest } from 'ember-qunit';
import FactoryGuy, {
  RequestManagerMSW,
  setupFactoryGuy,
} from 'ember-data-factory-guy';

// Stands in for an msw 3 worker, whose stop() settles asynchronously
function fakeWorker({ readyState = 0 } = {}) {
  let finishStop;
  const worker = {
    readyState,
    calls: [],
    async start() {
      worker.calls.push('start');
      worker.readyState = 1;
    },
    stop() {
      worker.calls.push('stop');
      worker.readyState = 0;
      worker.stopped = new Promise((resolve) => (finishStop = resolve));
      return worker.stopped;
    },
    finishStop: () => finishStop(),
  };
  return worker;
}

module('Unit | RequestManager | stop', function (hooks) {
  setupTest(hooks);

  test('FactoryGuy.reset returns what the request manager stop returns', async function (assert) {
    const worker = fakeWorker({ readyState: 1 });
    FactoryGuy.setRequestManager(new RequestManagerMSW(worker));

    const stopped = FactoryGuy.reset();
    assert.strictEqual(stopped, worker.stopped);
    assert.strictEqual(FactoryGuy.requestManager, null);

    worker.finishStop();
    await stopped;
  });

  test('setupFactoryGuy afterEach waits for the request manager to stop', async function (assert) {
    const worker = fakeWorker({ readyState: 1 });
    let afterEach;
    setupFactoryGuy({
      beforeEach() {},
      afterEach: (callback) => (afterEach = callback),
    });
    FactoryGuy.setRequestManager(new RequestManagerMSW(worker));

    const stopped = afterEach();
    assert.strictEqual(stopped, worker.stopped);

    worker.finishStop();
    await stopped;
  });

  test('a new MSW request manager does not start before the previous one has stopped', async function (assert) {
    const first = fakeWorker();
    const second = fakeWorker();
    const previous = new RequestManagerMSW(first);
    await previous.start();
    previous.stop();

    const starting = new RequestManagerMSW(second).start();
    await new Promise((resolve) => setTimeout(resolve));
    assert.deepEqual(second.calls, [], 'waiting on the previous stop');

    first.finishStop();
    await starting;
    assert.deepEqual(second.calls, ['start']);
  });

  test('a failed stop does not block the next start', async function (assert) {
    const failing = {
      stop: () => Promise.reject(new Error('stop failed')),
    };
    await assert.rejects(new RequestManagerMSW(failing).stop(), /stop failed/);

    const worker = fakeWorker();
    await new RequestManagerMSW(worker).start();
    assert.deepEqual(worker.calls, ['start']);
  });

  test('an already started worker is not started again, nor a stopped one stopped', async function (assert) {
    const worker = fakeWorker({ readyState: 1 });
    const requestManager = new RequestManagerMSW(worker);
    await requestManager.start();
    assert.deepEqual(worker.calls, []);

    const stopping = requestManager.stop();
    worker.finishStop();
    await stopping;
    await requestManager.stop();
    assert.deepEqual(worker.calls, ['stop']);
  });
});
