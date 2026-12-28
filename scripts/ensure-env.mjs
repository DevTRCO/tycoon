// Creates local env files from their examples on first run, so `npm run dev` works out of the box.
import { copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = [
  ['apps/table-server/.dev.vars.example', 'apps/table-server/.dev.vars'],
  ['apps/web/.env.example', 'apps/web/.env.local'],
];
for (const [example, target] of files) {
  if (!existsSync(join(root, target))) {
    copyFileSync(join(root, example), join(root, target));
    console.log(`Created ${target} from ${example}`);
  }
}
