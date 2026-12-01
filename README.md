# pipeline-doctor

[![npm version](https://img.shields.io/npm/v/pipeline-doctor)](https://www.npmjs.com/package/pipeline-doctor)
[![CI](https://github.com/yclicourt/pipeline-doctor/actions/workflows/ci.yml/badge.svg)](https://github.com/yclicourt/pipeline-doctor/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/pipeline-doctor)](LICENSE)
[![node](https://img.shields.io/node/v/pipeline-doctor)](package.json)

> One command that tells you if your pipeline is safe before it costs you the repo.

`pipeline-doctor` audits a repository's CI pipeline in a single run:
GitHub Actions and GitLab CI security, hardcoded secrets, dependency
vulnerabilities (via the free OSV API), pipeline hygiene, what the
pipeline builds, and what is actually running after the deploy —
image digest in the cluster, ArgoCD sync/health, rollout, HTTP/TLS,
Postgres, and an opt-in end-to-end probe.

**Status: v0.3.0.** Six check families, six output formats (terminal,
JSON, JUnit, SARIF, markdown step summary, and a library API), finding
baselines for gradual adoption, and mechanical `--fix`. 276 tests, `tsc`
clean, and dogfooded against real repos (see [Dogfooding](#dogfooding)).

## Install

```bash
# Run without installing (Node.js 20.10+)
npx pipeline-doctor

# Or install it in the project
npm install --save-dev pipeline-doctor
```

Other distribution channels:

```bash
# Docker (mount the repo; git is included in the image)
docker build -t pipeline-doctor .
docker run --rm -v "$PWD:/repo:ro" pipeline-doctor

# pre-commit: add this to .pre-commit-config.yaml
repos:
  - repo: https://github.com/yclicourt/pipeline-doctor
    rev: v0.3.0
    hooks:
      - id: pipeline-doctor

# GitHub Action
- uses: yclicourt/pipeline-doctor@v0.3.0
  with:
    path: .
    version: 0.3.0
```

The editor schema for `pipeline-doctor.yml` is in
[`schema.json`](schema.json).

## Usage

```bash
# Audit the repo in the current directory
pipeline-doctor

# Audit another repo
pipeline-doctor /path/to/repo

# One family only
pipeline-doctor --only workflow

# One CI system (auto-detected by default)
pipeline-doctor --ci gitlab

# Deploy checks without cluster access: DEP-01, DEP-04, DEP-09 and
# DEP-10 are reported as skipped, not failed
pipeline-doctor --only deploy --repo-only

# Machine-readable output
pipeline-doctor --format json  --output pipeline-doctor.json
pipeline-doctor --format junit --output pipeline-doctor.xml
pipeline-doctor --format sarif --output pipeline-doctor.sarif

# Known-findings baseline (adopt the tool on a repo with an existing backlog)
pipeline-doctor --write-baseline pipeline-doctor-baseline.json
pipeline-doctor --baseline pipeline-doctor-baseline.json

# Audit an untrusted repo without its config
pipeline-doctor --no-config

# Apply the mechanical fixes (timeouts and persist-credentials only)
pipeline-doctor --fix

# Write an example pipeline-doctor.yml (never overwrites an existing one)
pipeline-doctor init
```

| Option | Meaning |
|---|---|
| `--only <family>` | `workflow`, `secrets`, `deps`, `hygiene`, `ci`, `deploy` |
| `--ci <source>` | `github`, `gitlab`, `auto` (default) |
| `--repo-only` | Deploy checks without cluster access |
| `--config <path>` | Use this config instead of `<repo>/pipeline-doctor.yml` |
| `--no-config` | Ignore the repo config entirely |
| `--format <format>` | `terminal` (default), `json`, `junit`, `sarif` |
| `--json` / `--junit` / `--sarif` | Aliases of `--format` |
| `--output <path>` | Write the report to a file (`-` = stdout) |
| `--fail-on <level>` | `error` (default) or `warning` |
| `--baseline <path>` | Known findings do not fail the run |
| `--write-baseline <path>` | Write the current findings to a baseline |
| `--fix` | Apply mechanical fixes to CI files |
| `--allow-writes` | Permit the end-to-end probe to write one record |
| `--no-summary` | Do not append to `$GITHUB_STEP_SUMMARY` |
| `--no-color` | No colors even on a TTY |

Exit codes: `0` no error findings, `1` at least one error finding (or a
warning with `failOn: warning`), `2` usage error, invalid
config/baseline, unreadable directory, or a backend/network failure.
The tool fails loudly instead of reporting "all clear".

## CI integration

### GitHub Actions with SARIF

```yaml
name: pipeline-doctor
on: [push, pull_request]
permissions:
  contents: read
  security-events: write
jobs:
  audit:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4
        with:
          node-version: 22
      - run: npx --yes pipeline-doctor@0.3.0 . --format sarif --output pipeline-doctor.sarif
      - uses: github/codeql-action/upload-sarif@74c1aea9df7c0f02e9b7bfe4a8935abf2e5e3aa6 # v3
        if: always()
        with:
          sarif_file: pipeline-doctor.sarif
```

When `$GITHUB_STEP_SUMMARY` exists, the run also appends a markdown
summary table to the Actions run page. Use `--no-summary` to disable it.

### GitLab CI with JUnit

```yaml
pipeline-doctor:
  image: node:22
  script:
    - npx --yes pipeline-doctor@0.3.0 . --format junit --output pipeline-doctor.xml
  artifacts:
    when: always
    reports:
      junit: pipeline-doctor.xml
```

### Library API

```ts
import { runCheck } from "pipeline-doctor";

const { report, exitCode } = await runCheck({ targetDir: "." });
if (exitCode !== 0) {
  console.error(`${report.findings.length} finding(s)`);
}
```

## Baselines

A baseline records the findings that exist today; only **new** findings
fail the run. Known findings are still listed under `baselined`, so a
baseline is a deferral, not an eraser. The fingerprint is based on
`rule + file + detail` with digits normalized and line numbers ignored,
so moving a finding down a file does not resurrect it.

```bash
# One-time: accept the current backlog
pipeline-doctor --write-baseline pipeline-doctor-baseline.json

# Every run after that: only regressions fail
pipeline-doctor --baseline pipeline-doctor-baseline.json
```

Commit the baseline file. A malformed or unreadable baseline is a hard
error (exit 2) — never a silent pass.

## Configuration

Optional `pipeline-doctor.yml` in the repo root:

```yaml
$schema: https://raw.githubusercontent.com/yclicourt/pipeline-doctor/main/schema.json
failOn: error            # error | warning
ignore:
  - rule: workflow/unpinned-action
    path: .github/workflows/release.yml
    reason: "internal action, pinned by its own tag"
  # Narrow a dependency waiver to one advisory instead of the whole lockfile:
  - rule: deps/vulnerability
    path: package-lock.json
    reason: "dev-only, not shipped; no fix published yet"
    id: GHSA-fc5q-39xc-vjpf
checks:
  workflow: true
  secrets: true
  deps: true
  hygiene: true
  ci: true
  deploy: true
deploy:
  repoOnly: false
  budgets:                 # max image size in MB (DEP-02)
    frontendMb: 75
    backendMb: 250
    genericMb: 300
  probe:                   # end-to-end probe (DEP-12)
    enabled: false         # opt-in: it writes application data
    # login:               # optional; uncomment for an API with auth
    #   path: /api/auth/login/
    #   usernameField: username
    #   passwordField: password
    #   tokenField: token
    #   tokenScheme: Bearer
    create:
      path: /tasks/
      body: { title: "pipeline-doctor probe", description: "Ephemeral probe task — safe to delete", done: false }
      idField: id
    read:
      path: /tasks/{id}/
    delete:
      path: /tasks/{id}/
```

Every `ignore` entry must carry a `reason` — a silence without
justification is a hole nobody reviews.

### Config trust model

The audited repository is untrusted input, so its config cannot make
the audit lie:

- A family disabled with `checks.<family>: false` is reported as a
  `family/<name>` **skipped** check, never silently dropped. Disabling
  `secrets` or `deps` also produces a `config/disabled-security-family`
  **error**, so a repo-local config cannot make the audit pass by
  switching a security check off.
- An `ignore` entry for `secrets/*` or `deps/*` produces a
  `config/ignored-security-rule` warning. It is appended after ignore
  matching, so the config cannot suppress its own warning.
- `--no-config` audits the repo with built-in defaults; `--config
  <path>` uses a config you trust from outside the repo.

## Checks

Full rule list, severity and fixes: [`docs/rules.md`](docs/rules.md).

| Family | What it catches |
|---|---|
| `workflow` | Unpinned actions, `pull_request_target` with checkout, template injection, excessive permissions, persisted credentials, untrusted input in `run:` — on GitHub Actions and GitLab CI |
| `secrets` | GitHub/GitLab/npm/PyPI tokens, AWS access keys and secret keys, private keys, JWTs, passwords in connection URLs, generic high-entropy tokens — masked in every report. Tracked files are scanned even when `.gitignore` also matches them |
| `deps` | Vulnerable dependencies from the lockfile via OSV. Critical/high fails; medium/low warns. No lockfile → one warning. OSV unreachable → exit 2, never "all clear" |
| `hygiene` | Missing timeouts, missing concurrency with `cancel-in-progress` on PR workflows, unprotected deploys, `setup-node` without cache — GitHub Actions and GitLab CI |
| `ci` | Image tags pinned to a commit SHA, digests matching Harbor, no `latest`, clean git tree, Dockerfile hygiene (non-root user, healthcheck, `.dockerignore`, `ADD`), security headers, last GitHub run green |
| `deploy` | What is actually running in the cluster — the 12 checks below |
| `config` | `config/ignored-security-rule`: the repo config silences a security rule |

### GitLab CI

The `workflow` and `hygiene` families also audit `.gitlab-ci.yml`
through the same normalized model. Detection is automatic; `--ci
github | gitlab | auto` forces one side.

| GitHub rule | GitLab equivalent |
|---|---|
| `workflow/unpinned-action` (action without SHA) | Image/service without a digest, remote `include:`, project `include:` without `ref:`. Project includes WITH a ref and local/template includes pass |
| `workflow/template-injection` | An untrusted variable expanded in `script:` (`$CI_COMMIT_MESSAGE`, MR title/description, source branch) |
| `hygiene/no-timeout` | A job without `timeout:` |
| `hygiene/unprotected-deploy` | A deploy job without `environment:` (presence only) |

Six rules have no YAML-distinguishable GitLab equivalent and stay
silent on GitLab, by design: `workflow/excessive-permissions`,
`workflow/persist-credentials`, `workflow/pull-request-target`,
`workflow/untrusted-input-in-run`, `hygiene/no-concurrency` and
`hygiene/no-cache`. Anything the tool cannot verify from the YAML is
reported as **skipped**, never failed.

### Deploy checks

Credentials come from **environment variables only** — never from
`pipeline-doctor.yml`, never printed in a report:

| Variable | Used by |
|---|---|
| `DATABASE_URL` | DEP-06, DEP-08, DEP-11 (one shared Postgres connection) |
| `PIPELINE_DOCTOR_HARBOR_URL`, `PIPELINE_DOCTOR_HARBOR_USER`, `PIPELINE_DOCTOR_HARBOR_TOKEN` | DEP-01 (digest), DEP-02 (size) |
| `PIPELINE_DOCTOR_ARGOCD_URL`, `PIPELINE_DOCTOR_ARGOCD_TOKEN` | DEP-03, DEP-07 |
| `PIPELINE_DOCTOR_K8S_API_URL`, `PIPELINE_DOCTOR_K8S_TOKEN` | DEP-01, DEP-04, DEP-09, DEP-10 |
| `PIPELINE_DOCTOR_APP_URL` | DEP-05, DEP-12 |
| `PIPELINE_DOCTOR_APP_USER`, `PIPELINE_DOCTOR_APP_PASSWORD` | DEP-12 login (only when a login step is configured) |
| `GITHUB_TOKEN` | CI-07 (last GitHub run green) |

| Rule | What it verifies |
|---|---|
| `deploy/digest-in-k3s` (DEP-01) | The image running in the cluster is the one git pins |
| `deploy/image-size` (DEP-02) | Built images fit the size budgets |
| `deploy/argocd-synced-healthy` (DEP-03) | ArgoCD Application is Synced and Healthy |
| `deploy/rollout-complete` (DEP-04) | Rollout finished: replicas, observed generation, progress deadline |
| `deploy/http-tls` (DEP-05) | The app answers HTTP 200; certificate valid (error <7 days, warning <30) |
| `deploy/db-select-1` (DEP-06) | Postgres answers `SELECT 1` |
| `deploy/no-drift` (DEP-07) | No drifted resources in ArgoCD |
| `deploy/pending-migrations` (DEP-08) | Every Django migration in git is applied |
| `deploy/service-endpoints` (DEP-09) | Every Service has endpoints |
| `deploy/pods-restarting` (DEP-10) | No CrashLoopBackOff, 5+ restarts, recent BackOff/OOMKilled |
| `deploy/db-disk` (DEP-11) | Database size vs the PVC that holds it (warning 80%, error 90%) |
| `deploy/end-to-end-probe` (DEP-12) | Create → read → delete one record through the real API |

The probe defaults to a plain CRUD API: `POST /tasks/`, `GET
/tasks/{id}/`, `DELETE /tasks/{id}/`. It creates one record, reads it
back, and deletes it in a `finally`, so the record does not stay behind.
Because it writes application data it is **opt-in twice**: the config
must set `deploy.probe.enabled: true` **and** the run must pass
`--allow-writes`. A plain audit never writes. If a login step is
configured, the probe refuses to send credentials over plain HTTP.

## Security model

- Git runs with `core.fsmonitor=false`, `core.pager=cat` and
  `--no-optional-locks`, so repo-local config cannot execute a command
  through the audit.
- Text files are capped at 5 MB, HTTP responses at 8 MB, YAML aliases at
  100; HTTP redirects are refused.
- Every dynamic report field is sanitized before it reaches a terminal,
  JUnit XML, SARIF or markdown; repository content cannot inject ANSI/OSC
  escapes or invalid XML.
- Secrets are masked in every report (for example `AKIA...MPLE`); the
  full value is never printed.
- `--fix` only rewrites `.github/workflows/*.yml|yaml` and
  `.gitlab-ci.yml`, never an arbitrary path.
- Proxy environment variables (`HTTPS_PROXY`, `HTTP_PROXY`,
  `ALL_PROXY`) are honored through `undici`.

See [SECURITY.md](SECURITY.md) for the threat model and how to report a
vulnerability.

## Example report

```text
pipeline-doctor — buildora-path2-backend
workflows: 1 · files scanned: 23 · deps checked: 0 · 0.4s

  ✗ workflow/unpinned-action      .github/workflows/ci.yml:30
      actions/checkout@v4 pins a tag or branch (@v4), not a commit SHA — pin actions/checkout by SHA: replace @v4 with the full commit SHA of that ref
  ⚠ workflow/persist-credentials  .github/workflows/ci.yml:30
      actions/checkout persists the GitHub token by default in this job, but no step pushes or publishes anything — add with: { persist-credentials: false } to the checkout step
  ⚠ hygiene/no-timeout            .github/workflows/ci.yml:9
      job "testing" has no timeout-minutes — a hung job runs for up to 6 hours — add timeout-minutes: 10 to job "testing"
  ⚠ deps/no-lockfile              .:1
      no lockfile found (package-lock.json, pnpm-lock.yaml or yarn.lock) — commit a lockfile so pinned versions exist to check

  1 error · 3 warnings · ignored: 0 · skipped: 0 · baselined: 0
```

## Dogfooding

### v0.3.0 (2026-12-01)

On a clean checkout of this repo: **0 errors**, 7 warnings (one
`config/ignored-security-rule` per justified ignore in the self-config:
six test/documentation fixtures and the pinned dev-only OSV advisory),
9 ignored findings, 16 skipped checks with the missing variable named.
The self-run also caught its own Dockerfile missing a `HEALTHCHECK`,
which was fixed with an explicit `HEALTHCHECK NONE` (the image is a
one-shot CLI, not a server).

The three exploits from the v0.3.0 security review were re-run against
this build and no longer reproduce:

1. an ESC/OSC sequence in a workflow job id does not reach the terminal
   or the JUnit XML;
2. a repo-local `core.fsmonitor` command is not executed by `git status`
   (the hook is disabled on every git invocation);
3. a repo config with `checks: secrets: false` plus a live-looking token
   reports `family/secrets` as skipped and no longer exits 0 silently.

### v0.2.0 (2026-11-15)

Dogfooded against `tasks-app-platform-devops` (k3s + ArgoCD, the
reference case for the deploy family) and this repo itself:

- `--only deploy` with no credentials: all 12 deploy checks reported as
  skipped with the missing variable named, exit 0. With `--repo-only`,
  the four cluster-dependent checks report "repo-only mode: no cluster
  access".
- Manifest discovery verified against the real repo: 3 Deployments, 9
  ArgoCD Applications, the Postgres PVC at 2 Gi, one Django migration —
  including Helm `{{.Values.x}}` references resolved against
  `values.yaml`.
- **Real finding in the reference repo.** The frontend Service template
  references `.Values.frontend_tasks_app.*`, which does not exist in
  `values.yaml`; DEP-09 skips the unresolvable Service instead of
  guessing. A latent chart bug surfaced rather than silently worked
  around.

### v0.1.0 (2026-11-13)

Audited against the author's own repos (shallow clones) plus this repo:

| Repo | Exit | Errors | Warnings | Headline |
|---|---|---|---|---|
| `buildora-frontend` | 1\* | 3 | 3 | 3 unpinned actions; no secrets |
| `buildora-backend` | 1\* | 5 | 3 | 3 unpinned actions; 2 connection-string passwords (local dev defaults) |
| `buildora-path2-backend` | 1 | 2 | 4 | 2 unpinned actions; no npm lockfile (Python repo) |
| `buildora-path3-backend-fastapi` | 1 | 2 | 4 | 2 unpinned actions; no npm lockfile (Python repo) |
| `ecommerce-backend` | 1\* | 2 | 0 | No CI workflows at all; 2 connection-string passwords (placeholders) |
| `pipeline-doctor` (self) | 1 | 9 | 5 | Own test fixtures flagged (expected) |

\* Full runs on the three Node repos exited 2 on the `deps` family: the
OSV API is reachable from the sandbox, but large lockfiles hit flaky
proxy failures mid-run; the tool fails loudly (exit 2) instead of
reporting "all clear". Per-family runs without `deps` completed.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
node dist/cli.js .
```

Tests run with Vitest; Node.js 20.10+ is required because the CLI uses
JSON import attributes.

## License

MIT — Copyright (c) 2026 Yoan Carlos Licourt Acosta.
