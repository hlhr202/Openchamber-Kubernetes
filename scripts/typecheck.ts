import { spawn } from 'node:child_process';

for (const config of ['shared', 'service', 'panel', 'scripts']) {
  const status = await new Promise<number>((resolve, reject) => {
    const child = spawn('node_modules/.bin/tsc', ['--project', `tsconfig.${config}.json`, '--noEmit'], { stdio: 'inherit', shell: false });
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  });
  if (status !== 0) process.exit(status);
}
