import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { runRole, type CaseMode } from './typescript-implementer/run.ts';

const EXIT_USAGE = 64;

/** Public roles and the grading mode their cases use unless case.json sets `mode`. */
const ROLE_MODES = {
  'general-assistant': 'answer',
  'error-reviewer': 'answer',
  'architecture-reviewer': 'answer',
  'go-implementer': 'go',
  'code-locator': 'answer',
  'call-tracer': 'answer',
  'task-coordinator': 'scripted',
  'incident-investigator': 'answer',
  'typescript-implementer': 'edit',
} as const satisfies Readonly<Record<string, CaseMode>>;

type RoleName = keyof typeof ROLE_MODES;

function isRoleName(value: string | undefined): value is RoleName {
  return value !== undefined && Object.hasOwn(ROLE_MODES, value);
}

function listCaseNames(suiteDir: string): string[] {
  return readdirSync(join(suiteDir, 'cases'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function main(argv: readonly string[]): number {
  const [role, ...rest] = argv;
  if (!isRoleName(role)) {
    process.stderr.write(`usage: node role-bench/run.ts <${Object.keys(ROLE_MODES).join('|')}> --case <id> --model <id> [--expect-snapshot <sha256>] --run\n`);
    return EXIT_USAGE;
  }
  const suiteDir = join(import.meta.dirname, role);
  let caseNames: string[];
  try {
    caseNames = listCaseNames(suiteDir);
  } catch {
    process.stderr.write(`no cases directory for role ${role}\n`);
    return EXIT_USAGE;
  }
  return runRole(role, caseNames, suiteDir, ROLE_MODES[role], rest);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
