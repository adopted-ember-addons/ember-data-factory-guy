import { module, test } from 'qunit';
import { setupTest } from 'ember-qunit';
import FactoryGuy, {
  RequestManagerMSW,
  setupFactoryGuy,
} from 'ember-data-factory-guy';

const tick = () => new Promise((resolve) => setTimeout(resolve));

async function assertSettlesWithWorker(assert, stopped, worker) {
  let settled = false;
  const done = stopped.then(() => (settled = true));
  await tick();
  assert.false(settled, 'pending until the worker has stopped');

  worker.finishStop();
  await done;
  assert.true(settled);
}

module('Unit | RequestManager | stop', function (hooks) {
  setupTest(hooks);

  let releases = [];
  const { stopTimeout } = RequestManagerMSW;

  // A fake left unsettled by a failed assertion would hold up later starts
  hooks.afterEach(async function () {
    releases.forEach((release) => release());
    releases = [];
    RequestManagerMSW.stopTimeout = stopTimeout;
    await tick();
  });

  // Stands in for an msw 3 worker: stop() settles asynchronously, and with
  // deferStart readyState stays 0 until finishStart()
  function fakeWorker({ readyState = 0, deferStart = false } = {}) {
    let finishStart = () => {};
    let finishStop = () => {};
    const worker = {
      readyState,
      calls: [],
      async start() {
        worker.calls.push('start');
        if (deferStart) {
          await new Promise((resolve) => (finishStart = resolve));
        }
        worker.readyState = 1;
      },
      stop() {
        worker.calls.push('stop');
        worker.readyState = 0;
        worker.stopped = new Promise((resolve) => (finishStop = resolve));
        return worker.stopped;
      },
      finishStart: () => finishStart(),
      finishStop: () => finishStop(),
    };
    releases.push(async () => {
      finishStart();
      await tick();
      finishStop();
    });
    return worker;
  }

  test('FactoryGuy.reset returns a promise for the request manager stop', async function (assert) {
    assert.expect(3);
    const worker = fakeWorker({ readyState: 1 });
    FactoryGuy.setRequestManager(new RequestManagerMSW(worker));

    const stopped = FactoryGuy.reset();
    assert.strictEqual(FactoryGuy.requestManager, null);
    await assertSettlesWithWorker(assert, stopped, worker);
  });

  test('setupFactoryGuy afterEach waits for the request manager to stop', async function (assert) {
    assert.expect(2);
    const worker = fakeWorker({ readyState: 1 });
    let afterEach;
    setupFactoryGuy({
      beforeEach() {},
      afterEach: (callback) => (afterEach = callback),
    });
    FactoryGuy.setRequestManager(new RequestManagerMSW(worker));

    await assertSettlesWithWorker(assert, afterEach(), worker);
  });

  test('a new MSW request manager does not start before the previous one has stopped', async function (assert) {
    const first = fakeWorker();
    const second = fakeWorker();
    const previous = new RequestManagerMSW(first);
    await previous.start();
    previous.stop();

    const starting = new RequestManagerMSW(second).start();
    await tick();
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

  test('a stop that never settles rejects, and the next start then proceeds', async function (assert) {
    assert.timeout(1000);
    RequestManagerMSW.stopTimeout = 20;
    const stuck = new RequestManagerMSW(fakeWorker({ readyState: 1 }));
    const stopping = stuck.stop();

    const worker = fakeWorker();
    const starting = new RequestManagerMSW(worker).start();

    await assert.rejects(stopping, /npx msw init <PUBLIC_DIR>/);
    await starting;
    assert.deepEqual(worker.calls, ['start']);
  });

  test('a stop during an unfinished start stops the worker once started', async function (assert) {
    const worker = fakeWorker({ deferStart: true });
    const requestManager = new RequestManagerMSW(worker);
    const starting = requestManager.start();
    await tick();
    const stopping = requestManager.stop();

    const next = fakeWorker();
    const nextStarting = new RequestManagerMSW(next).start();

    worker.finishStart();
    await starting;
    await tick();
    assert.deepEqual(worker.calls, ['start', 'stop']);
    assert.deepEqual(next.calls, [], 'waiting on the deferred stop');

    worker.finishStop();
    await stopping;
    await nextStarting;
    assert.deepEqual(next.calls, ['start']);
  });

  test('a stop before the worker has been asked to start still stops it', async function (assert) {
    const worker = fakeWorker();
    const requestManager = new RequestManagerMSW(worker);
    const starting = requestManager.start();
    const stopping = requestManager.stop();

    await starting;
    await tick();
    assert.deepEqual(worker.calls, ['start', 'stop']);

    worker.finishStop();
    await stopping;
  });

  test('a stop during a start that fails still settles', async function (assert) {
    const worker = fakeWorker();
    worker.start = () => Promise.reject(new Error('start failed'));
    const requestManager = new RequestManagerMSW(worker);
    const starting = requestManager.start();
    const stopping = requestManager.stop();

    await assert.rejects(starting, /start failed/);
    await stopping;
    assert.deepEqual(worker.calls, []);
  });

  test('an msw 2 worker is stopped immediately, even while starting', async function (assert) {
    const worker = fakeWorker({ deferStart: true });
    delete worker.readyState;
    worker.stop = () => {
      worker.calls.push('stop');
    };
    const requestManager = new RequestManagerMSW(worker);
    const starting = requestManager.start();
    await tick();

    assert.strictEqual(requestManager.stop(), undefined);
    assert.deepEqual(worker.calls, ['start', 'stop']);

    worker.finishStart();
    await starting;
  });
});
