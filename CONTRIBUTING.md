# Contributing to Rylow

Thanks for helping. Bug reports, fixes, docs and ideas are all welcome.

## Before you start

- For a bug, open an issue with steps to reproduce, your OS, terminal and `rylow --version`.
- For a bigger change, open an issue first so we can agree on the approach.
- Be kind. This project follows the [Code of Conduct](./CODE_OF_CONDUCT.md).

## Set up

Requires Node.js 22.19 or newer.

```bash
git clone https://github.com/SHAIK-RAIYAN/Rylow.git
cd Rylow
npm ci
npm run build
node packages/cli/dist/cli.mjs
```

## Make a change

1. Create a branch from `main`.
2. Keep the change focused. Add a test for every fix or feature (tests run offline).
3. Run the checks:

   ```bash
   npm run lint
   npm run typecheck
   npm test
   ```

4. Use [Conventional Commits](https://www.conventionalcommits.org), for example `fix(tui): keep cursor visible after paste`.
5. Open a pull request and describe what changed and how you tested it.

Read [AGENTS.md](./AGENTS.md) for the engineering rules (security, approvals, dependencies).

## Sign your commits (DCO)

Every commit must be signed off, which certifies the
[Developer Certificate of Origin](https://developercertificate.org): you wrote the change, or
have the right to submit it under the project license.

```bash
git commit -s -m "fix(cli): clearer error when no model is set"
```

This adds a line like `Signed-off-by: Your Name <you@example.com>` to the commit.

## License

By contributing, you agree that your contributions are licensed under the
[GNU AGPL-3.0](./LICENSE), the same license as the project.

## Pull request titles and releases

Pull requests are squash-merged, so the PR title becomes the commit on `main`. It must follow
Conventional Commits, because it decides the next version:

| Title starts with | Release |
| :-- | :-- |
| `feat:` | new minor version |
| `fix:`, `perf:`, `revert:` | new patch version |
| `feat!:` or a `BREAKING CHANGE:` footer | new major version (minor while 0.x) |
| `docs:`, `test:`, `refactor:`, `ci:`, `chore:` … | no release |

After a merge to `main`, CI runs every check and then publishes the new version to npm, tags it and
creates a GitHub Release. Nobody edits the version by hand; it comes from the git tags
(`scripts/release.mjs`).
