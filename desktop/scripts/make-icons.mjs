// Génère build/icon.png (512 px) à partir du logo SVG, via le Chromium de Playwright.
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import path from 'node:path';

// Playwright est installé globalement dans l'environnement de build.
const globalRoot = execSync('npm root -g').toString().trim();
const { chromium } = createRequire(path.join(globalRoot, 'noop.js'))('playwright');
import { readFileSync } from 'node:fs';

const svg = readFileSync(new URL('../src/renderer/shared/raven.svg', import.meta.url), 'utf8');
const out = process.argv[2] ?? new URL('../build/icon.png', import.meta.url).pathname;
const size = Number(process.argv[3] ?? 512);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: size, height: size } });
await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
await page.screenshot({ path: out, omitBackground: true });
await browser.close();
console.log('icon ->', out);
