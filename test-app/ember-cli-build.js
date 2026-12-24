const fs = require('fs');
const path = require('path');
const EmberApp = require('ember-cli/lib/broccoli/ember-app');

// The service worker only speaks to the msw version it shipped with, and msw 3
// has no postinstall to refresh a committed copy
function copyMockServiceWorker() {
  let worker;
  try {
    worker = require.resolve('msw/mockServiceWorker.js');
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') return;
    throw error;
  }
  fs.copyFileSync(
    worker,
    path.join(__dirname, 'public', 'mockServiceWorker.js'),
  );
}

module.exports = async function (defaults) {
  copyMockServiceWorker();

  let app = new EmberApp(defaults, {
    '@embroider/macros': {
      setConfig: {
        'ember-data-factory-guy': {
          useStringIdsOnly: true,
          interceptor: process.env.INTERCEPTOR || 'msw',
        },
      },
    },
  });

  const { setConfig } = await import('@warp-drive/build-config');
  setConfig(app, __dirname, {
    deprecations: {
      DEPRECATE_STORE_EXTENDS_EMBER_OBJECT: false, // error if using store emberobject methods
    },
  });

  return app.toTree();
};
