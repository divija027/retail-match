export type Generation = {
  task: string; model: string; input: string; output: string | null; status: number; latencyMs: number;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};
export type Trace = {
  id: string;
  generation(generation: Generation): void;
  capture(event: string, properties: Record<string, unknown>): void;
  flush(): Promise<void>;
};

// One trace per comparison: LLM calls become PostHog $ai_generation events, plus one comparison_completed event.
// Sent in a single batch after the response (route.ts calls flush inside after()).
export function createTrace(): Trace {
  const id = crypto.randomUUID();
  const batch: { event: string; properties: Record<string, unknown>; timestamp: string }[] = [];
  const push = (event: string, properties: Record<string, unknown>) => batch.push({
    event, timestamp: new Date().toISOString(),
    properties: { distinct_id: "retail-match", $process_person_profile: false, $ai_trace_id: id, ...properties },
  });
  return {
    id,
    generation: g => push("$ai_generation", {
      $ai_provider: "sarvam", $ai_model: g.model, $ai_span_name: g.task, $ai_http_status: g.status, $ai_latency: g.latencyMs / 1000,
      $ai_is_error: !g.output, $ai_input_tokens: g.usage?.prompt_tokens, $ai_output_tokens: g.usage?.completion_tokens,
      $ai_input: [{ role: "user", content: g.input.slice(0, 4000) }],
      $ai_output_choices: g.output ? [{ role: "assistant", content: g.output.slice(0, 4000) }] : [],
    }),
    capture: (event, properties) => {
      push(event, properties);
      console.log(JSON.stringify({ event, trace: id, ...properties }));
    },
    async flush() {
      const key = process.env.POSTHOG_KEY;
      if (!key || !batch.length) return;
      await fetch((process.env.POSTHOG_HOST || "https://us.i.posthog.com") + "/batch/", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: key, historical_migration: false, batch: batch.splice(0) }),
      }).catch(() => {});
    },
  };
}

export const noTrace: Trace = { id: "none", generation() {}, capture() {}, async flush() {} };
