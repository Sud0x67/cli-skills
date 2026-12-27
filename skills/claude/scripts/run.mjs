import { run } from './bridge.mjs';
import { messages } from './messages.mjs';

await run('claude', ({ prompt, write }, stream) => ({
  args: ['-p', '--verbose', '--output-format', 'stream-json', '--include-partial-messages',
         '--permission-mode', write ? 'acceptEdits' : 'plan'],
  input: prompt,
  onEvent: messages(stream),
}));
