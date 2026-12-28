/** Writes numbers into an existing MLflow run, so training and evaluation end up in one place. */
export class MlflowClient {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async logMetrics(runId: string, metrics: Record<string, number>): Promise<void> {
    const timestamp = Date.now();
    const response = await this.fetchFn(
      new URL("api/2.0/mlflow/runs/log-batch", this.withSlash()),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          run_id: runId,
          metrics: Object.entries(metrics).map(([key, value]) => ({
            key,
            value,
            timestamp,
            step: 0,
          })),
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok) {
      throw new Error(`MLflow log-batch failed: HTTP ${response.status}`);
    }
  }

  private withSlash(): string {
    return this.baseUrl.endsWith("/") ? this.baseUrl : `${this.baseUrl}/`;
  }
}
