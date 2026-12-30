import { pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";

export const DEFAULT_MODEL_REVISION = "e7f32e3c00f91d699e8c43b53106206bcc72bb22";
export const MAX_EMBEDDING_INPUT_CHARS = 32_768;

let extractor: FeatureExtractionPipeline | null = null;

export async function initEmbeddings(): Promise<void> {
  if (extractor) return;
  console.log("Loading embedding model (Alibaba-NLP/gte-modernbert-base)...");
  extractor = await pipeline("feature-extraction", "Alibaba-NLP/gte-modernbert-base", {
    dtype: "fp32",
    revision: process.env.ABYSS_EMBEDDING_REVISION ?? DEFAULT_MODEL_REVISION,
    local_files_only: process.env.ABYSS_OFFLINE_MODELS === "1",
  }) as unknown as FeatureExtractionPipeline;
  console.log("Embedding model loaded.");
}

export async function generateEmbedding(payload: unknown): Promise<number[]> {
  if (!extractor) {
    throw new Error("Embedding pipeline not initialized. Call initEmbeddings() first.");
  }

  const rawText = typeof payload === "string" ? payload : JSON.stringify(payload);
  const text = rawText.length > MAX_EMBEDDING_INPUT_CHARS ? rawText.slice(0, MAX_EMBEDDING_INPUT_CHARS) : rawText;
  const output = await extractor(text, { pooling: "cls", normalize: true });
  const raw: unknown = output;
  const tensor = raw as { data?: ArrayLike<number>; tolist?: () => number[][] };
  if (tensor.data) {
    return Array.from(tensor.data);
  }
  if (tensor.tolist) {
    return tensor.tolist()[0]!;
  }
  throw new Error("Unexpected embedding output format.");
}
