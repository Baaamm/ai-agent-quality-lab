# 0007: Ansible for host hardening, tested for idempotence

**Status:** accepted

**Context.** The Kubernetes part of this repository hardens workloads. Servers and virtual machines underneath, for example the hosts of a private cloud, need the same care: SSH, kernel parameters, audit trail, updates, file permissions. Alternatives: shell scripts (no idempotence, hard to review), Puppet or Chef (an agent and a server to run), a vendor hardening collection (fast, but the controls are hidden inside it and hard to explain).

**Decision.** A small Ansible role, `linux_hardening`, with plain built-in modules only and no external collections. Every control is a variable with a documented default. The role ships a read-only `verify.yml` that checks the effective state, not the files: `sshd -T` for SSH, `sysctl -n` for kernel parameters, `stat` for permissions. CI applies the role to a fresh Ubuntu 24.04 runner, applies it a second time and fails if anything changes, then runs the verification.

**Consequences.**
- The role is a baseline for key-based SSH servers. It is not a full CIS profile; that is a deliberate limit listed in the role README.
- The firewall lives in its own nftables table with a default-deny input chain. It does not flush the ruleset, so Docker and Kubernetes keep their tables, and it leaves the forward and output chains alone. A systemd unit loads it at boot; the rules are checked with `nft -c` before they are written.
- AppArmor is only ensured and verified, not extended. Writing profiles is application work and does not belong in a baseline role.
- Handlers run even when a later task fails (`force_handlers`). Found during testing: without it, a file that changed before a failure is never applied, because the next run sees no change.
- The kernel parameter handler loads only the role's own file. `sysctl --system` also loads distribution files, and one unrelated failing key would break the run.
- The auditd service is not started in CI because a hosted runner does not promise audit support. Package, rules and file permissions are still checked.
