# 0006: Chainsaw for post-deploy tests

**Status:** accepted

**Context.** After a deploy, the cluster must be shown to look and behave as intended: workloads ready and hardened, bad pods rejected, network segments enforced, logs and scores arriving. First these checks were Bash steps in the workflow, which are hard to read, depend on timing and cannot be repeated locally with one command. Alternatives: InSpec (an audit tool with a thin Kubernetes resource pack, Ruby, a Chef licence for the official binary), Terratest or Ginkgo (Go code), kuttl (declarative, but no longer actively maintained).

**Decision.** Kyverno Chainsaw. Tests are YAML: desired state as assertions, and expected rejections as `expect` checks. The same command runs locally (`make e2e`) and in CI. Network tests use a labelled client pod as the positive control for the blocked cases.

**Consequences.** Chainsaw is still a 0.x release, so its API can change; the version is pinned and checksum-verified. It is built for operators and controllers but works for any Kubernetes object. Node-level and OS-level compliance (CIS on hosts) is not its job; for that, kube-bench or an audit tool fits better.
