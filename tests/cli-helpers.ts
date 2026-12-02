/**
 * Helpers for the tests that run the built CLI and MCP server (dist/bin/*.js). The build is
 * refreshed when any source file is newer than dist, under a directory lock so test files running
 * in parallel do not build at the same time.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const CLI = path.join(ROOT, 'dist/bin/cli.js');
export const MCP = path.join(ROOT, 'dist/bin/mcp-server.js');

function newestMtime(dir: string): number {
  let newest = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestMtime(p));
    else if (entry.name.endsWith('.ts')) newest = Math.max(newest, fs.statSync(p).mtimeMs);
  }
  return newest;
}

function distIsFresh(): boolean {
  if (!fs.existsSync(CLI) || !fs.existsSync(MCP)) return false;
  const built = Math.min(fs.statSync(CLI).mtimeMs, fs.statSync(MCP).mtimeMs);
  return built >= Math.max(newestMtime(path.join(ROOT, 'src')), newestMtime(path.join(ROOT, 'bin')));
}

/** A lock older than this is left over from a crashed run, whatever its owner file says. */
export const STALE_LOCK_MS = 5 * 60_000;

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** True when a lock directory's holder is gone (its pid no longer runs) or the lock is too old. */
export function lockIsStale(lock: string, now = Date.now()): boolean {
  let age: number;
  try {
    age = now - fs.statSync(lock).mtimeMs;
  } catch {
    return false; // released meanwhile
  }
  if (age > STALE_LOCK_MS) return true;
  try {
    const pid = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf-8').trim());
    return Number.isInteger(pid) && pid > 0 && !processIsAlive(pid);
  } catch {
    return false; // the holder has not written its pid yet
  }
}

/**
 * Takes a directory lock, writing this process's pid into it; waits while another live process
 * holds it, and breaks a lock whose holder died (a crashed test run) or that is older than
 * STALE_LOCK_MS. Returns false when `done()` became true while waiting (nothing left to do).
 */
export function acquireDirLock(lock: string, opts: { timeoutMs: number; done?: () => boolean }): boolean {
  const deadline = Date.now() + opts.timeoutMs;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (lockIsStale(lock)) {
        fs.rmSync(lock, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for the lock ${lock}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
      if (opts.done?.()) return false;
    }
  }
}

export function ensureBuilt(): void {
  if (distIsFresh()) return;
  const lock = path.join(os.tmpdir(), `a2f-test-build-${Buffer.from(ROOT).toString('hex').slice(-24)}`);
  if (!acquireDirLock(lock, { timeoutMs: 180_000, done: distIsFresh })) return;
  try {
    if (distIsFresh()) return;
    const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { cwd: ROOT, encoding: 'utf-8' });
    if (res.status !== 0) throw new Error(`build failed:\n${res.stdout}\n${res.stderr}`);
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

export interface CliRun {
  status: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

/** Runs the built CLI with the given arguments; env entries set to undefined are removed. */
export function runCli(args: string[], opts?: { cwd?: string; env?: Record<string, string | undefined>; timeoutMs?: number }): CliRun {
  const env: NodeJS.ProcessEnv = { ...process.env, CLAWO_API_URL: 'http://127.0.0.1:1' };
  for (const [k, v] of Object.entries(opts?.env ?? {})) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const t0 = Date.now();
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd: opts?.cwd ?? ROOT,
    env,
    encoding: 'utf-8',
    timeout: opts?.timeoutMs ?? 90_000,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '', ms: Date.now() - t0 };
}

export function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `a2f-${prefix}-`));
}

export function hasCommand(bin: string, args: string[]): boolean {
  const res = spawnSync(bin, args, { encoding: 'utf-8', timeout: 30_000 });
  return !res.error && res.status === 0;
}
