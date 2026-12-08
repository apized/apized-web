# Changesets

Record user-facing package changes with `bun run release:changeset`. The client and React packages are fixed-versioned and released together. Use `bun run release:version` to apply pending changesets and update `bun.lock`; review the resulting versions, internal dependencies and changelogs before committing. Create and push a matching `v<version>` tag only when ready to publish. Versioning does not push, tag or publish automatically.

For an initial prerelease, use Changesets prerelease mode (`bunx changeset pre enter beta`), add changesets, then version and review. Exit prerelease mode with `bunx changeset pre exit` before the stable release. The Actions workflow publishes prerelease tags under `next`.
