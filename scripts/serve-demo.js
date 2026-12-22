// Serve the built demo and open the default browser.
import { spawn, spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { createServer } from 'node:net';

const HOST = '127.0.0.1';
const START_TIMEOUT_MS = 5000;
const RETRY_MS = 100;

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, HOST, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function findPython() {
  for (const candidate of ['python3', 'python']) {
    const result = spawnSync(candidate, ['--version'], { stdio: 'ignore' });
    if (result.status === 0) {
      return candidate;
    }
  }
  throw new Error('Python 3 is required to serve the demo.');
}

function checkUrl(url) {
  return new Promise(resolve => {
    const req = request(url, response => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    req.once('error', () => resolve(false));
    req.end();
  });
}

async function waitForServer(url) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await checkUrl(url)) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, RETRY_MS));
  }
  throw new Error(`The demo server did not answer at ${url}.`);
}

function openBrowser(url) {
  if (process.env.DEMO_NO_OPEN === '1') {
    return;
  }

  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];

  const opener = spawn(command, args, { stdio: 'ignore', detached: true });
  opener.once('error', () => console.error(`Open ${url} in a browser.`));
  opener.unref();
}

async function serve() {
  const port =
    Number.parseInt(process.env.DEMO_PORT ?? '', 10) || (await findFreePort());
  const url = `http://${HOST}:${port}/`;
  const server = spawn(
    findPython(),
    ['-m', 'http.server', String(port), '--bind', HOST, '--directory', '_site'],
    { stdio: 'inherit' },
  );

  const exited = new Promise(resolve => {
    server.once('exit', (code, signal) => resolve({ code, signal }));
  });

  try {
    const result = await Promise.race([
      waitForServer(url).then(() => ({ ready: true })),
      exited.then(status => ({ ready: false, ...status })),
    ]);

    if (!result.ready) {
      throw new Error(
        `The demo server stopped with code ${result.code}. Is port ${port} free?`,
      );
    }
  } catch (error) {
    server.kill();
    throw error;
  }

  const color = process.stdout.isTTY ? '\u001b[1;36m' : '';
  const reset = process.stdout.isTTY ? '\u001b[0m' : '';
  console.log(`\nServing the demo at ${color}${url}${reset}\n`);
  openBrowser(url);

  const { code, signal } = await exited;
  process.exitCode = code ?? (signal ? 1 : 0);
}

serve().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
