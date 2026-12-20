import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const external = ['electron', ...Object.keys(pkg.dependencies ?? {})];
const common = { bundle: true, platform: 'node', target: 'node22', format: 'cjs', sourcemap: true, external, logLevel: 'warning' };

await Promise.all([
  build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main/main.js' }),
  build({ ...common, entryPoints: ['src/preload/chrome.ts'], outfile: 'dist/preload/chrome.js', sourcemap: false }),
  build({ ...common, entryPoints: ['src/preload/tab.ts'], outfile: 'dist/preload/tab.js', sourcemap: false }),
]);
console.log('main + preload OK');
