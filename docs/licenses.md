# Licenses

[Back to the README](../README.md)

Everything the project ships or deploys is open source. Direct dependencies and services are MIT or Apache-2.0, with these exceptions that you should know about:

| Component | License | Why |
|---|---|---|
| Grafana | AGPL-3.0 | dashboard of the travel bot only; the unchanged upstream image, nothing links against it |
| PostgreSQL | PostgreSQL License | permissive; required by Langfuse and Apache AGE |
| Valkey | BSD-3-Clause | Redis 7.4+ is no longer permissively licensed; Langfuse needs a Redis-compatible store |
| Transitive npm packages | MIT, Apache-2.0, ISC, BSD-2/3-Clause | `pnpm licenses:check` fails on anything else |
| DeepEval sidecar (Python) | Apache-2.0 (DeepEval), MIT (FastAPI), BSD-3-Clause (Uvicorn, httpx) | Python dependencies of the sidecar only |
| LiteLLM container | MIT | the image also contains an unused `enterprise/` folder with its own license |
| Training chain (`training/`) | Apache-2.0 (Label Studio, MLflow, Transformers, PEFT, SmolLM2), BSD-3-Clause (PyTorch) | optional, Python only, not part of the app image |

Graph database: Neo4j Community is GPLv3, so the project uses **Apache AGE** (Apache-2.0, openCypher inside PostgreSQL). Langfuse needs S3-compatible blob storage; the project uses **SeaweedFS** (Apache-2.0) instead of MinIO.
