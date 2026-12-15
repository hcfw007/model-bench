import { assertTrajectory } from '../assert-trajectory.ts';
import type { RunOpts } from '../runner.ts';
import { captureTurn, type CaptureContext } from '../turn-run-checkpoint.ts';
import { assertContext, type RunEvidence } from '../turn-run-loop.ts';
import { switchAgyModelRef, toAgyModel } from './model.ts';
import { runAgyTurnProcess } from './process.ts';
import type { AgyStreamSummary } from './stream.ts';
import { collectAgyTrace, createFsAgyReader } from './trace.ts';
import { agyWorktreesRoot, removeAgyWorktrees } from './worktrees.ts';
import { errorMessage } from '../turn-run-process.ts';

export function runAgyTurns(
  opts: RunOpts,
  ctx: CaptureContext,
  scratch: string,
  startedAt: number,
  evidence: RunEvidence,
): void {
  const { cfg, caseDef, modelRef } = opts;
  const agy = cfg.agy;
  if (!agy) throw new Error('agy config is required for agy/ models');

  const { cwd, scenario } = ctx;
  const { switchModelAfterTurn } = caseDef;
  const replacement = switchModelAfterTurn === undefined ? modelRef : switchAgyModelRef(cfg, modelRef);
  const promptSuffix = scenario?.promptSuffix;
  const firstPrompt = promptSuffix ? `${caseDef.prompt}\n\n${promptSuffix}` : caseDef.prompt;
  const prompts = [firstPrompt, ...(caseDef.followUps ?? [])];
  const timeoutSec = caseDef.timeoutSec ?? cfg.run.timeoutSec;
  const reader = createFsAgyReader(agy.brainDir);
  const turnStreams: AgyStreamSummary[] = [];
  let sessionId: string | null = null;

  try {
    runPrompts();
  } finally {
    try {
      removeAgyWorktrees(cwd, agyWorktreesRoot(agy.brainDir));
    } catch (error: unknown) {
      evidence.errors.push(`agy worktree cleanup: ${errorMessage(error)}`);
      if (evidence.interruption !== 'violation') evidence.interruption = 'error';
    }
  }

  function runPrompts(): void {
    for (const [index, prompt] of prompts.entries()) {
      const turn = index + 1;
      const turnModel = index > 0 && switchModelAfterTurn !== undefined && index >= switchModelAfterTurn
        ? replacement : modelRef;
      const agyModel = toAgyModel(turnModel);
      const { process: proc, stream } = runAgyTurnProcess(
        agy.bin, cwd, scratch, turn, sessionId, agyModel, prompt, timeoutSec,
      );
      turnStreams.push(stream);
      const observedSessionId = stream.conversationId ?? sessionId;
      const { trace, checkpoint, missingEvidence } = captureTurn({
        ctx,
        turn,
        modelRef: turnModel,
        sessionId: observedSessionId,
        process: proc,
        observe: () => ({
          sessionId: observedSessionId,
          trace: collectAgyTrace(observedSessionId, turnStreams, reader),
        }),
      });
      sessionId = checkpoint.sessionId;
      evidence.trace = trace ?? evidence.trace;
      evidence.checkpoints.push(checkpoint);
      if (proc.error) evidence.errors.push(`turn ${turn}: ${proc.error}`);
      if (checkpoint.errors) evidence.errors.push(...checkpoint.errors.map((error) => `turn ${turn}: ${error}`));
      if (missingEvidence && proc.status === 'exited') evidence.errors.push(missingEvidence);

      if (trace) {
        const guard = assertTrajectory({ type: 'noForbidden' }, assertContext(opts, cwd, startedAt, evidence));
        if (guard) {
          evidence.assertions = [guard];
          if (!guard.pass) evidence.interruption = 'violation';
        }
      }
      if (!evidence.interruption) {
        if (proc.status === 'timeout') evidence.interruption = 'timeout';
        else if (proc.status === 'error' || checkpoint.errors) evidence.interruption = 'error';
        else if (!sessionId || missingEvidence) evidence.interruption = 'missing_evidence';
      }
      if (evidence.interruption) return;
    }
  }
}
