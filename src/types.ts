export interface EntityRow {
  id: string;
  payload: Record<string, unknown>;
  embedding: number[] | null;
  is_deleted: boolean;
}

export interface LedgerRow {
  id: number;
  entity_id: string;
  action: "CREATE" | "UPDATE" | "DELETE";
  previous_payload: Record<string, unknown> | null;
  timestamp: string;
}

export interface CreateEntityRequest {
  payload: Record<string, unknown>;
}

export interface CreateEntityResponse {
  id: string;
  payload: Record<string, unknown>;
}

export interface UpdateEntityRequest {
  payload: Record<string, unknown>;
}

export interface ExactSearchRequest {
  criteria?: Record<string, unknown>;
  text?: string;
  limit?: number;
}

export interface SemanticSearchRequest {
  query: string;
  limit?: number;
}

export interface SearchResult {
  id: string;
  payload: Record<string, unknown>;
  distance?: number;
}

export interface LedgerResponse {
  id: number;
  entity_id: string;
  action: string;
  previous_payload: Record<string, unknown> | null;
  timestamp: string;
}

export interface RevertResponse {
  message: string;
  entity_id: string;
}

export interface ErrorResponse {
  error: string;
}

export interface CacheClearResponse {
  message: string;
  deleted: number;
}

export interface CacheStatsResponse {
  embeddings: {
    description: string;
  };
  responses: {
    size: number;
    ttlHours: number;
    description: string;
  };
}
