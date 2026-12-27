// Standalone skill runtime. Edit the codex copy, then run node tools/sync.mjs.
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs, stripVTControlCharacters } from 'node:util';

const usage = 'node run.mjs [--cwd DIR] [--model NAME] [--write] [--jsonl] [--timeout SEC] [--heartbeat SEC] [-- TASK]';

function seconds(value, flag) {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || n < 0 || n > 2147483) {
    throw new Error('Invalid seconds for --' + flag);
  }
  return n * 1000;
}

function options() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      cwd: { type: 'string', default: '.' },
      model: { type: 'string' },
      write: { type: 'boolean' },
      jsonl: { type: 'boolean' },
      timeout: { type: 'string', default: '900' },
      heartbeat: { type: 'string', default: '15' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(usage + '\nOmit TASK to read stdin. Default: plan/read-only, timeout 900s, heartbeat 15s (0 disables).');
    return;
  }
  if (process.env.CLI_SKILLS_PARENT) throw new Error('Nested CLI delegation blocked.');
  const cwd = resolve(values.cwd);
  if (!statSync(cwd).isDirectory()) throw new Error('Not a directory: ' + cwd);
  if (values.model !== undefined && !/^[^-\s\0][^\s\0]*$/.test(values.model)) {
    throw new Error('Invalid model name');
  }
  const timeout = seconds(values.timeout, 'timeout');
  const heartbeat = seconds(values.heartbeat, 'heartbeat');
  return { ...values, cwd, timeout, heartbeat, positionals };
}

function diagnostic(value = '') {
  return stripVTControlCharacters(String(value)).replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 500);
}

export async function run(agent, adapter) {
  const started = performance.now();
  let opts;
  try {
    opts = options();
  } catch (err) {
    const end = process.argv.indexOf('--', 2);
    const flags = process.argv.slice(2, end < 0 ? undefined : end);
    const message = diagnostic(err.message);
    if (flags.includes('--jsonl')) {
      console.log(JSON.stringify({ agent, type: 'failed', elapsed_ms: 0, exit_code: 2, message }));
    } else {
      console.error('[' + agent + '] ' + message);
    }
    process.exitCode = 2;
    return;
  }
  if (!opts) return;
  let responding = false;
  let heartbeat;
  let terminal;
  let stderr = '';

  function emit(type, fields = {}) {
    const elapsed_ms = Math.round(performance.now() - started);
    if (opts.jsonl) {
      console.log(JSON.stringify({ agent, type, elapsed_ms, ...fields }));
    } else if (type !== 'delta') {
      const detail = type === 'starting'
        ? fields.mode + ' requestedModel=' + (fields.requestedModel ?? 'CLI Default')
        : fields.tool || fields.message || '';
      const prefix = '[' + agent + ' ' + (elapsed_ms / 1000).toFixed(1) + 's] ';
      console.error(prefix + type + (detail ? ' ' + diagnostic(detail) : ''));
      if (type === 'completed' && fields.text) {
        process.stdout.write(fields.text + (fields.text.endsWith('\n') ? '' : '\n'));
      }
    }
    if (opts.heartbeat && type !== 'delta' && fields.exit_code === undefined) {
      clearTimeout(heartbeat);
      heartbeat = setTimeout(() => emit('heartbeat'), opts.heartbeat);
    }
  }

  // Start the same wall-clock budget before waiting for the caller to close stdin.
  opts.prompt = opts.positionals.join(' ');
  let expired = false;
  if (!opts.positionals.length && !process.stdin.isTTY) {
    const timer = opts.timeout && setTimeout(() => {
      expired = true;
      process.stdin.destroy();
    }, opts.timeout);
    try {
      for await (const chunk of process.stdin.setEncoding('utf8')) opts.prompt += chunk;
    } catch (err) {
      if (!expired) {
        process.exitCode = 2;
        emit('failed', { exit_code: 2, message: diagnostic(err.message) });
        return;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  if (expired || (opts.timeout && performance.now() - started >= opts.timeout)) {
    process.exitCode = 124;
    emit('timeout', { exit_code: 124 });
    return;
  }
  if (!opts.prompt.trim()) {
    process.exitCode = 2;
    emit('failed', { exit_code: 2, message: 'Missing task. ' + usage });
    return;
  }

  let lastError;
  const stream = {
    rememberError(message) { lastError = diagnostic(message); },
    clearError() { lastError = undefined; },
    emit,
    delta(text) {
      if (typeof text !== 'string' || !text) return;
      if (!responding) emit('responding');
      responding = true;
      if (opts.jsonl) emit('delta', { text });
    },
    tool(type, name, id) {
      responding = false;
      emit(type, { tool: diagnostic(name || 'tool'), id });
    },
    finish(text) {
      terminal = typeof text === 'string' && text.trim()
        ? { text } : { error: 'Empty final response. Check tool results before retrying.' };
    },
    fail(reason, fallback = 'CLI reported failure') {
      terminal = { error: diagnostic(reason), fallback };
    },
  };
  const { args, input, onEvent, onTrailingEvent } = adapter(opts, stream);
  if (opts.model) args.push('--model', opts.model);
  emit('starting', { mode: opts.write ? 'write' : 'review', requestedModel: opts.model ?? null });

  // A separate process group lets cancellation reach the CLI's tools too.
  const group = process.platform !== 'win32';
  const child = spawn(agent, args, {
    cwd: opts.cwd, detached: group, shell: false,
    env: { ...process.env, CLI_SKILLS_PARENT: agent },
  });
  let stopped, killTimer, launchError;
  function kill(signal) {
    if (!child.pid) return;
    try {
      if (group) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch (err) {
      if (err.code !== 'ESRCH') throw err;
    }
  }
  function stop(type, exitCode) {
    if (stopped) return;
    stopped = { type, exitCode };
    clearTimeout(heartbeat);
    kill('SIGTERM');
    killTimer = setTimeout(() => {
      kill('SIGKILL');
      // Detached descendants may still hold inherited pipes after the CLI exits.
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }, 1500);
  }
  process.once('SIGINT', () => stop('cancelled', 130));
  process.once('SIGTERM', () => stop('cancelled', 143));
  // A host may close its output pipe before the CLI exits.
  for (const output of [process.stdout, process.stderr]) {
    output.on('error', err => {
      if (err.code === 'EPIPE') stop('cancelled', 141);
      else throw err;
    });
  }
  const remaining = opts.timeout - (performance.now() - started);
  const timeout = opts.timeout && setTimeout(() => stop('timeout', 124), Math.max(1, remaining));
  child.once('error', err => {
    launchError = err.code === 'ENOENT' ? agent + ' not found on PATH' : err.message;
  });
  child.stdin.on('error', err => {
    if (err.code !== 'EPIPE') launchError = err.message;
  });
  let modeWarning = false;
  child.stderr.setEncoding('utf8').on('data', chunk => {
    stderr = (stderr + chunk).slice(-4096);
    if (!modeWarning && !stopped && /--mode [\w-]+ has no effect/i.test(stderr)) {
      modeWarning = true;
      emit('warning', { message: 'CLI reported that the requested execution mode has no effect.' });
    }
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', line => {
    if (stopped || !line.trim() || (terminal && !onTrailingEvent)) return;
    let event;
    try { event = JSON.parse(line); } catch { return; } // Ignore non-protocol banners.
    if (!event || typeof event !== 'object') return;
    // Once a result is sealed, only collect diagnostics for a possible exit failure.
    if (terminal) onTrailingEvent(event);
    else onEvent(event);
  });
  child.once('close', (code, signal) => {
    clearTimeout(heartbeat);
    clearTimeout(timeout);
    clearTimeout(killTimer);
    if (stopped) {
      if (group) kill('SIGKILL');
      process.exitCode = stopped.exitCode;
      emit(stopped.type, { exit_code: stopped.exitCode });
    } else if (launchError || code !== 0 || !terminal || 'error' in terminal) {
      process.exitCode = launchError ? 127 : code || 1;
      const lines = stderr.trim().split('\n').filter(line => !/^\s+at /.test(line));
      const reason = launchError || terminal?.error || lines.at(-1) || lastError || terminal?.fallback
        || (signal ? 'CLI stopped by ' + signal : code ? 'CLI exited ' + code : 'Missing final event');
      emit('failed', { exit_code: process.exitCode, message: diagnostic(reason) });
    } else {
      emit('completed', { text: terminal.text, exit_code: 0 });
    }
  });
  child.stdin.end(input);
}
