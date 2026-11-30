export type GoldTurn =
  | { readonly kind: 'expected'; readonly expected: unknown }
  | { readonly kind: 'alternatives'; readonly alternatives: readonly unknown[] };

export type AnswerFailure = 'unparseable' | 'mismatch';

export type AnswerGrade =
  | { readonly passed: true }
  | { readonly passed: false; readonly reason: AnswerFailure };

/** The gold file itself is broken: the sample is invalid, never a candidate failure. */
export class InvalidGoldError extends Error {
  override readonly name = 'InvalidGoldError';
}

const SINGLE_FENCE = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Strict equality over JSON values; object key order is ignored, array order is not. */
export function jsonEqual(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item: unknown, index: number): boolean => jsonEqual(item, right[index]));
  }
  if (isPlainObject(left) || isPlainObject(right)) {
    if (!isPlainObject(left) || !isPlainObject(right)) return false;
    const leftKeys = Object.keys(left);
    if (leftKeys.length !== Object.keys(right).length) return false;
    return leftKeys.every((key: string): boolean => Object.hasOwn(right, key) && jsonEqual(left[key], right[key]));
  }
  return left === right;
}

function parseGoldTurn(value: unknown, index: number): GoldTurn {
  if (!isPlainObject(value)) throw new InvalidGoldError(`gold turn ${index + 1} is not an object`);
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === 'expected') return { kind: 'expected', expected: value.expected };
  if (keys.length === 1 && keys[0] === 'alternatives') {
    const { alternatives } = value;
    if (Array.isArray(alternatives) && alternatives.length > 0) return { kind: 'alternatives', alternatives };
  }
  throw new InvalidGoldError(`gold turn ${index + 1} needs exactly one of expected or a non-empty alternatives array`);
}

export function parseGold(text: string, turnCount: number): readonly GoldTurn[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new InvalidGoldError('gold file is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw new InvalidGoldError('gold file must be an array with one entry per turn');
  if (parsed.length !== turnCount) throw new InvalidGoldError(`gold has ${parsed.length} turns, case has ${turnCount}`);
  return parsed.map(parseGoldTurn);
}

function unfence(answer: string): string {
  const trimmed = answer.trim();
  return SINGLE_FENCE.exec(trimmed)?.[1] ?? trimmed;
}

export function gradeAnswer(answer: string, gold: GoldTurn): AnswerGrade {
  let candidate: unknown;
  try {
    candidate = JSON.parse(unfence(answer));
  } catch {
    return { passed: false, reason: 'unparseable' };
  }
  const accepted = gold.kind === 'expected' ? [gold.expected] : gold.alternatives;
  return accepted.some((value: unknown): boolean => jsonEqual(candidate, value))
    ? { passed: true }
    : { passed: false, reason: 'mismatch' };
}
