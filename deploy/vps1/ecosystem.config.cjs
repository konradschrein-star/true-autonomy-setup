const fs = require('node:fs');
const path = require('node:path');

function loadEnvFile(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
  }
  return vars;
}

const sharedEnv = loadEnvFile(path.resolve(__dirname, '../../.env'));

module.exports = {
  apps: [
    {
      name: 'true-autonomy-server',
      cwd: '/opt/true-autonomy/packages/server',
      script: 'pnpm',
      args: 'start',
      env: {
        ...sharedEnv,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: sharedEnv.PORT || '7940',
      },
      max_restarts: 10,
      restart_delay: 2000,
    },
    {
      name: 'true-autonomy-web',
      cwd: '/opt/true-autonomy/packages/web',
      script: 'pnpm',
      args: 'start',
      env: {
        ...sharedEnv,
        NODE_ENV: 'production',
        PORT: '7941',
      },
      max_restarts: 10,
      restart_delay: 2000,
    },
  ],
};
