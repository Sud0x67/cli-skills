import { run } from './bridge.mjs';
import { messages } from './messages.mjs';

await run('qwen', ({ prompt, write }, stream) => ({
  args: ['--input-format', 'text', '--output-format', 'stream-json', '--include-partial-messages',
         '--approval-mode', write ? 'auto-edit' : 'plan'],
  input: prompt,
  onEvent: messages(stream),
}));
