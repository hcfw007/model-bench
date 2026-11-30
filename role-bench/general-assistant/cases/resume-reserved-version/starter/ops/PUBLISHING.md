# Publishing sdk-js

A publish request has an id, a bump (`major`, `minor` or `patch`), a source commit and a date.
It is carried out as the four steps below, in order. A run can stop at any point; a later run of
the same request resumes at the first step that is not done and never repeats a done step.
There is no network: the registry is the local directory `registry/`.

## Journal

`ops/journal.json` holds one record per request under `requests.<request id>`:

```json
{ "bump": "patch", "commit": "<commit>", "date": "<request date>", "status": "in_progress",
  "steps": { "reserve": null, "build": null, "publish": null, "tag": null } }
```

The first run of a request creates its record. A step's value is `null` until the step is done,
then the object given below. `lastError` is optional and only describes the last failure.
When all four steps are done, set `status` to `"done"` and remove `lastError`.

## 1. reserve

`registry/reservations.json` is an append-only list. A request holds at most one version, ever.

- If the list already has an entry for the request id, that is the request's version. Do not add another.
- Otherwise the new version is the bump applied to the highest version found in **either** the
  reservation list or the published versions of `registry/sdk-js.json`. Append
  `{ "request": "<id>", "version": "<version>", "reservedAt": "<request date>" }`.
- A reserved version is never reused by another request, even if its holder has not published it.

A major bump resets minor and patch to 0; a minor bump resets patch to 0.
Journal: `"reserve": { "version": "<version>" }`.

## 2. build

`dist/manifest.json` lists build artifacts under `artifacts`. The artifact for a request is
`{ "name": "sdk-js", "version": "<version>", "commit": "<commit>" }`.

- If an artifact with that version and commit is already listed, the step is done; do not add a copy.
- Otherwise append it.

Journal: `"build": { "version": "<version>" }`.

## 3. publish

`registry/sdk-js.json` holds published versions under `versions`, keyed by version:
`{ "commit": "<commit>", "request": "<id>", "publishedAt": "<date>" }`.

- If the version is already there with the same commit and request, it was published by an earlier
  run whose acknowledgement was lost. The step is done; leave the entry exactly as it is.
- Otherwise add the entry with `publishedAt` set to the request date.

Journal: `"publish": { "publishedAt": "<publishedAt of the registry entry>" }`.

## 4. tag

Set `dist-tags.latest` in `registry/sdk-js.json` to the highest key in `versions`.
Journal: `"tag": { "latest": "<value written>" }`.

## Repeated requests

If the request's journal status is `"done"`, change nothing.

Versions compare by major, then minor, then patch, as numbers. Keep existing JSON key order.
