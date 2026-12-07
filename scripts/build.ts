import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseManifestJson } from '@openchamber/sdk/schemas';
import { build } from 'rolldown';
import { parseAst } from 'rolldown/parseAst';
import { z } from 'zod';

const BUNDLED_DEPS = ['@openchamber/sdk', 'zod', 'yaml', '@xterm/xterm', '@xterm/addon-serialize'] as const;
const PANEL_ASSETS = ['index.html', 'icon.svg'] as const;
const dev = process.argv.includes('--dev');

const manifestText = await readFile('package.json', 'utf8');
const parsedManifest = parseManifestJson(manifestText);
if (!parsedManifest.ok) throw new Error(`Invalid OpenChamber manifest: ${parsedManifest.code}`);
const { version } = z.object({ version: z.string() }).parse(JSON.parse(manifestText) as unknown);

await mkdir('panel', { recursive: true });
await mkdir('service', { recursive: true });

await Promise.all([
  build({
    input: 'src/panel/entry.ts',
    platform: 'browser',
    transform: { target: 'es2022' },
    output: { file: resolve('panel/main.js'), format: 'iife', codeSplitting: false, minify: !dev, sourcemap: dev },
  }),
  build({
    input: 'src/service/runtime/main.ts',
    platform: 'node',
    external: id => id.startsWith('node:'),
    transform: { target: 'node24', define: { __K8S_EXTENSION_VERSION__: JSON.stringify(version) } },
    output: { file: resolve('service/main.js'), format: 'esm', minify: !dev, sourcemap: dev },
  }),
]);

for (const asset of PANEL_ASSETS) await copyFile(`assets/panel/${asset}`, resolve('panel', asset));
const xtermCss = resolve(dirname(fileURLToPath(import.meta.resolve('@xterm/xterm'))), '../css/xterm.css');
await writeFile('panel/main.css', `${await readFile('assets/panel/main.css', 'utf8')}\n${await readFile(xtermCss, 'utf8')}`);

let notices = 'Bundled runtime dependencies; toolchain dependencies are not distributed.\n\n';
for (const name of BUNDLED_DEPS) {
  if (name === '@xterm/addon-serialize') {
    notices += `${name}\n${await readFile('assets/third-party/xterm-addon-serialize-LICENSE.txt', 'utf8')}\n\n`;
    continue;
  }
  let dir = dirname(fileURLToPath(import.meta.resolve(name)));
  let found = false;
  for (let depth = 0; depth < 6 && dir.includes('/node_modules/'); depth++, dir = dirname(dir)) {
    try {
      const pkg = JSON.parse(await readFile(resolve(dir, 'package.json'), 'utf8')) as { name?: string };
      if (pkg.name !== name) continue;
      notices += `${name}\n${await readFile(resolve(dir, 'LICENSE'), 'utf8')}\n\n`;
      found = true;
      break;
    } catch { /* climb */ }
  }
  if (!found) throw new Error(`Missing license for bundled dependency: ${name}`);
}
await writeFile('THIRD_PARTY_NOTICES.txt', notices);

// Lightweight bundle boundary checks
function visit(value: unknown, fn: (node: Record<string, unknown>) => void): void {
  if (Array.isArray(value)) { for (const item of value) visit(item, fn); return; }
  if (!value || typeof value !== 'object') return;
  const node = value as Record<string, unknown>;
  if (typeof node.type === 'string') fn(node);
  for (const [k, v] of Object.entries(node)) if (!['loc', 'range', 'start', 'end'].includes(k)) visit(v, fn);
}

for (const [file, isPanel] of [['panel/main.js', true], ['service/main.js', false]] as const) {
  const code = await readFile(file, 'utf8');
  assert.ok(code.length > 0, `Empty bundle: ${file}`);
  if (!dev) assert.ok(!code.includes('/Users/') && !code.includes('/workspace/'), `Absolute path leaked in ${file}`);
  visit(parseAst(code, null, file), node => {
    if (!isPanel && node.type === 'Identifier' && node.name === '__K8S_EXTENSION_VERSION__') throw new Error('Unreplaced version constant');
    if (node.type === 'ImportDeclaration') {
      const source = (node.source as { value?: unknown } | undefined)?.value;
      if (isPanel || typeof source !== 'string' || !isBuiltin(source)) throw new Error(`Unexpected external import in ${file}: ${String(source)}`);
    }
    if (isPanel && ['ExportNamedDeclaration', 'ExportDefaultDeclaration', 'ExportAllDeclaration'].includes(String(node.type))) {
      throw new Error('Panel bundle must be a classic IIFE');
    }
    if (isPanel && node.type === 'Literal' && typeof node.value === 'string' && node.value.startsWith('node:') && isBuiltin(node.value)) {
      throw new Error(`Node builtin in panel bundle: ${node.value}`);
    }
  });
}

console.log(`Built OpenChamber Kubernetes v${version} (${dev ? 'dev' : 'release'})`);
