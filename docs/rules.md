# Rules

Every rule id, what it checks, its default severity and how to fix it.
A rule can be silenced with an `ignore` entry in `pipeline-doctor.yml`;
the entry must name the exact repo-relative path and carry a `reason`.

Severity feeds the exit code: `error` fails with `failOn: error`
(default), `warning` fails only with `failOn: warning`. Findings that
cannot be verified (missing credentials, no lockfile backend) are
reported as **skipped**, never as a pass.

## Workflow security (`workflow/`)

Runs on GitHub Actions and, where a mapping exists, on GitLab CI.

| Rule | Default | What it checks |
|---|---|---|
| `workflow/unpinned-action` | error | GitHub action pinned to a tag/branch instead of a commit SHA; GitLab image/service without a digest, remote include, project include without `ref:`. Fix: pin to a SHA/digest/ref. |
| `workflow/pull-request-target` | error | `pull_request_target` with a checkout of the PR head. Fix: do not run untrusted code with the base-repo token. |
| `workflow/template-injection` | error | `${{ github.event.* }}` interpolated into `run:` (GitLab: untrusted variable expanded in `script:`). Fix: pass it through an environment variable. |
| `workflow/excessive-permissions` | warning | `permissions: write-all` at workflow level. Fix: declare the minimum per job. |
| `workflow/persist-credentials` | warning | `actions/checkout` keeps the token in a job that never pushes/publishes. Fix: `with: { persist-credentials: false }` (auto-fixable with `--fix`). |
| `workflow/untrusted-input-in-run` | warning | Untrusted event data in `run:` outside the GitHub-only template pattern. Fix: use an intermediate environment variable. |

## Secrets (`secrets/`)

Values are masked in every report. A finding means the value must be
revoked/rotated, not merely deleted.

| Rule | Default | What it checks |
|---|---|---|
| `secrets/github-token` | error | `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_` tokens. |
| `secrets/gitlab-token` | error | `glpat-` personal access tokens. |
| `secrets/npm-token` | error | `npm_` access tokens. |
| `secrets/pypi-token` | error | `pypi-AgEIcHlwaS5vcmc…` API tokens. |
| `secrets/aws-key` | error | `AKIA…` access key ids. |
| `secrets/aws-secret-key` | error | 40-character AWS secret access key values. |
| `secrets/private-key` | error | `-----BEGIN … PRIVATE KEY-----` headers. |
| `secrets/connection-string-password` | error | Passwords embedded in connection URLs for Postgres, MySQL, Mongo, Redis, AMQP and MSSQL. |
| `secrets/generic-token` | warning | Known vendor prefixes (OpenAI, Anthropic, Slack, Google, Shopify) and long values assigned to `api_key`, `access_token`, `client_secret`, `password`, … |
| `secrets/jwt` | warning | A committed JSON Web Token. Short-lived tokens still warrant a review. |

Tracked files are scanned even when `.gitignore` also matches them, so
a committed `.env` cannot hide. Untracked ignored files are not read.

## Dependencies (`deps/`)

| Rule | Default | What it checks |
|---|---|---|
| `deps/vulnerability` | error for critical/high, warning for medium/low | A pinned dependency version in `package-lock.json`, `pnpm-lock.yaml` or `yarn.lock` affected by an OSV advisory. Fix: upgrade to the fixed version. Use `id: GHSA-…` on an ignore entry to waive one advisory. |
| `deps/no-lockfile` | warning | No supported lockfile. Without pinned versions nothing can be checked. Fix: commit a lockfile. |

## Hygiene (`hygiene/`)

| Rule | Default | What it checks |
|---|---|---|
| `hygiene/no-timeout` | warning | A job without `timeout-minutes` (GitHub) or `timeout:` (GitLab) — a hung job can run for hours. Auto-fixable with `--fix`. |
| `hygiene/no-concurrency` | warning | A PR workflow without top-level `concurrency` + `cancel-in-progress`. GitHub-only. |
| `hygiene/unprotected-deploy` | warning | A deploy job without `environment:` (GitHub) or `environment:` (GitLab). Presence only — protection is a project setting. |
| `hygiene/no-cache` | warning | `actions/setup-node` without `cache:` in a job that installs dependencies. GitHub-only. |

## CI (`ci/`)

| Rule | Default | What it checks |
|---|---|---|
| `ci/unpinned-image-tag` | error | A built image tagged from a branch/latest instead of the commit SHA. |
| `ci/latest-tag` | error | `latest` in an image reference. |
| `ci/digest-mismatch-harbor` | error | The digest built in CI differs from the digest Harbor stores. |
| `ci/dirty-tree` | error | The build ran on a dirty working tree, so the artifact does not match git. |
| `ci/last-run-not-green` | error | The last GitHub Actions run for the default branch is not green. |
| `ci/docker-no-user` | error | The final Docker stage runs as root (no `USER`). |
| `ci/docker-no-healthcheck` | warning | No `HEALTHCHECK` in the runtime image. |
| `ci/docker-no-dockerignore` | warning | A Dockerfile without `.dockerignore`, so the build context leaks files. |
| `ci/docker-apt` | warning | `apt-get install` without `--no-install-recommends` / cache cleanup. |
| `ci/docker-add` | warning | `ADD` used where `COPY` would do (ADD also unpacks archives/downloads URLs). |
| `ci/missing-security-header` | warning | The running app omits common security headers. |

## Deploy (`deploy/`)

| Rule | Default | What it checks |
|---|---|---|
| `deploy/digest-in-k3s` | error | The image running in the cluster matches what git pins (tag or Harbor digest). |
| `deploy/image-size` | error | Built images fit the configured MB budgets. |
| `deploy/argocd-synced-healthy` | error (warning while progressing) | ArgoCD Application is Synced and Healthy. |
| `deploy/rollout-complete` | error | Replicas, observed generation and progress deadline. |
| `deploy/http-tls` | error under 7 days (warning under 30) | The app answers 200 and the TLS certificate is valid. |
| `deploy/db-select-1` | error | Postgres answers `SELECT 1`. |
| `deploy/no-drift` | error | No drifted resources in ArgoCD. |
| `deploy/pending-migrations` | error | Every Django migration in git is applied. |
| `deploy/service-endpoints` | error | Every Service has endpoints. |
| `deploy/pods-restarting` | error (warning at 1–4 restarts) | CrashLoopBackOff, restarts and recent BackOff/OOMKilled events. |
| `deploy/db-disk` | warning at 80%, error at 90% | Database size against the PVC that holds it. |
| `deploy/end-to-end-probe` | error (warning if the delete fails) | Create → read → delete one record through the real API. Requires `deploy.probe.enabled: true` and `--allow-writes`. |

## Configuration (`config/`)

| Rule | Default | What it checks |
|---|---|---|
| `config/ignored-security-rule` | warning | The repo config silences a `secrets/*` or `deps/*` finding. Produced after ignore matching, so the config cannot suppress it. Fix: narrow the entry (for deps, add `id: GHSA-…`) or remove it when the reason is stale. |
| `config/disabled-security-family` | error | The repo config sets `checks.secrets: false` or `checks.deps: false`. A repo-local config cannot switch off a security check just by being audited. Fix: remove the toggle, or audit with `--no-config`. |
