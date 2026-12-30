import { vi } from "vitest";

export interface MockClient {
  query: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
}

export interface MockPool {
  query: ReturnType<typeof vi.fn>;
  connect: ReturnType<typeof vi.fn>;
}

export function createMockClient(): MockClient {
  return {
    query: vi.fn().mockResolvedValue({ rows: [] }),
    release: vi.fn(),
  };
}

export function createMockPool(client: MockClient): MockPool {
  return {
    query: vi.fn().mockResolvedValue({ rows: [] }),
    connect: vi.fn().mockResolvedValue(client),
  };
}

export const FAKE_EMBEDDING = Array.from({ length: 768 }, (_, i) => i * 0.001);

export const FAKE_UUID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
export const FAKE_UUID_2 = "11111111-2222-3333-4444-555555555555";
