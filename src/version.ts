import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_NAME = '@enderfga/agent2figure';

let cached: string | undefined;

/**
 * The version in this package's own package.json, found by walking up from this module (the same
 * code runs from src/ under tsx and from dist/src/ after a build).
 */
export function packageVersion(): string {
  if (cached) return cached;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, 'package.json');
    if (fs.existsSync(candidate)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(candidate, 'utf-8')) as { name?: string; version?: string };
        if (pkg.name === PACKAGE_NAME && pkg.version) {
          cached = pkg.version;
          return cached;
        }
      } catch {
        // keep walking: an unreadable package.json is not ours
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  cached = '0.0.0';
  return cached;
}
