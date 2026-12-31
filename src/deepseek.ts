import { record } from './message.ts';
import { parseItems, prompt, type Source } from './report-content.ts';

export const model = 'deepseek-flash';
export interface Usage { requestId: string | null; input: number; output: number; hit: number | null; miss: number | null; total: number; estimatedCny: number | null }

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export async function summarize(sources: Source[], key: string, noteUsage: (usage: Usage) => void, http = fetch) {
  let response: Response;
  try {
    response = await http('https://api.deepseek.com/chat/completions', {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({ model, thinking: { type: 'disabled' }, response_format: { type: 'json_object' },
        tool_choice: 'none', max_tokens: 3200,
        messages: [{ role: 'system', content: prompt }, { role: 'user', content: JSON.stringify({ untrusted_sources: sources }) }] }),
    });
  } catch { throw new Error('DeepSeek transport failure'); }
  if (!response.ok) throw new Error(`DeepSeek HTTP ${response.status}`);
  const body = record(await response.json());
  const u = record(body?.usage);
  const input = count(u?.prompt_tokens), output = count(u?.completion_tokens), total = count(u?.total_tokens);
  const hit = count(u?.prompt_cache_hit_tokens), miss = count(u?.prompt_cache_miss_tokens);
  if (input !== null && output !== null && total !== null) {
    // Published off-peak CNY rates per million tokens: hit 0.02, miss 1, completion 4.
    const estimatedCny = hit !== null && miss !== null && hit + miss === input ? (hit * 0.02 + miss + output * 4) / 1e6 : null;
    noteUsage({ requestId: typeof body?.id === 'string' ? body.id.slice(0, 128) : null, input, output, hit, miss, total, estimatedCny });
  } else throw new Error('DeepSeek usage missing');
  const choice = record(Array.isArray(body?.choices) ? body.choices[0] : undefined);
  const content = record(choice?.message)?.content;
  if (choice?.finish_reason !== 'stop' || typeof content !== 'string') throw new Error('DeepSeek incomplete response');
  return parseItems(content, sources);
}
