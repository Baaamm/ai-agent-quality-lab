# 0004: A Helm chart for the app, Argo CD for delivery

**Status:** accepted

**Context.** The application needs a deployment that CI, a local cluster and Argo CD all use. Kustomize and Helm both work. Third-party components already come as Helm charts.

**Decision.** One Helm chart is the single source of truth for the application. `values.schema.json` rejects bad input (for example the `latest` tag) at `helm lint` and `helm template` time. Environment differences live in small values files. Argo CD renders the chart straight from Git. The namespace is not part of the chart, because it carries Pod Security labels that Argo CD and CI set.

**Consequences.** Go templates are harder to read than plain YAML, so templates stay simple and the rendered output is what policies and linters check. Secrets are not in the chart; the optional admin token is a Secret created outside Git.
