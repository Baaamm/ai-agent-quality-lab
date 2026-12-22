# 0001: Kyverno for admission policies

**Status:** accepted

**Context.** Pods must be hardened (non-root, no capabilities, limits, fixed tags, known registries). Options were OPA/Gatekeeper, Kyverno, the built-in ValidatingAdmissionPolicy, or only Pod Security Admission.

**Decision.** Kyverno, with the built-in Pod Security Admission as a second line. Policies are plain YAML, can be unit-tested without a cluster (`kyverno test`), and the same policies run against the rendered chart in CI. Image signature checks use the same tool (`verifyImages`).

**Consequences.** Kyverno is one more component with its own webhook; if it is down, the failure policy decides whether pods are admitted. Rego (Gatekeeper) is more expressive but harder to read and test for a small team. ValidatingAdmissionPolicy is built in and worth revisiting for the simple rules once its tooling matures.
