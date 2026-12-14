// Copies the licenses of the repository into the package before it is packed: npm includes only
// files inside the package's directory, and the licenses live once, at the root.
import { copyFileSync } from 'node:fs';

for (const name of ['LICENSE-MIT', 'LICENSE-APACHE']) {
  copyFileSync(new URL(`../../${name}`, import.meta.url), new URL(`../${name}`, import.meta.url));
}
