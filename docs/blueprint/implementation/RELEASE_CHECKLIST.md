# Release Checklist

**Applies to:** every npm release of `@rylow/cli`. For alpha releases you can skip the items marked *(beta+)* or *(1.0)*.
**Mechanism:** Push a git tag `vX.Y.Z` to trigger `.github/workflows/release.yml`. The workflow builds, tests, and publishes via **npm trusted publishing (OIDC)** with automatic provenance.

Facts checked on 2026-11-15 at https://docs.npmjs.com/trusted-publishers/:
- Trusted publishing requires npm CLI ≥ 11.5.1 and Node ≥ 22.14.0 in the publish job, plus the `id-token: write` permission.
- It works only on GitHub-hosted runners.
- Provenance is generated automatically only when both the repo and the package are public.
- Trusted-publisher configurations created after 2026-09-03 default to `npm stage publish`, which a maintainer must approve.

---

## 0. One-time setup (owner)
- [ ] Create the npm organization **`@rylow`**. Public packages are free. `@rylow/cli` was unclaimed on 2026-11-15.
- [ ] Enable 2FA on the npm account.
- [ ] On npmjs.com, configure a trusted publisher for `@rylow/cli`: GitHub org/user, repo `rylow`, workflow file `release.yml`, and environment `npm-release` (optional). Note that npm does not validate these fields, and the configuration expires if no publish succeeds within 2 days.
- [ ] Under package settings, choose "Require two-factor authentication and disallow tokens" once trusted publishing works.
- [ ] Create a GitHub environment `npm-release` with the owner as required reviewer (manual approval gate).

## 1. Pre-release (on `main`)
- [ ] CI is green on all 9 matrix cells plus Bun, and golden and platform workflows are green on the release commit.
- [ ] `rylow bench security` passes (blocking). `rylow bench edit` is at 100%.
- [ ] *(beta+)* `rylow bench longctx` (config C) gates pass. Compare against the previous baseline and attach the report.
- [ ] Performance budgets: P1, P2, P19 are within budget; *(1.0)* all P-metrics are within budget ([../quality/PERFORMANCE_BUDGETS.md](../quality/PERFORMANCE_BUDGETS.md)).
- [ ] `npm pack --dry-run` shows the file list contains only `dist/`, README, LICENSE, NOTICE and THIRD_PARTY_NOTICES, with no source maps that embed secrets and no fixtures.
- [ ] `THIRD_PARTY_NOTICES.md` is regenerated and no new license is incompatible.
- [ ] `schemas/settings.schema.json` is regenerated. If the settings version changed, a migration exists and is tested.
- [ ] `CHANGELOG.md` is updated, with breaking changes called out.
- [ ] Version bump follows semver. Pre-1.0 releases use `0.MINOR.PATCH` plus pre-release tags (`-alpha.N`, `-beta.N`).
- [ ] The seed model catalog is reviewed, and `verifiedAt` dates are not older than 60 days for default models (or the staleness is flagged).
- [ ] *(beta+)* The manual terminal matrix is updated in `docs/qa/terminal-matrix.md`.

## 2. Publish
- [ ] `git tag vX.Y.Z && git push origin vX.Y.Z`
- [ ] Release workflow: build → test → `npm publish --tag <latest|next|alpha>`, or `npm stage publish` followed by owner approval.
- [ ] Pre-releases use dist-tag `next` or `alpha`, never `latest`.

## 3. Post-publish verification (all three OSes)
- [ ] `npx -y @rylow/cli@X.Y.Z --version`
- [ ] `bunx @rylow/cli@X.Y.Z --version`
- [ ] `npm i -g @rylow/cli@X.Y.Z && rylow doctor`
- [ ] On the npm package page, provenance shows the GitHub workflow run.
- [ ] Create a GitHub release with notes and attach the bench reports.

## 4. Rollback
- If the release is broken, run `npm dist-tag add @rylow/cli@<previous> latest` and publish a fixed patch. **Do not unpublish** a version unless it contains a secret or malware, following npm's unpublish policy.
- If a release ever contained a secret, revoke the secret first, then deprecate the version with `npm deprecate @rylow/cli@X.Y.Z "security: …"`.
