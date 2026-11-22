// Starts one service on its own, e.g. to bring one back after stopping it during the demo.
// Usage: npm run service -- notify      (auth | menu | order | queue | notify | report | gateway)
const path = require('path');

const FILES = {
  gateway: 'gateway/index.js',
  auth: 'services/auth/index.js',
  menu: 'services/menu/index.js',
  order: 'services/order/index.js',
  queue: 'services/queue/index.js',
  notify: 'services/notification/index.js',
  notification: 'services/notification/index.js',
  report: 'services/reporting/index.js',
  reporting: 'services/reporting/index.js',
};

const name = (process.argv[2] || '').toLowerCase();
if (!FILES[name]) {
  console.error(`Usage: npm run service -- <${Object.keys(FILES).join('|')}>`);
  process.exit(1);
}
require(path.join(__dirname, '..', FILES[name]));
