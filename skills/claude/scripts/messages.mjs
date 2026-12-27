// Claude Code and Qwen Code emit both partial events and complete messages.
export function messages(stream) {
  const tools = new Map();
  let partial = false;
  let answer = '';

  function startTool(block) {
    answer = '';
    const previous = tools.get(block.id);
    tools.set(block.id, block.name);
    stream.tool(previous ? 'tool_update' : 'tool_start', block.name, block.id, block.input);
  }

  return msg => {
    if (msg.parent_tool_use_id) return;
    const { type, event, message } = msg;
    if (type === 'system' && msg.subtype === 'init') stream.emit('running');
    if (type === 'stream_event') {
      if (event?.type === 'message_start') {
        partial = false;
        answer = '';
      }
      if (event?.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
        startTool(event.content_block);
      }
      if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
        partial = true;
        stream.delta(event.delta.text);
      }
    }
    if ((type === 'assistant' || type === 'user') && Array.isArray(message?.content)) {
      answer = '';
      const parts = [];
      for (const block of message.content) {
        if (block?.type === 'tool_use') startTool(block);
        if (block?.type === 'tool_result') {
          const id = block.tool_use_id;
          stream.tool(block.is_error ? 'tool_error' : 'tool_end', tools.get(id), id);
          tools.delete(id);
        }
        if (type === 'assistant' && block?.type === 'text') parts.push(block.text);
      }
      if (parts.length) {
        const text = parts.join('');
        if (!tools.size) answer = text;
        if (!partial) stream.delta(text);
      }
      if (type === 'assistant') partial = false;
    }
    if (type === 'result') {
      const reason = msg.terminal_reason || msg.stop_reason;
      const incomplete = ['max_tokens', 'model_refusal', 'refusal', 'max_turns'].includes(reason);
      if (msg.is_error || msg.subtype !== 'success' || incomplete) {
        stream.fail(incomplete ? reason : msg.error?.message || msg.errors?.[0] || msg.result || msg.subtype);
      } else {
        if (msg.permission_denials?.length) {
          stream.emit('warning', { message: 'Some tool permissions were denied. Verify the work.' });
        }
        stream.finish(Object.hasOwn(msg, 'result') ? msg.result : answer);
      }
    }
  };
}
