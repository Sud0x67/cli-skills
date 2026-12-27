// Keep each skill independently installable, even when only one folder is copied.
import { copyFileSync } from 'node:fs';

function sync(file, source, ...targets) {
  const path = name => new URL('../skills/' + name + '/scripts/' + file, import.meta.url);
  for (const target of targets) copyFileSync(path(source), path(target));
}

sync('bridge.mjs', 'codex', 'claude', 'qwen', 'agy');
sync('messages.mjs', 'claude', 'qwen');
