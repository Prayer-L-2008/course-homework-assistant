import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import electronPath from 'electron';

const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

function runBuildMain() {
  return new Promise((resolve, reject) => {
    const child = spawn(npmCmd, ['run', 'build:main'], { stdio: 'inherit', shell: isWin });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`build:main exited with ${code}`))));
  });
}

const server = await createServer({ server: { host: '127.0.0.1', port: 5173, strictPort: true } });
await server.listen();
const address = server.httpServer?.address();
const port = typeof address === 'object' && address ? address.port : 5173;
const url = `http://127.0.0.1:${port}`;
await runBuildMain();

const env = { ...process.env, VITE_DEV_SERVER_URL: url };
if (!env.CG_APP_USER_DATA) {
  env.CG_APP_USER_DATA = new URL('../.dev-data', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
}
const child = spawn(electronPath, ['.'], { stdio: 'inherit', env, shell: false });

const shutdown = async () => {
  try { child.kill(); } catch {}
  try { await server.close(); } catch {}
  process.exit(0);
};
child.on('exit', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
