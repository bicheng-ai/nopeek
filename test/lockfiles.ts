// A changed lock file could fetch a package from somewhere else, and every other test would still pass.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';

const folderOf = (path: string) => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);

for (const path of ['../package-lock.json', '../web/package-lock.json'])
  void it(`${path.slice(3)}: every package comes from the npm registry, with a checksum`, function () {
    const lock = JSON.parse(readFileSync(join(import.meta.dirname, path), 'utf8')) as {
      packages: Record<string, { name?: string; resolved?: string; integrity?: string }>;
    };
    const packages = Object.entries(lock.packages).filter(([path]) => path !== '');
    assert.ok(packages.length > 50);
    for (const [path, { name = folderOf(path), resolved, integrity }] of packages) {
      // npm installs what "name" says, whatever the folder is called; only these two have a reason to differ
      const alias = /^node_modules\/@jest\/react-is-1[89]$/.test(path);
      assert.equal(name, alias ? 'react-is' : folderOf(path), path);
      const from = `https://registry.npmjs.org/${name}/-/`;
      assert.ok(resolved?.startsWith(from), `${path}: ${String(resolved)}`); // another package can be on the registry too
      assert.match(integrity ?? '', /^sha512-/, path);
    }
  });
