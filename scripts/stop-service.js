// Stops one running service by killing whatever listens on its port (Windows and Linux/macOS).
// Usage: npm run stop-service -- notify
const { execSync } = require('child_process');
const config = require('../shared/config');

const ALIASES = { notification: 'notify', reporting: 'report', orders: 'order' };

function pidsOnPort(port) {
  if (process.platform === 'win32') {
    const out = execSync('netstat -ano -p tcp', { encoding: 'utf8' });
    const pids = new Set();
    for (const line of out.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length >= 5 && /LISTENING/i.test(cols[3]) && cols[1].endsWith(`:${port}`)) pids.add(cols[4]);
    }
    return [...pids];
  }
  try {
    return execSync(`lsof -ti tcp:${port} -sTCP:LISTEN`, { encoding: 'utf8' }).split(/\s+/).filter(Boolean);
  } catch {
    return [];
  }
}

function stop(name) {
  const key = ALIASES[name] || name;
  const port = config.ports[key];
  if (!port) throw new Error(`Unknown service "${name}". Use one of: ${Object.keys(config.ports).join(', ')}`);
  const pids = pidsOnPort(port);
  if (!pids.length) {
    console.log(`${key}: nothing is listening on port ${port}`);
    return [];
  }
  for (const pid of pids) {
    if (process.platform === 'win32') execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore' });
    else process.kill(Number(pid), 'SIGTERM');
  }
  console.log(`${key}: stopped process ${pids.join(', ')} on port ${port}`);
  return pids;
}

if (require.main === module) {
  const name = (process.argv[2] || '').toLowerCase();
  if (!name) {
    console.error('Usage: npm run stop-service -- <auth|menu|order|queue|notify|report>');
    process.exit(1);
  }
  try {
    stop(name);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = { stop, pidsOnPort };
