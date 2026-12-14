// Prometheus metrics at GET /metrics (scraped by Prometheus / Grafana Agent / Datadog). No dependency: text exposition format.
type Labels = Record<string, string>;
const counters = new Map<string, number>();
const hist = new Map<string, number[]>();
const key = (name: string, l: Labels = {}) => name + (Object.keys(l).length ? '{' + Object.entries(l).map(([k, v]) => `${k}="${v.replace(/"/g, '')}"`).join(',') + '}' : '');

export const inc = (name: string, l?: Labels, n = 1) => counters.set(key(name, l), (counters.get(key(name, l)) || 0) + n);
export function observe(name: string, ms: number, l?: Labels) {
  const k = key(name, l); const a = hist.get(k) || []; a.push(ms); if (a.length > 1000) a.shift(); hist.set(k, a);
}

export function render(): string {
  const out: string[] = [];
  for (const [k, v] of counters) out.push(`${k} ${v}`);
  for (const [k, a] of hist) {
    const s = [...a].sort((x, y) => x - y), p = (f: number) => s[Math.min(s.length - 1, Math.floor(f * s.length))] ?? 0;
    const [name, rest = ''] = k.split('{');
    const lab = (q: string) => `${name}{${rest ? rest.slice(0, -1) + ',' : ''}quantile="${q}"}`;
    out.push(`${lab('0.5')} ${p(0.5)}`, `${lab('0.95')} ${p(0.95)}`, `${name}_count${rest ? '{' + rest : ''} ${a.length}`);
  }
  return out.join('\n') + '\n';
}
