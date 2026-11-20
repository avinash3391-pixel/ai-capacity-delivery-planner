import { build } from 'esbuild';
import { readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const appDirectory = process.cwd();
const manifest = JSON.parse(readFileSync(join(appDirectory, 'package.json'), 'utf8'));
const entries = manifest.buildEntries ?? ['src/index.ts'];

const bundleWorkspaceSources = {
  name: 'bundle-workspace-sources',
  setup(builder) {
    builder.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.kind === 'entry-point' || isAbsolute(args.path)) return undefined;
      if (args.path.startsWith('@planner/') || args.path.startsWith('node:')) return undefined;
      return { path: args.path, external: true };
    });
  }
};

rmSync(join(appDirectory, 'dist'), { recursive: true, force: true });

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: true,
  logLevel: 'info',
  plugins: [bundleWorkspaceSources],
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"
  }
};

await build({
  ...common,
  entryPoints: entries.map((entry) => join(appDirectory, entry)),
  outdir: join(appDirectory, 'dist')
});

// Telemetry preload (`node --import ./dist/instrumentation.js dist/index.js`); a no-op without Application Insights.
await build({
  ...common,
  entryPoints: [join(appDirectory, '../../packages/platform/src/instrumentation.ts')],
  outfile: join(appDirectory, 'dist', 'instrumentation.js')
});
