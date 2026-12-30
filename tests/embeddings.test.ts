import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPipeline = vi.fn();

vi.mock("@huggingface/transformers", () => ({
  pipeline: mockPipeline,
}));

describe("embeddings", () => {
  beforeEach(() => {
    vi.resetModules();
    mockPipeline.mockReset();
    delete process.env.ABYSS_EMBEDDING_REVISION;
    delete process.env.ABYSS_OFFLINE_MODELS;
  });

  describe("initEmbeddings", () => {
    it("should call pipeline with correct model and pinned options", async () => {
      const fakeExtractor = vi.fn();
      mockPipeline.mockResolvedValue(fakeExtractor);

      const { initEmbeddings, DEFAULT_MODEL_REVISION } = await import("../src/embeddings.js");
      await initEmbeddings();

      expect(mockPipeline).toHaveBeenCalledWith(
        "feature-extraction",
        "Alibaba-NLP/gte-modernbert-base",
        {
          dtype: "fp32",
          revision: DEFAULT_MODEL_REVISION,
          local_files_only: false,
        }
      );
    });

    it("should honor ABYSS_EMBEDDING_REVISION and ABYSS_OFFLINE_MODELS env vars", async () => {
      process.env.ABYSS_EMBEDDING_REVISION = "custom-rev";
      process.env.ABYSS_OFFLINE_MODELS = "1";
      mockPipeline.mockResolvedValue(vi.fn());

      const { initEmbeddings } = await import("../src/embeddings.js");
      await initEmbeddings();

      expect(mockPipeline).toHaveBeenCalledWith(
        "feature-extraction",
        "Alibaba-NLP/gte-modernbert-base",
        {
          dtype: "fp32",
          revision: "custom-rev",
          local_files_only: true,
        }
      );
    });

    it("should only initialize once when called multiple times", async () => {
      const fakeExtractor = vi.fn();
      mockPipeline.mockResolvedValue(fakeExtractor);

      const { initEmbeddings } = await import("../src/embeddings.js");
      await initEmbeddings();
      await initEmbeddings();

      expect(mockPipeline).toHaveBeenCalledTimes(1);
    });
  });

  describe("generateEmbedding", () => {
    it("should throw if pipeline is not initialized", async () => {
      const { generateEmbedding } = await import("../src/embeddings.js");
      await expect(generateEmbedding("hello")).rejects.toThrow(
        "Embedding pipeline not initialized"
      );
    });

    it("should return array from tensor.data (Float32Array path)", async () => {
      const fakeData = new Float32Array(768).fill(0.5);
      const fakeExtractor = vi.fn().mockResolvedValue({ data: fakeData });
      mockPipeline.mockResolvedValue(fakeExtractor);

      const { initEmbeddings, generateEmbedding } = await import("../src/embeddings.js");
      await initEmbeddings();

      const result = await generateEmbedding({ title: "test" });
      expect(result).toHaveLength(768);
      expect(result[0]).toBe(0.5);
      expect(fakeExtractor).toHaveBeenCalledWith(
        '{"title":"test"}',
        { pooling: "cls", normalize: true }
      );
    });

    it("should return array from tensor.tolist path", async () => {
      const fakeVector = Array.from({ length: 768 }, () => 0.1);
      const fakeExtractor = vi.fn().mockResolvedValue({
        tolist: () => [fakeVector],
      });
      mockPipeline.mockResolvedValue(fakeExtractor);

      const { initEmbeddings, generateEmbedding } = await import("../src/embeddings.js");
      await initEmbeddings();

      const result = await generateEmbedding("raw text");
      expect(result).toHaveLength(768);
      expect(result[0]).toBeCloseTo(0.1);
      expect(fakeExtractor).toHaveBeenCalledWith(
        "raw text",
        { pooling: "cls", normalize: true }
      );
    });

    it("should stringify object payloads", async () => {
      const fakeData = new Float32Array(768).fill(0);
      const fakeExtractor = vi.fn().mockResolvedValue({ data: fakeData });
      mockPipeline.mockResolvedValue(fakeExtractor);

      const { initEmbeddings, generateEmbedding } = await import("../src/embeddings.js");
      await initEmbeddings();

      await generateEmbedding({ a: 1, b: [2, 3] });
      expect(fakeExtractor).toHaveBeenCalledWith(
        '{"a":1,"b":[2,3]}',
        { pooling: "cls", normalize: true }
      );
    });

    it("should truncate inputs exceeding MAX_EMBEDDING_INPUT_CHARS", async () => {
      const fakeData = new Float32Array(768).fill(0);
      const fakeExtractor = vi.fn().mockResolvedValue({ data: fakeData });
      mockPipeline.mockResolvedValue(fakeExtractor);

      const { initEmbeddings, generateEmbedding, MAX_EMBEDDING_INPUT_CHARS } = await import("../src/embeddings.js");
      await initEmbeddings();

      await generateEmbedding("z".repeat(MAX_EMBEDDING_INPUT_CHARS + 500));
      const [passedText] = fakeExtractor.mock.calls[0] as [string];
      expect(passedText).toHaveLength(MAX_EMBEDDING_INPUT_CHARS);
    });

    it("should throw on unexpected output format", async () => {
      const fakeExtractor = vi.fn().mockResolvedValue({});
      mockPipeline.mockResolvedValue(fakeExtractor);

      const { initEmbeddings, generateEmbedding } = await import("../src/embeddings.js");
      await initEmbeddings();

      await expect(generateEmbedding("test")).rejects.toThrow(
        "Unexpected embedding output format"
      );
    });
  });
});
