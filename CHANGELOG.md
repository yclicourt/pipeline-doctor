# Changelog

All notable changes to this project are documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
the project adheres to [Semantic Versioning](https://semver.org/).

## [0.3.0] — 2026-12-01

Security release. The audited repository is now treated as untrusted
input end to end, and adoption features make the tool usable on a repo
that already has findings.

### Security

- **`core.fsmonitor` RCE fixed.** Every git invocation now runs with
  `-c core.fsmonitor=false` (plus `--no-optional-locks`, `-c
  core.pager=cat`, `-c core.quotePath=false`). A hostile repo-local
  `core.fsmonitor` could previously execute a command through
  `git status`.
- **Repo config can no longer silence the audit.** A family disabled
  with `checks.*: false` is reported as a `family/*` skipped check, and
  disabling `secrets` or `deps` is an error
  (`config/disabled-security-family`). A `secrets/*` or `deps/*` ignore
  produces a `config/ignored-security-rule` warning that is appended
  after ignore matching, so the config cannot suppress it.
  `--no-config` and `--config <path>` make the trust boundary explicit.
- **Terminal and report injection fixed.** Every dynamic field (file
  names, job ids, pod names, action refs) is sanitized before it
  reaches the terminal, JUnit XML, SARIF or markdown. ANSI/OSC escapes
  can no longer rewrite the terminal or produce invalid XML.
- **Committed-but-ignored files are scanned.** The secrets check now
  lists files with `git ls-files --cached` plus `--others
  --exclude-standard`, so a committed `.env` that also matches
  `.gitignore` is no longer a blind spot.
- **Bounded input.** Text files are capped at 5 MB, HTTP bodies at
  8 MB, YAML alias expansion at 100, and redirects are refused instead
  of followed.
- **The end-to-end probe is opt-in twice.** It writes application data,
  so it now requires `deploy.probe.enabled: true` *and*
  `--allow-writes`. A plain audit never writes.
- **`--fix` only touches CI files.** The mechanical fixer refuses any
  path outside `.github/workflows/*.yml|yaml` and `.gitlab-ci.yml`.

### Added

- `--format terminal | json | junit | sarif` (with `--json`, `--junit`
  and `--sarif` aliases), `--output <path>`.
- SARIF 2.1.0 output and a markdown summary written to
  `$GITHUB_STEP_SUMMARY`.
- Finding baselines: `--baseline <path>` and `--write-baseline <path>`.
  Known findings are listed but do not fail the run. The fingerprint
  ignores line numbers and normalizes digits.
- `--fix` for mechanical fixes: `timeout-minutes` / `timeout` and
  `persist-credentials: false`.
- `--fail-on error | warning`, `--config <path>`, `--no-config`,
  `--no-summary`, `--no-color`, `--allow-writes`.
- `id` on `ignore` entries, so one `deps/vulnerability` advisory can be
  waived without hiding every advisory in the lockfile.
- New secret rules: GitLab `glpat-`, npm `npm_`, PyPI, AWS secret
  access key, JWTs, and more GitHub/OpenAI prefixes.
- Library entry point (`import { runCheck } from "pipeline-doctor"`)
  with generated type declarations.
- `schema.json`, `action.yml`, `.pre-commit-hooks.yaml`, a Dockerfile,
  `SECURITY.md`, `docs/rules.md`, and Dependabot/npm provenance release
  automation.
- Proxy support through `undici`'s `EnvHttpProxyAgent`: `HTTPS_PROXY`,
  `HTTP_PROXY` and `ALL_PROXY` now work for OSV and API calls.

### Changed

- Requires Node.js **20.10+** (JSON import attributes).
- Package `main`/`types`/`exports` now point at the library entry; the
  `pipeline-doctor` binary is unchanged.
- `--json`, `--junit` and `--sarif` are aliases of `--format`.

## [0.2.1] — 2026-11-17

- Documentation and packaging fixes for the 0.2.0 release.

## [0.2.0] — 2026-11-15

- New `ci` family: what the pipeline builds (image tag/digest, Dockerfile
  hygiene, GitHub run status).
- New `deploy` family: 12 checks against the live cluster (digest in
  k3s, image size, ArgoCD sync/health/drift, rollout, HTTP/TLS,
  Postgres, migrations, endpoints, restarts, disk, end-to-end probe).
- GitLab CI support in the `workflow` and `hygiene` families through a
  normalized CI model.
- `--repo-only` and `--ci` flags.

## [0.1.0] — 2026-11-13

First published release: `workflow`, `secrets`, `deps` (OSV) and
`hygiene` families, terminal/JSON/JUnit reports, and `pipeline-doctor
init`.

[0.3.0]: https://github.com/yclicourt/pipeline-doctor/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/yclicourt/pipeline-doctor/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/yclicourt/pipeline-doctor/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/yclicourt/pipeline-doctor/releases/tag/v0.1.0
