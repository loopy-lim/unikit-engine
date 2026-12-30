import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export function buildInstaller(args) {
  const usage = 'Usage: unikit installer PACKAGE_DIR --output FILE.run';
  if (args.length === 1 && args[0] === '--help') return console.log(usage);
  if (args.length !== 3 || args[1] !== '--output') {
    console.error(usage);
    process.exitCode = 2;
    return;
  }
  const builder = fileURLToPath(new URL('./linux-installer/build.py', import.meta.url));
  const result = spawnSync('/usr/bin/python3', ['-IS', builder, args[0], args[2]], {stdio: 'inherit'});
  if (result.error) console.error(result.error.message);
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) buildInstaller(process.argv.slice(2));
