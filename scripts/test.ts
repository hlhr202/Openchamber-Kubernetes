import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { globSync } from 'node:fs';

if (process.env.OPENCHAMBER_K8S_TEST_CONTAINER !== '1' || process.platform !== 'linux' || !existsSync('/.dockerenv')) {
  console.error('Refused: tests cannot run on the host. Use "pnpm test" to run inside the network-isolated Docker container.');
  process.exit(1);
}

const files = globSync('tests/readonly/*.test.ts').sort();
const status = await new Promise<number>((resolve, reject) => {
  const child = spawn(process.execPath, ['--test', ...files], { stdio: 'inherit', shell: false });
  child.once('error', reject);
  child.once('exit', code => resolve(code ?? 1));
});
process.exit(status);
