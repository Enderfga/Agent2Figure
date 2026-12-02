import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STALE_LOCK_MS, acquireDirLock, lockIsStale, tmpDir } from './cli-helpers.js';

/** The build lock the CLI tests share: a crashed run must not leave every later run waiting. */

function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf-8' });
  return Number(r.stdout);
}

describe('test build lock', () => {
  it('breaks a lock whose holder died, and records its own pid', () => {
    const lock = path.join(tmpDir('lock'), 'build.lock');
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), String(deadPid()));
    expect(lockIsStale(lock)).toBe(true);
    const t0 = Date.now();
    expect(acquireDirLock(lock, { timeoutMs: 5_000 })).toBe(true);
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(fs.readFileSync(path.join(lock, 'pid'), 'utf-8')).toBe(String(process.pid));
  });

  it('waits for a live holder, and breaks a lock older than the stale limit', () => {
    const lock = path.join(tmpDir('lock'), 'build.lock');
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    expect(lockIsStale(lock)).toBe(false);
    expect(() => acquireDirLock(lock, { timeoutMs: 300 })).toThrow(/timed out waiting for the lock/);
    expect(acquireDirLock(lock, { timeoutMs: 5_000, done: () => true })).toBe(false);
    const old = (Date.now() - STALE_LOCK_MS - 60_000) / 1000;
    fs.utimesSync(lock, old, old);
    expect(lockIsStale(lock)).toBe(true);
    expect(acquireDirLock(lock, { timeoutMs: 300 })).toBe(true);
  });

  it('treats a lock without a pid file as held until it is old', () => {
    const lock = path.join(tmpDir('lock'), 'build.lock');
    fs.mkdirSync(lock);
    expect(lockIsStale(lock)).toBe(false);
    expect(lockIsStale(lock, Date.now() + STALE_LOCK_MS + 1_000)).toBe(true);
  });
});
