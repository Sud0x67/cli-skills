import { cpSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const all = ['codex', 'agy', 'qwen', 'claude'];
const [dir, ...selected] = process.argv.slice(2);
if (!dir || selected.some(name => !all.includes(name)) || dir.startsWith('-')) {
  console.error('Usage: node install.mjs PROJECT_DIR [codex agy qwen claude]');
  process.exit(dir === '--help' ? 0 : 2);
}
const project = resolve(dir);
if (!statSync(project, { throwIfNoEntry: false })?.isDirectory()) {
  console.error('Project directory does not exist:', project);
  process.exit(2);
}

for (const folder of ['.agents', '.claude']) {
  const root = join(project, folder, 'skills');
  mkdirSync(root, { recursive: true });
  for (const name of new Set(selected.length ? selected : all)) {
    const target = join(root, name);
    try {
      mkdirSync(target);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      console.warn('Skipped existing path:', target);
      continue;
    }
    cpSync(new URL('./skills/' + name + '/', import.meta.url), target, {
      recursive: true, force: false, errorOnExist: true,
    });
    console.log('Installed:', target);
  }
}
