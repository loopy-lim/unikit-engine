import {engines} from '../package.json' with {type: 'json'};

if (!Bun.semver.satisfies(process.argv[2], engines.node)) {
  throw new Error(`Expected Node.js ${engines.node}, got ${process.argv[2]}`);
}
