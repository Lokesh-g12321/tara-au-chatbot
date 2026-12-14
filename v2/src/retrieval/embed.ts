// Multilingual sentence embeddings, computed locally (no text leaves the machine).
// multilingual-e5-small: 384 dims, ~100 languages incl. Hindi, Bengali, Tamil, Telugu, Marathi, Gujarati, Kannada, Malayalam.
// e5 expects "query: " / "passage: " prefixes.
import { config } from '../config.ts';

type Extractor = (texts: string[], opts: { pooling: 'mean'; normalize: boolean }) => Promise<{ data: Float32Array; dims: number[] }>;
let extractor: Promise<Extractor> | null = null;

async function load(): Promise<Extractor> {
  const { pipeline, env } = await import('@huggingface/transformers');
  env.allowRemoteModels = true; // first run downloads the model once into the local cache
  return (await pipeline('feature-extraction', config.EMBED_MODEL, { dtype: 'q8' })) as unknown as Extractor;
}

export async function embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]> {
  extractor ??= load();
  const fx = await extractor;
  const out = await fx(texts.map((t) => `${kind}: ${t.slice(0, 1500)}`), { pooling: 'mean', normalize: true });
  const dim = out.dims[out.dims.length - 1];
  return texts.map((_, i) => out.data.slice(i * dim, (i + 1) * dim));
}

export const warmEmbedder = () => embed(['warm up'], 'query').then(() => true);
