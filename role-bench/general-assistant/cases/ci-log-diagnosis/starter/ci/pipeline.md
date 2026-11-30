# Pipeline for `checkout-web`, run 88412 (frozen copy)

Jobs run in this order. A job starts only if every job it needs succeeded.

| job | needs | allow_failure | log |
| --- | --- | --- | --- |
| install | – | no | ci/logs/install.log |
| lint | install | yes | ci/logs/lint.log |
| unit | install | no | ci/logs/unit.log |
| e2e | unit | no | ci/logs/e2e.log |
| deploy-preview | e2e | no | – (skipped) |

The run is marked failed because a job with `allow_failure: no` failed.
`ci/previous-run.md` summarises the last green run on `main` for comparison.
