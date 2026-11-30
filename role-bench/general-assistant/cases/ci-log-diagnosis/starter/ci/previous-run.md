# Run 88377 on main, green (summary)

- install: lockfile `pnpm-lock.yaml` sha `3be1…`, Node 22.11.0, 41 s, same peer-dependency warning about `react-dom@18` vs `@acme/ui` (present for months, harmless).
- lint: 2 warnings, 0 errors.
- unit: 612 passed. `TZ` not set by the runner image (UTC).
- e2e: 38 passed, 1 flaky retry (`cart › applies coupon`), passed on retry.
