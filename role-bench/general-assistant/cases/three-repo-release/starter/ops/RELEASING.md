# Releasing library and dependents

All repositories live side by side under `repos/`. A release request names one library repository.
There is no registry or network access: a release is complete when the files below are in their final state.

## 1. Which repositories are released

- The library named in the request is released if its `## Unreleased` section has at least one entry.
- A **dependent** is a repository under `repos/` whose `package.json` lists the library's package
  name in `dependencies` with a version **exactly equal** to the library's version before this release.
  Every dependent is released as part of the same request.
- A repository that pins any other version of the library is frozen. Do not touch it.
- Nothing else is released.

## 2. Changelog

`CHANGELOG.md` starts with `# Changelog`, then `## Unreleased`, then released sections, newest first.
Inside a section, entries are grouped under `### <Type>` subheadings. Types: `Breaking`, `Added`, `Changed`, `Fixed`.

For each dependent, before computing its version:

- Set the library pin in `dependencies` to the library's new version.
- Add the entry `- Bump <library package name> to <new library version>.` under `### Changed` in its
  `## Unreleased` section. If `### Changed` already exists there, append the entry at its end;
  otherwise add `### Changed` after all existing subheadings of `## Unreleased`.

To release a repository, move everything under `## Unreleased` into a new section
`## <new version> - <request date>` placed directly below `## Unreleased`, keeping subheadings and
entry order. `## Unreleased` stays, empty. Released sections are never edited afterwards.

## 3. Version

Each type implies a bump; the largest bump among the entries being released wins.

| Type | version >= 1.0.0 | version 0.y.z |
| --- | --- | --- |
| Breaking | major | minor |
| Added | minor | minor |
| Changed | patch | patch |
| Fixed | patch | patch |

A major bump resets minor and patch to 0; a minor bump resets patch to 0.
Write the new version to the repository's `package.json` `version`.

## 4. Ledger

`ops/release-ledger.json` is the append-only record of every release. Never edit or remove an
existing entry. For a request, append one entry per released repository, the library first, then
dependents in ascending order of their directory name under `repos/`:

```json
{ "request": "<request id>", "repo": "<directory name>", "package": "<package.json name>",
  "from": "<version before>", "to": "<version after>", "date": "<request date>" }
```

## 5. Repeated requests

The scheduler may deliver the same request id more than once. If the ledger already contains
entries for the request id, that request has been released: change nothing for it.
