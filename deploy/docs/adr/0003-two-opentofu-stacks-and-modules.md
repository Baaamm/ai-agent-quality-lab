# 0003: Two OpenTofu stacks and small modules

**Status:** accepted

**Context.** The Helm provider needs a working cluster at plan time. Configuring it from a resource in the same state forces a two-step `-target` apply and breaks easily.

**Decision.** Two stacks with separate state: `cluster` creates the kind cluster and writes a kubeconfig; `platform` reads it and installs the components. Two small modules carry the logic: `kind-cluster` and `helm-release`. Every Helm component is the same module with different inputs. Chart versions are exact and validated; a plan never changes because a new chart appeared. `tofu test` checks the input validation without a cluster.

**Consequences.** Two `apply` runs instead of one, wrapped by the Makefile. State is local, which is fine for a demo; a team would use a remote backend with locking. A lock file (`.terraform.lock.hcl`) should be committed after the first `init`.
