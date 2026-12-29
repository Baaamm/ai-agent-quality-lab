/**
 * Minimal Prometheus text exposition, without a dependency.
 * Counters and one latency histogram are enough for the demo cluster; the
 * rich traces and scores go to Langfuse.
 */

const BUCKETS_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

interface Histogram {
  buckets: number[];
  sum: number;
  count: number;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function labelKey(labels: Record<string, string>): string {
  return Object.entries(labels)
    .sort(([first], [second]) => first.localeCompare(second))
    .map(([label, value]) => `${label}="${escapeLabel(value)}"`)
    .join(",");
}

export class Metrics {
  private readonly requests = new Map<string, number>();
  private readonly latency = new Map<string, Histogram>();
  private readonly gauges = new Map<string, () => number>();

  /** Route must be the route pattern (such as /ask), never the raw URL, to keep cardinality low. */
  observeRequest(route: string, method: string, status: number, seconds: number): void {
    const counterKey = labelKey({ method, route, status: String(status) });
    this.requests.set(counterKey, (this.requests.get(counterKey) ?? 0) + 1);

    const histKey = labelKey({ method, route });
    let hist = this.latency.get(histKey);
    if (!hist) {
      hist = { buckets: BUCKETS_SECONDS.map(() => 0), sum: 0, count: 0 };
      this.latency.set(histKey, hist);
    }
    BUCKETS_SECONDS.forEach((bound, i) => {
      if (seconds <= bound) {
        hist.buckets[i] = (hist.buckets[i] ?? 0) + 1;
      }
    });
    hist.sum += seconds;
    hist.count += 1;
  }

  gauge(name: string, read: () => number): void {
    this.gauges.set(name, read);
  }

  render(): string {
    const lines: string[] = [];
    lines.push(
      "# HELP ai_agent_quality_lab_http_requests_total HTTP requests by route and status.",
    );
    lines.push("# TYPE ai_agent_quality_lab_http_requests_total counter");
    for (const [key, value] of [...this.requests].sort()) {
      lines.push(`ai_agent_quality_lab_http_requests_total{${key}} ${value}`);
    }
    lines.push("# HELP ai_agent_quality_lab_http_request_duration_seconds Request latency.");
    lines.push("# TYPE ai_agent_quality_lab_http_request_duration_seconds histogram");
    for (const [key, hist] of [...this.latency].sort()) {
      BUCKETS_SECONDS.forEach((bound, i) => {
        lines.push(
          `ai_agent_quality_lab_http_request_duration_seconds_bucket{${key},le="${bound}"} ${hist.buckets[i] ?? 0}`,
        );
      });
      lines.push(
        `ai_agent_quality_lab_http_request_duration_seconds_bucket{${key},le="+Inf"} ${hist.count}`,
      );
      lines.push(`ai_agent_quality_lab_http_request_duration_seconds_sum{${key}} ${hist.sum}`);
      lines.push(`ai_agent_quality_lab_http_request_duration_seconds_count{${key}} ${hist.count}`);
    }
    for (const [name, read] of [...this.gauges].sort()) {
      lines.push(`# TYPE ${name} gauge`);
      lines.push(`${name} ${read()}`);
    }
    return `${lines.join("\n")}\n`;
  }
}
