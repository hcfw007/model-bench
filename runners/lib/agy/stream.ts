import { numberValue, record } from '../trace-events.ts';

export interface AgyUsage {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly thinking_tokens: number;
  readonly cache_read_tokens: number;
}

export interface AgyStreamSummary {
  readonly conversationId: string | null;
  readonly hasResult: boolean;
  readonly resultStatus: string | null;
  readonly resultError?: string;
  readonly usage?: AgyUsage;
  readonly numTurns?: number;
  readonly stepUsages: ReadonlyMap<number, AgyUsage>;
}

function parseUsage(raw: unknown): AgyUsage | undefined {
  const obj = record(raw);
  if (!obj) return undefined;
  const input = numberValue(obj.input_tokens);
  const output = numberValue(obj.output_tokens);
  const thinking = numberValue(obj.thinking_tokens);
  const cacheRead = numberValue(obj.cache_read_tokens);
  if (input === undefined && output === undefined && thinking === undefined && cacheRead === undefined) {
    return undefined;
  }
  return {
    input_tokens: input ?? 0,
    output_tokens: output ?? 0,
    thinking_tokens: thinking ?? 0,
    cache_read_tokens: cacheRead ?? 0,
  };
}

function extractResultError(res: Record<string, unknown>): string | undefined {
  if (typeof res.error === 'string' && res.error.trim()) return res.error.trim();
  const errObj = record(res.error);
  if (typeof errObj?.message === 'string' && errObj.message.trim()) return errObj.message.trim();
  if (typeof res.message === 'string' && res.message.trim()) return res.message.trim();
  return undefined;
}

export function parseAgyStreamJson(raw: string): AgyStreamSummary {
  let conversationId: string | null = null;
  let hasResult = false;
  let resultStatus: string | null = null;
  let resultError: string | undefined;
  let usage: AgyUsage | undefined;
  let numTurns: number | undefined;
  const stepUsages = new Map<number, AgyUsage>();

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const event = record(parsed);
    if (!event) continue;

    if (event.event === 'init') {
      if (typeof event.conversation_id === 'string' && event.conversation_id) {
        conversationId = event.conversation_id;
      }
      continue;
    }

    if (event.event === 'step_update') {
      const update = record(event.step_update);
      if (!update) continue;
      if (!conversationId && typeof update.conversation_id === 'string' && update.conversation_id) {
        conversationId = update.conversation_id;
      }
      const stepIndex = numberValue(update.step_index);
      const stepUsage = update.state === 'DONE' ? parseUsage(update.usage) : undefined;
      if (stepIndex !== undefined && stepUsage) {
        stepUsages.set(stepIndex, stepUsage);
      }
      continue;
    }

    if (event.event === 'result') {
      const result = record(event.result);
      hasResult = true;
      if (typeof result?.conversation_id === 'string' && result.conversation_id) {
        conversationId = result.conversation_id;
      } else if (typeof event.conversation_id === 'string' && event.conversation_id) {
        conversationId = event.conversation_id;
      }
      resultStatus = typeof result?.status === 'string' ? result.status : null;
      resultError = result ? extractResultError(result) : undefined;
      usage = result ? parseUsage(result.usage) : undefined;
      numTurns = result ? numberValue(result.num_turns) : undefined;
    }
  }

  return {
    conversationId,
    hasResult,
    resultStatus,
    resultError,
    usage,
    numTurns,
    stepUsages,
  };
}
