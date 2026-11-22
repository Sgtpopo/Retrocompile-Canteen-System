// Loads the single root .env and exposes typed settings to every process.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const env = process.env;

const urls = {
  auth: env.AUTH_URL || 'http://localhost:4001',
  menu: env.MENU_URL || 'http://localhost:4002',
  order: env.ORDER_URL || 'http://localhost:4003',
  queue: env.QUEUE_URL || 'http://localhost:4004',
  notify: env.NOTIFY_URL || 'http://localhost:4005',
  report: env.REPORT_URL || 'http://localhost:4006',
};

const ports = { gateway: Number(env.PORT || 3000) };
for (const [key, url] of Object.entries(urls)) ports[key] = Number(new URL(url).port);

module.exports = {
  DATABASE_URL: env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/canteen',
  JWT_SECRET: env.JWT_SECRET || 'change-me-dev-secret',
  SERVICE_KEY: env.SERVICE_KEY || 'change-me-internal-key',
  UNCLAIMED_AFTER_MINUTES: Number(env.UNCLAIMED_AFTER_MINUTES || 2),
  STRIKE_LIMIT: Number(env.STRIKE_LIMIT || 3),
  BLOCK_DAYS: Number(env.BLOCK_DAYS || 7),
  TIMEZONE: 'Asia/Manila',
  urls,
  ports,
};
