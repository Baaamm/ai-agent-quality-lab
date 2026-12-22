# Security policy

## Scope

llm-eval-lab is a teaching and testing project. It is meant to run on your own machine: every service in `docker-compose.yml` binds to `127.0.0.1`, and all passwords in `.env.example` and the Compose file are development defaults (`change-me`, `postgres`, ...).

**Do not expose the stack to a network or the internet without changing every secret and adding authentication.**

The sample application contains deliberately weak starting settings and documents with prompt-injection traps (`data/docs`). Those are test fixtures, not vulnerabilities.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private reporting: **Security → Report a vulnerability** on the repository page.

Useful in a report: affected file or service, steps to reproduce, and the impact you see. Reports about the sample fixtures themselves (for example "the old cancellation terms document is outdated") are expected behaviour.

## Supported versions

Only the latest commit on the default branch is maintained.
