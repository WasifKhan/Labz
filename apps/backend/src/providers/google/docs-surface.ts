import { OAuthUpstreamError } from "./oauth-client.js";
import {
  DOCS_BASE,
  type SurfaceClientDeps,
  getJson,
  sendJson,
} from "./_http.js";

/**
 * Docs surface client. See providers/google/surfaces.ts for the
 * ADR-0004 / ADR-0009 preamble.
 */

/**
 * `documents.batchUpdate` request shape — opaque to this client. The
 * service layer builds the request from a validated diff payload; the
 * surface client passes it through. See ADR-0009 §5: only structural
 * summary + content hash is logged, never diff text.
 */
export interface DocsBatchUpdateRequest {
  requests: Array<Record<string, unknown>>;
  writeControl?: Record<string, unknown>;
}

export interface DocsBatchUpdateResponse {
  documentId: string;
  replies: Array<Record<string, unknown>>;
}

interface DocsApiDocument {
  documentId?: string;
  title?: string;
  revisionId?: string;
  body?: { content?: Array<Record<string, unknown>> };
}

export class DocsClient {
  private readonly fetchImpl: typeof fetch;
  constructor(deps: SurfaceClientDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  /**
   * Read a document — needed at prepare time so the service layer
   * can render the structural summary that the approval card shows
   * and that the audit-log discipline (ADR-0009 §5) records.
   */
  async getDocument(
    accessToken: string,
    documentId: string,
  ): Promise<{
    documentId: string;
    title: string;
    revisionId: string | null;
    body: { content: Array<Record<string, unknown>> } | null;
  } | null> {
    try {
      const doc = await getJson<DocsApiDocument>(
        `${DOCS_BASE}/documents/${encodeURIComponent(documentId)}`,
        accessToken,
        this.fetchImpl,
      );
      return {
        documentId: doc.documentId ?? documentId,
        title: doc.title ?? "(untitled)",
        revisionId: doc.revisionId ?? null,
        body: doc.body ? { content: doc.body.content ?? [] } : null,
      };
    } catch (err) {
      if (err instanceof OAuthUpstreamError && err.status === 404) return null;
      throw err;
    }
  }

  async modifyDocument(
    accessToken: string,
    documentId: string,
    request: DocsBatchUpdateRequest,
  ): Promise<DocsBatchUpdateResponse> {
    const body = await sendJson<DocsBatchUpdateRequest, { documentId?: string; replies?: Array<Record<string, unknown>> }>(
      `${DOCS_BASE}/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      "POST",
      accessToken,
      request,
      this.fetchImpl,
    );
    return {
      documentId: body?.documentId ?? documentId,
      replies: body?.replies ?? [],
    };
  }
}
