import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

export interface EnvironmentLoadResult {
  path?: string;
  loadedKeys: string[];
}

export function findEnvironmentFile(startDirectory = process.cwd(), fileName = '.env'): string | undefined {
  let directory = resolve(startDirectory);
  for (;;) {
    const candidate = join(directory, fileName);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

/** Existing process variables win, so deployment settings are never overridden by a local file. */
export function loadEnvironment(options: { path?: string; startDirectory?: string } = {}): EnvironmentLoadResult {
  const path = options.path ?? process.env.ENV_FILE ?? findEnvironmentFile(options.startDirectory);
  if (!path || !existsSync(path)) return { loadedKeys: [] };

  const parsed = parseEnv(readFileSync(path, 'utf8'));
  const loadedKeys: string[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] !== undefined || value === undefined) continue;
    process.env[key] = value;
    loadedKeys.push(key);
  }
  return { path, loadedKeys };
}
