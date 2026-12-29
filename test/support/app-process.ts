import { execFile, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { GAME_NAMESPACE } from '../../src/game/game.constants.js';
import { sleep } from './game-socket.js';

const ROOT = join(import.meta.dirname, '..', '..');
/** Inside the repository, so the build resolves its packages from node_modules. */
const BUILDS_DIR = join(ROOT, 'node_modules', '.cache', 'alias-e2e');
const READY_TIMEOUT_MS = 30_000;

/** How startAppProcess waits for the instance. */
export interface StartOptions {
  /** Resolve once the process is spawned, without waiting for GET /ready. */
  ready?: boolean;
  /** How long to wait for GET /ready; READY_TIMEOUT_MS by default. */
  readyTimeoutMs?: number;
}
/** The end of a process's output kept for the report of a failed start. */
const OUTPUT_KEPT = 8_000;

/** The app compiled from the current sources, into a folder of its own. */
export interface AppBuild {
  dir: string;
  remove(): void;
}

/**
 * Compiles src/ as `nest build` does (without the Swagger plugin, which only
 * adds API metadata), so a test runs the code under test, not a stale dist/.
 */
export async function buildApp(): Promise<AppBuild> {
  mkdirSync(BUILDS_DIR, { recursive: true });
  const dir = mkdtempSync(join(BUILDS_DIR, 'build-'));
  await promisify(execFile)(
    process.execPath,
    [
      join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
      '-p',
      join(ROOT, 'tsconfig.build.json'),
      '--outDir',
      dir,
      // tsconfig.json builds incrementally: without its own build info, tsc
      // could take a new folder for up to date and write nothing to it.
      '--tsBuildInfoFile',
      join(dir, 'tsconfig.tsbuildinfo'),
    ],
    { cwd: ROOT },
  );
  cpSync(join(ROOT, 'src', 'email', 'templates'), join(dir, 'email', 'templates'), {
    recursive: true,
  });
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** An app instance in a process of its own, as in production: it can be killed. */
export interface AppProcess {
  /** The URL of its game namespace. */
  url: string;
  /** Resolves when it answers GET /ready. */
  ready(timeoutMs?: number): Promise<void>;
  /** SIGKILL: no shutdown hook runs, its sockets and connections just drop. */
  kill(): Promise<void>;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

/**
 * Starts the built app (main.js) with this test run's environment, which
 * points it at the test containers, and waits until it answers GET /ready:
 * by then its start-up, the downtime check included, is done. With
 * `ready: false` it returns at once, for a process killed during its start.
 */
export async function startAppProcess(
  build: AppBuild,
  { ready = true, readyTimeoutMs = READY_TIMEOUT_MS }: StartOptions = {},
): Promise<AppProcess> {
  const port = await freePort();
  const child = spawn(process.execPath, [join(build.dir, 'main.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const keep = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-OUTPUT_KEPT);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const running = () => child.exitCode === null && child.signalCode === null;
  const kill = async () => {
    if (running()) child.kill('SIGKILL');
    await exited;
  };

  const base = `http://127.0.0.1:${port}`;
  const waitReady = async (timeoutMs = READY_TIMEOUT_MS) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (!running()) throw new Error(`The app process exited on start:\n${output}`);
      try {
        if ((await fetch(`${base}/ready`)).ok) return;
      } catch {
        // Not listening yet.
      }
      if (Date.now() > deadline) {
        await kill();
        throw new Error(`The app process was not ready in ${timeoutMs} ms:\n${output}`);
      }
      await sleep(100);
    }
  };
  if (ready) await waitReady(readyTimeoutMs);
  return { url: `${base}${GAME_NAMESPACE}`, ready: waitReady, kill };
}
