# 0009: A queue and stateless workers for the travel bot

**Status:** accepted

**Context.** The travel bot ran as one pod. It kept the order of a session's messages inside the process, so a
second pod could have run two messages of one session at once. Model calls are slow and the pod mostly waits, so
CPU usage says little about the load.

**Decision.** An optional queue mode. The API queues the message in Valkey (BullMQ) and waits for the answer.
Workers take the jobs, lock the session with a Postgres advisory lock and keep the state in Postgres. KEDA scales
the workers on the number of waiting plus active messages, down to zero. Logs are JSON lines that Fluent Bit ships to VictoriaLogs.

Valkey instead of Redis because of its BSD license. KEDA instead of an HPA on CPU because it can see the queue and
can scale to zero. No Karpenter: it adds cloud machines, and kind has none. No model server such as vLLM: the bot
calls a hosted model or uses keyword rules, and there is no GPU here.

**Consequences.**
- More parts to run: Valkey, KEDA and a second deployment. For the load of this demo one pod would be enough.
- The first message after a quiet time waits for a worker to start.
- The queue is one pod without a disk. A restart loses the waiting messages, and the customer gets an error.
- The session lock holds one database connection per running turn.
