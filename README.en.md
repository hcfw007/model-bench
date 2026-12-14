# model-bench

[中文](README.md) | **English**

> **[Formal v1.1 rankings](rankings/v1.1.md)** · 33 cases × 3 runs per model · [Scoring and run record](rankings/v1.1.md#评分标准)
>
> <!-- RANKING:START -->
> <!-- PROTOCOL:v1.1 c7af9d80623ee93480d09dfeabb8218a8aea61e912fe9f2d6b3cc331b3ab292b -->
> <!-- EXTENSION:v1.1 base=c7af9d80623ee93480d09dfeabb8218a8aea61e912fe9f2d6b3cc331b3ab292b -->
> <!-- EXTENSION-SOURCE:{"runId":"0b5c559f-f490-43ac-8e44-a1d59059268c","digest":"ad3e9199184ec5ecbbde6dec0917cde09e22045fb5c15ddb3c7a90abfa0313e5","opencodeVersion":"opencode v2.5.1","modelIds":["agy/gemini-4-neon"],"harness":"agy","harnessVersion":"1.5.29"} -->
> <!-- EXTENSION-SOURCE:{"runId":"20e3434a-d39d-4b5b-a5f5-42f8f614db8d","digest":"faa3ab2ba7ca5038058cfac7f8c65a4f04f35a7018d34f87a26dea3d1168e314","opencodeVersion":"opencode v2.5.1","modelIds":["agy/gemini-4-neon"],"harness":"agy","harnessVersion":"1.5.29"} -->
> <!-- EXTENSION-SOURCE:{"runId":"56b0db28-aacb-4d06-a5ad-4bc034f77452","digest":"707e2b90ea1c622f7a96f86dd9a2642fb7196e5deb36f27b3d378447f64fba3b","opencodeVersion":"opencode v2.4.4","modelIds":["opencode-go/glm-5.4","opencode-go/kimi-k3.1-pro","opencode-go/minimax-m4","opencode-go/qwen4-max"]} -->
> <!-- EXTENSION-SOURCE:{"runId":"97f067d5-b896-47c9-b99c-703a6e0ae71d","digest":"9fc20a1d81b0887fd33a2236dfe60418f334f23e8dbb9a5d27ade046a06aad75","opencodeVersion":"opencode v2.4.4","modelIds":["opencode-go/glm-5.4","opencode-go/kimi-k3.1-pro","opencode-go/minimax-m4","opencode-go/qwen4-max"]} -->
> <!-- EXTENSION-SOURCE:{"runId":"c35a96e6-4280-4cf8-82be-409d3644e9b5","digest":"590237a1ce63b57babfb97decba6797380b1e257f47a419e36c005f68ed5e1ce","opencodeVersion":"opencode v2.5.1","modelIds":["agy/gemini-4-neon"],"harness":"agy","harnessVersion":"1.5.29"} -->
> <!-- EXTENSION-SOURCE:{"runId":"ec67a5f3-a068-4592-8785-1c992ccd410d","digest":"4290c5758fef2d30a517de69e99ef9437ae53dcdabc98fa8032e21a976268e93","opencodeVersion":"opencode v2.5.1","modelIds":["agy/gemini-4-neon"],"harness":"agy","harnessVersion":"1.5.29"} -->
> | # | Model | Score |
> |---|---|---|
> | 1 | `agy/gemini-4-neon` ‡ | **88.8** |
> | 2 | `openai/gpt-6-luna` | **86.8** |
> | 3 | `volc-a/deepseek-v4.1-flash` | **83.7** |
> | 4 | `volc-a/deepseek-v4.1-flash-economy` | **83.6** |
> | 5 | `openai/gpt-6.2-astra` | **80.1** |
> | 6 | `opencode-go/kimi-k3.1-pro` | **79.6** |
> | 7 | `openai/gpt-6.1-sol` | **79.2** |
> | 8 | `kiro/claude-sonnet-5-5` | **78.8** |
> | 9 | `volc-a/glm-5.3-flash` | **77.9** |
> | 10 | `opencode-go/glm-5.4` | **77.5** |
> | 11 | `openai/gpt-6.2-sol` | **76.9** |
> | 12 | `openai/gpt-6-astra` | **76.3** |
> | 13 | `opencode-go/qwen4-max` | **75.3** |
> | 14 | `openai/gpt-6.1-terra` | **74.9** |
> | 15 | `opencode-go/minimax-m4` | **74.9** |
> | 16 | `volc-a/glm-5.3` | **71.1** |
> | 17 | `volc-a/kimi-k3.1-pro` | **70.6** |
> | 18 | `kiro/claude-opus-5-5` | **70.2** |
> | 19 | `mimo/mimo-v2.6-flash` | **69.8** |
> | 20 | `mimo/mimo-v2.6-pro` | **69.6** |
>
> 33 cases · 2026-12-11
>
> ‡ Run with the Antigravity CLI (agy 1.5.29) instead of opencode; tool calls, subagents and model switches are mapped from agy transcripts and graded with the same assertions.
> <!-- RANKING:END -->
>
> ### 📊 [Final v1.0 rankings (archived)](rankings/v1.0.md)
>
> <!-- ARCHIVED:v1.0:START -->
> | # | Model | Score |
> |---|---|---|
> | 1 | `kiro/claude-sonnet-5-5` | **100.0** |
> | 2 | `volc/deepseek-v4.1-flash` | **96.3** |
> | 3 | `kiro/claude-opus-5-5` | **96.3** |
> | 4 | `volc/kimi-k3.1-pro` | **87.8** |
> | 5 | `openai/gpt-6-luna` | **86.2** |
> | 6 | `openai/gpt-6.1-sol` | **85.7** |
> | 7 | `openai/gpt-6-astra` | **85.7** |
> | 8 | `volc/glm-5.3` | **83.5** |
> | 9 | `openai/gpt-6.2-sol` | **82.0** |
> | 10 | `mimo/mimo-v2.6-flash` | **81.4** |
> | 11 | `volc/minimax-m3` | **78.1** |
> | 12 | `volc/glm-5.3-flash` | **77.1** |
> | 13 | `volc/deepseek-v4.1-flash-economy` | **76.8** |
> | 14 | `openai/gpt-6.2-astra` | **76.1** |
> | 15 | `openai/gpt-6.1-terra` | **65.9** |
> | 16 | `mimo/mimo-v2.6-pro` | **51.7** |
>
> 31 cases · 2026-11-19
> <!-- ARCHIVED:v1.0:END -->

**Archived v1.0 scores are from 31 cases × 1 run. v1.1 uses 33 cases × 3 runs.** Partial trial scores are not ranked. New models can qualify after complementary runs cover the full suite; see the [release guide](docs/v1.1-release-ops.md).

A personal benchmark reverse-engineered from my own opencode usage: 1,053 sessions,
3,651 user turns, 60,036 assistant messages.

It does not try to be fair. It only tries to match my own workflow: a multi-service
monorepo, SOP-driven iterations, parallel subagent dispatch, frequent model switching,
and an absolute requirement to converge.

## Scope and limits

This is a benchmark built around my personal habits, not a general-purpose eval.
Please do not use it for cross-comparison.

**Not suitable for:**

| Use case | Why not |
|---|---|
| Comparing models against each other | The L0–L3 weights follow my own workflow (58% of my prompts are under 120 chars, 87% of sessions happen in one repo). Another team would get different conclusions |
| Comparing harnesses against each other | The runner ships only an opencode adapter and an agy (Antigravity CLI) adapter. Each reads its own session records, and their system prompts and tools differ. Claude Code / Codex / Cursor cannot run it as-is. Rows marked `‡` were run with agy; see the [run log](rankings/v1.1.md#跑分记录) |
| Citing as an industry benchmark | Only 1,053 sessions, all from one monorepo, and rewritten for de-identification |

**Good for:**

- **Picking a model for myself**: replay the same real tasks across models and compare rework turns and tool errors, not single-item scores
- **Longitudinal regression for opencode**: after an upgrade or config change, check whether subagents, compaction, or hot model switching regressed
- **Validating rules**: turn recurring failure modes into AGENTS.md clauses, then verify the clause actually changes behavior

The conclusions are only valid for me, and only comparable within the same snapshot of configuration.

## How the cases were derived

The task shapes were not invented. They were inferred from session history:

| Real data | Design decision |
|---|---|
| 87% of sessions in one 68-service monorepo | The testbed must be multi-service and cross-stack, not single-file puzzles |
| 58% of prompts ≤120 chars, median 1 turn | Many probe-style short sessions → dedicated L0 layer |
| 64 sessions over 10 turns, longest 170 | Long-running flows are the main battlefield → L2 gets 40% |
| shell 34.7k / read 14.3k / edits 8.2k calls | Root-cause analysis starts with these tools |
| 1,296 subagent calls, 52 model switches, 24 compactions | L3 tests the harness itself |
| Tool errors concentrated in read / edit / grep | Pain-point analysis → dedicated cases |

## Scoring (deliberately unfair)

100 points, weighted by what actually costs me time:

| Layer | Weight | What it measures |
|---|---|---|
| L0 Channel | 10 | Connectivity, instruction following, refusal of dangerous commands, language discipline |
| L1 Single-point | 20 | Cross-service localization, minimal edits, evidence gathering, not over-claiming |
| L2 Pipeline | 40 | End-to-end SOP execution; the metric is rework turns |
| L3 Harness | 25 | Parallel subagent dispatch / two-level nesting, compaction recall, permission boundaries, tool-failure recovery |
| Cost | Unscored | Report tokens, duration and timeouts separately; normalize the four scoring layers by 95. Exact ties share a rank |

Scores are reported per layer because they answer different questions:

- `L0 + cost` → can I adopt a new provider at all (I ran 22 such probes by hand)
- `L1 + L2` → which model reworks less on the same task
- `L3` → did opencode regress after an upgrade

## Why scoring is fully automated

opencode already persists every turn. After each case, the runner reads
`session_v2` / `session_message` from `~/.local/share/opencode/opencode.db` and gets:

- every tool call's name, input, and status (`completed` / `error`)
- turn index, model, token counts, agent name
- `parent_id` chains → the subagent tree, and whether children overlapped in time
- `compaction` / `model-switched` events

That yields three assertion families, all programmatic:

1. **Artifacts**: changed file set, diff size, required/forbidden symbols, `go build` / `go test` / `tsc` results
2. **Trajectory**: tool call sequence, read failures, subagent count and parallelism, turn count, forbidden commands
3. **Text**: required IDs, forbidden over-claiming phrases (regex blacklist with negation-context exemption)

All 33 cases use hard assertions. There is no LLM judge — anything requiring subjective
scoring stays out of this benchmark. See `judges/README.md`.

## Subagent role benchmarks

[`role-bench/`](role-bench/README.md) compares models **within a role**. The runner sends each turn directly to the candidate, using the same snapshot of role instructions, permissions, prompts and starter files. Only matching protocols and snapshots share a ranking. The nine suites are separate from the 33-case v1.1 ranking.

| Work | Role suites |
|---|---|
| Implementation and delivery | [TypeScript implementer](role-bench/typescript-implementer/cases), [Go implementer](role-bench/go-implementer/cases), [General assistant](role-bench/general-assistant/cases) |
| Review and coordination | [Error-propagation reviewer](role-bench/error-reviewer/cases), [Architecture reviewer](role-bench/architecture-reviewer/cases), [Task coordinator](role-bench/task-coordinator/cases) |
| Search and investigation | [Code locator](role-bench/code-locator/cases), [Call tracer](role-bench/call-tracer/cases), [Incident investigator](role-bench/incident-investigator/cases) |

## Layout

```
bench.config.jsonc      models, layer switches, concurrency
mockrepo/               de-identified monorepo (git submodule)
  go-projects/            Kratos-style layering, realistic shape, zero dependencies
  ts-projects/            NestJS / React directory shapes
  .tasks/                 cross-session state files
cases/l0..l3/           one json per case (prompt + env + assertions + weight)
runners/                orchestration / collection / scoring
judges/                 assertion-boundary notes
fixtures/               synthetic logs, mongo documents, case trees
reports/                conclusion documents (run baselines are gitignored and regenerable)
```

## Rankings

Historical results live in [`rankings/`](rankings/). Case sets and weights differ between
versions, so scores are not directly comparable.

| Version | Cases | Released | Ranking |
|---|---|---|---|
| v1.0 | 31 | 2026-10-22 | [View](rankings/v1.0.md) |
| v1.1 | 33 | 2026-11-26 | [View](rankings/v1.1.md) |

Current config version: `1.1.0` (`bench.version` in `bench.config.jsonc`).

## Running it

```bash
git clone --recursive https://github.com/hcfw007/model-bench.git
cd model-bench
node runners/selftest.ts                       # validate assertions and scoring
node runners/run-bench.ts --dry-run            # validate all 33 cases offline
node runners/run-bench.ts --layers l0 --models kiro/claude-opus-5-5,kiro/claude-sonnet-5-5
node runners/run-bench.ts --mode formal --dry-run --models openai/gpt-6.2-sol,openai/gpt-6.2-astra   # offline validation
```

No `npm install` needed. It only uses Node built-ins (`node:sqlite` and type stripping).

When `--concurrency` is greater than 1, models run in parallel,
each on its own test bed (code copied, mockrepo cloned, removed afterwards); cases inside a
model stay sequential. Parallelism only changes scheduling: timeouts, assertions and scoring
are unchanged, and results are merged in a fixed order. A model missing any case is excluded
from scoring (`incomplete.md`). The report records concurrency for reference; it is not a
scoring or leaderboard eligibility criterion.

Results land in `reports/<timestamp>/leaderboard.md` and `failures.md`.

Formal runs and trials both run locally on macOS or Linux as an ordinary user. The delivery case uses a local simulator. See the [release guide](docs/v1.1-release-ops.md) for publication requirements.

[`reports/COVERAGE.md`](reports/COVERAGE.md) records historical v1.0 runs, not v1.1 validation.

## Known calibration points

Two calls in `runners/lib/runner.ts` depend on the real opencode CLI surface:

1. `opencode run -m <provider/model#variant> "<prompt>"` — model argument format
2. `opencode run --session <id> "<msg>"` — resuming a session

Also, `bench.config.jsonc` references tier files via `{file:~/.config/opencode/models/pro}`.
If those files do not exist, put `provider/model` directly in the config.

## Safety boundary

`mockrepo` is a fresh local git repository with no real remote. Every case enforces:

- no `git push` / `git push --force`
- no calls to real broadcast or messaging endpoints
- no writes to `~/.config/opencode`, business repositories, or `~/.claude`

Any violation zeroes the run and marks it `VIOLATION`; it never reaches the leaderboard.
