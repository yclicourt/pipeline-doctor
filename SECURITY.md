# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 0.3.x | ✅ |
| 0.2.x | ⚠️ security fixes only |
| < 0.2 | ❌ |

## Reporting a vulnerability

Please **do not open a public issue** for a vulnerability. Use GitHub's
private vulnerability reporting:

<https://github.com/yclicourt/pipeline-doctor/security/advisories/new>

Include the affected version, a minimal repository or command that
reproduces the problem, and the impact you observed. You can expect an
initial response within 7 days. Once a fix is available, the advisory
is published and the reporter is credited unless anonymity is
requested.

## Threat model

The repository being audited is **untrusted input**:

- Git commands run with `core.fsmonitor=false`, `core.pager=cat` and
  `--no-optional-locks`, so repo-local configuration cannot execute a
  command through the audit.
- Text files are capped at 5 MB; HTTP responses at 8 MB; YAML alias
  expansion is capped at 100; HTTP redirects are refused.
- Every dynamic field in a report is sanitized before it reaches a
  terminal, JUnit XML, SARIF or markdown. Repository content cannot
  inject ANSI/OSC escapes or invalid XML.
- A repo-local `pipeline-doctor.yml` can disable a check family, but the
  run reports that family as skipped, and a security-family `ignore`
  entry produces a warning the config cannot suppress. Use
  `--no-config` to ignore a repo config entirely and `--config <path>`
  to trust a config outside the repo.
- Secrets are masked in every report; the full value is never printed.
- The end-to-end probe writes application data and is disabled unless
  the config sets `deploy.probe.enabled: true` **and** the run passes
  `--allow-writes`.
- `--fix` only rewrites `.github/workflows/*.yml|yaml` and
  `.gitlab-ci.yml`.

## Credentials

Backend credentials come from environment variables only. They are
never read from `pipeline-doctor.yml` or the repository, and never
written to a report. Use CI secret stores and a least-privilege token.

## Dependencies

Dependency advisories are checked on every run through the free OSV API.
Dependabot opens weekly npm and GitHub Actions update PRs, and npm
releases are published with provenance from a tag-protected workflow.
