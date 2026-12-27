import { run } from './bridge.mjs';

await run('codex', ({ write, prompt }, stream) => {
  let answer = '';
  const args = ['exec', '--json', '--skip-git-repo-check', '--sandbox', write ? 'workspace-write' : 'read-only'];
  return {
    args, input: prompt,
    onTrailingEvent({ type, message, error }) {
      if (type === 'error') stream.rememberError(message || error?.message);
    },
    onEvent({ type, item, error, message }) {
      switch (type) {
        case 'turn.started':
          answer = '';
          stream.clearError();
          stream.emit('running');
          break;
        case 'item.started':
        case 'item.completed': {
          if (!item) break;
          stream.clearError();
          if (item.type === 'agent_message' && type === 'item.completed') {
            stream.delta(item.text);
            answer = item.phase === 'commentary' ? '' : item.text;
          } else if (['command_execution', 'file_change', 'mcp_tool_call', 'web_search',
                      'collab_tool_call', 'dynamic_tool_call'].includes(item.type)) {
            // Older CLIs omit phase. A subsequent tool makes the prior text progress.
            answer = '';
            const failed = item.status === 'failed' || !!item.exit_code;
            const state = type === 'item.started' ? 'tool_start' : failed ? 'tool_error' : 'tool_end';
            stream.tool(state, item.tool || item.type, item.id, item);
          }
          break;
        }
        case 'turn.failed':
          stream.fail(error?.message || message, 'Codex turn failed');
          break;
        case 'turn.completed':
          stream.clearError();
          stream.finish(answer);
          break;
        // Codex also emits recoverable connection errors before retrying.
        case 'error':
          stream.rememberError(message || error?.message);
          stream.emit('warning', { message: 'Codex stream error, waiting for turn status' });
      }
    },
  };
});
