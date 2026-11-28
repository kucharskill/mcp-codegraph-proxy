# Release automation

Every commit pushed to `main` after the migration baseline (`d93b90e`, released as 0.4.4) receives its own stable npm release. Documentation and files outside the npm archive are included in this policy. Feature branches run pull-request checks and are released when their source commits become reachable from `main`.

The `release.yml` workflow processes source commits in topological order, oldest first, and defaults to a patch increment. To request a larger increment for a source commit, add exactly one trailer to its commit message:

```text
Release-Bump: minor
```

`major` and `patch` are also accepted. An invalid instruction blocks the queue for correction rather than silently changing the requested version.

## Checks and publication

Actions reserves an assigned version in an annotated `v<version>` tag. Its JSON annotation associates the source commit, version and versioned commit. The versioned commit is a child of the source commit and changes only `package.json` and `package-lock.json`. It stays on the tag; Actions does not push version bookkeeping to `main`. Development on `main` therefore retains its source package version, while published archives and tags contain the assigned release version.

Each pending release is checked on Windows and Linux with Node.js 22 and 24, including the packed-package MCP smoke test outside the source directory. The Linux Node.js 24 archive is retained as an Actions artifact and published unchanged through npm Trusted Publishing. The publishing job verifies the artifact's allowlist and SHA-512 integrity before using it. Once the matching registry version is available, Actions creates the GitHub Release.

The workflow is serialized with `queue: max` and does not cancel running releases. A push containing multiple commits includes all of them. Pending releases remain discoverable from source history and tag reservations even when a previous workflow failed or was canceled. All queued checks must pass before the publishing job runs; publication then proceeds in source order and stops at the first failure.

## Recovery

Rerun the failed workflow or dispatch `release.yml` on `main`. A reserved tag is reused, never moved. If npm already contains the exact checked archive, the workflow finishes the missing GitHub Release without publishing it again. An integrity mismatch blocks the release.

An upload can take several minutes to appear in registry metadata. The workflow waits for matching integrity before completing the GitHub Release. If availability takes longer than its bounded wait, rerun the same workflow after checking npm. Do not assign another version merely to recover an uncertain upload.

Tags exist as reservations before publication completes. A completed GitHub Release marks successful registry verification. Check the workflow and npm `latest` to establish whether a particular version is available.
