import { spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { errorMessage } from '../turn-run-process.ts';
import type { TurnProcess } from '../turn-run-types.ts';
import { parseAgyStreamJson, type AgyStreamSummary } from './stream.ts';

export interface AgyTurnExecution {
  readonly process: TurnProcess;
  readonly stream: AgyStreamSummary;
}

function terminateDescendants(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error: unknown) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
  }
}

export function runAgyTurnProcess(
  executable: string,
  cwd: string,
  scratchDir: string,
  turn: number,
  sessionId: string | null,
  agyModel: string,
  prompt: string,
  timeoutSec: number,
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
): AgyTurnExecution {
  if (process.getuid?.() === 0 || process.geteuid?.() === 0) {
    throw new Error('Refusing to start agy as root');
  }
  const startedAt = Date.now();
  const args = [
    '-p', prompt,
    '--output-format', 'stream-json',
    '--model', agyModel,
    '--dangerously-skip-permissions',
    ...(sessionId ? ['--conversation', sessionId] : []),
  ];
  // agy runs commands in a pseudo-terminal, where ripgrep switches to grouped "heading" output.
  // Force the non-terminal format that opencode's shell produces so search evidence parses the same way.
  const ripgrepConfig = join(scratchDir, 'agy-ripgrep.rc');
  writeFileSync(ripgrepConfig, '--no-heading\n--color=never\n', { mode: 0o600 });
  const env = { ...environment, PWD: cwd, OPENCODE_BENCH: '1', RIPGREP_CONFIG_PATH: ripgrepConfig };
  const stdoutPath = join(scratchDir, `agy-turn-${turn}.ndjson`);
  const stderrPath = join(scratchDir, `agy-turn-${turn}.stderr`);
  const stdoutFd = openSync(stdoutPath, 'w+', 0o600);
  const stderrFd = openSync(stderrPath, 'w+', 0o600);
  try {
    const detach = process.platform !== 'win32';
    const subprocess = spawnSync(executable, args, {
      cwd,
      env,
      timeout: timeoutSec * 1000,
      killSignal: 'SIGKILL',
      detached: detach,
      encoding: 'utf8',
      stdio: ['ignore', stdoutFd, stderrFd],
    });
    let cleanupError: string | undefined;
    try {
      if (detach && subprocess.pid > 0) terminateDescendants(subprocess.pid);
    } catch (error: unknown) {
      cleanupError = `process group cleanup: ${errorMessage(error)}`;
    }
    const prefix = Buffer.alloc(500);
    const bytes = readSync(stderrFd, prefix, 0, prefix.length, 0);
    const details = prefix.subarray(0, bytes).toString('utf8').trim();
    const rawStdout = readFileSync(stdoutPath, 'utf8');
    const stream = parseAgyStreamJson(rawStdout);

    let status: TurnProcess['status'] = cleanupError ? 'error'
      : subprocess.error?.code === 'ETIMEDOUT' ? 'timeout'
      : subprocess.error || subprocess.status !== 0 ? 'error'
      : 'exited';

    let error: string | undefined = status === 'exited'
      ? undefined
      : [cleanupError, subprocess.error?.message ?? `agy CLI exited (${subprocess.status ?? subprocess.signal})`, details]
        .filter(Boolean).join(': ');

    if (status === 'exited') {
      if (!stream.hasResult) {
        status = 'error';
        error = ['agy exited 0 without result event', details].filter(Boolean).join(': ');
      } else if (stream.resultStatus !== 'SUCCESS') {
        status = 'error';
        error = [`agy result status=${stream.resultStatus ?? 'unknown'}`, stream.resultError, details]
          .filter(Boolean).join(': ');
      }
    }

    return {
      process: {
        status,
        exitCode: subprocess.status,
        signal: subprocess.signal,
        durationMs: Date.now() - startedAt,
        error,
      },
      stream,
    };
  } finally {
    closeSync(stdoutFd);
    closeSync(stderrFd);
  }
}
