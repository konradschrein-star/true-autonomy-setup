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

const repoRoot = path.resolve(__dirname, '../..');
const sharedEnv = loadEnvFile(path.join(repoRoot, '.env'));

module.exports = {
  apps: [
    {
      name: 'true-autonomy-server',
      cwd: path.join(repoRoot, 'packages/server'),
      script: path.join(repoRoot, 'packages/server/node_modules/.bin/tsx'),
      args: 'src/index.ts',
      interpreter: 'none',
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
      cwd: path.join(repoRoot, 'packages/web'),
      script: path.join(repoRoot, 'packages/web/node_modules/.bin/next'),
      args: 'start -H 127.0.0.1 -p 7941',
      interpreter: 'none',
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
