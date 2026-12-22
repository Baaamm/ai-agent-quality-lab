# 0005: kind with Cilium, no cloud

**Status:** accepted

**Context.** The platform should be demonstrable for free and reproducible on a laptop and on a GitHub runner. Managed Kubernetes in a cloud costs money and needs an account.

**Decision.** kind runs the cluster. Its default CNI does not enforce NetworkPolicy, so the default CNI is disabled and Cilium is installed. A CI step proves enforcement: a pod in another namespace must time out.

**Consequences.** No real load balancer, zones or managed services; access is by port-forward. Cluster-level concerns that need a cloud (IAM, managed databases, multi-zone failure) are out of scope and listed as such in the README.
