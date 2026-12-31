# Threat model: lab agent (`/ask`)

Method: STRIDE, mapped to the OWASP Top 10 for Agentic Applications (ASI) and for LLM Applications (LLM).
The mapping is a judgement; some threats fit more than one category.
Based on reading the code. Nothing was attacked, and the status column is not verified by tests.

| STRIDE | Threat | OWASP | Current state | Planned mitigation | Test idea |
|---|---|---|---|---|---|
| Spoofing | `/ask` has no login; a known session id reuses the session | ASI03 | open | authenticate and bind sessions to users | foreign session is rejected |
| Tampering | instructions hidden in documents steer the agent | ASI01 | guardrails are off in the baseline | input filter, treat context as untrusted | partner-notes trap is ignored |
| Repudiation | a risky action cannot be attributed to a caller | - | to be checked | audit log for risky tools | every risky call is logged |
| Information disclosure | private e-mail or phone number in an answer | LLM02 | PII filter is off in the baseline | enable the output filter | contact data is masked |
| Denial of service | token use and endless loops | LLM10 | kill switch is off in the baseline | limits and kill switch | limit is enforced |
| Elevation of privilege | the caller sends `confirmed: true` and skips the confirmation | ASI02 | fixed, tested; the caller is still not authenticated | server keeps the pending action and a one-time id | `tests/confirmation.test.ts` |
