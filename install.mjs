import { cpSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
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
    if (lstatSync(target, { throwIfNoEntry: false })) {
      console.warn('Skipped existing path:', target);
      continue;
    }
    const staging = mkdtempSync(join(root, '.install-'));
    try {
      const copy = join(staging, name);
      cpSync(new URL('./skills/' + name + '/', import.meta.url), copy, { recursive: true });
      for (const file of ['SKILL.md', 'scripts/run.mjs', 'scripts/bridge.mjs',
                          ...(['claude', 'qwen'].includes(name) ? ['scripts/messages.mjs'] : [])]) {
        if (!statSync(join(copy, file)).isFile()) throw new Error('Invalid skill file: ' + file);
      }
      renameSync(copy, target);
      console.log('Installed:', target);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
}
