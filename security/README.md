# Security

| File | Purpose |
|---|---|
| `threat-model.md` | threats, mitigations and test ideas |
| `threagile.yaml` | architecture model for Threagile |
| `semgrep/` | project-specific Semgrep rules |

The workflow `.github/workflows/security.yml` runs three jobs. All of them only report; findings do not
fail the run yet.

| Job | Checks | Report |
|---|---|---|
| `threat-model` | the architecture model (Threagile) | artifact `threat-model-report` |
| `sast` | the source code (Semgrep) | job log |
| `dast` | the running travel bot (ZAP baseline, passive) | artifact `zap-report` |

`dast` covers the travel bot only, not the lab agent. Image tags are not pinned yet; pin them to digests
before relying on the results.

Run the local rules: `semgrep scan --config security/semgrep`
