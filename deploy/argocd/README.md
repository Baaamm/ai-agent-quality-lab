# Argo CD

OpenTofu installs Argo CD (`deploy/infra/stacks/platform/main.tf`). The application below is applied afterwards, because its
CRD only exists once Argo CD is running:

```bash
# set repoURL in application.yaml to your public fork first
kubectl apply -f deploy/argocd/application.yaml
```

Argo CD then renders the Helm chart in `deploy/helm/ai-agent-quality-lab` with `deploy/helm/values/kind.yaml` from `main` and keeps the cluster equal to Git
(`prune` and `selfHeal` are on). Without Argo CD, deploy with `helm upgrade --install ai-agent-quality-lab deploy/helm/ai-agent-quality-lab -n ai-agent-quality-lab -f deploy/helm/values/kind.yaml`.

The image is loaded into kind from the local build (`kind load docker-image`), so Argo CD only reconciles
the chart, not the image build.

Open the UI: `kubectl -n argocd port-forward svc/argocd-server 8443:443`, user `admin`, password from
`kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d`.
