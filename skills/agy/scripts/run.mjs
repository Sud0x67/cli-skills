import { run } from './bridge.mjs';

await run('agy', ({ prompt, write }, stream) => {
  const active = new Set();
  // --disable-slash-commands also disables plan mode in agy 1.6.4.
  const content = /^\s*\//.test(prompt) ? 'Task:\n' + prompt : prompt;
  return {
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json',
           '--mode', write ? 'accept-edits' : 'plan'],
    input: JSON.stringify({ event: 'user', message: { content } }) + '\n',
    onEvent({ event, step_update: step, result }) {
      if (event === 'init') stream.emit('running');
      if (event === 'step_update' && step?.step_type === 'agent_response') {
        stream.delta(step.text_delta);
      }
      if (event === 'step_update' && step?.step_type === 'tool') {
        const id = step.step_index;
        const name = step.tool_name || step.tool_info?.name;
        if (!active.has(id)) stream.tool('tool_start', name, id, step.tool_info?.input ?? step.tool_info?.arguments);
        active.add(id);
        if (step.state === 'DONE' || step.state === 'ERROR') {
          const failed = step.state === 'ERROR' || step.tool_info?.error;
          stream.tool(failed ? 'tool_error' : 'tool_end', name, id, step.tool_info?.input ?? step.tool_info?.arguments);
          active.delete(id);
        }
      }
      if (event === 'result') {
        if (result?.status === 'SUCCESS') stream.finish(result.response);
        else stream.fail(result?.error || result?.status);
      }
    },
  };
});
