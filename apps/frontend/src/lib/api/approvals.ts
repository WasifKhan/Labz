import type {
  ApprovalDecisionRequest,
  ApprovalDecisionResponse,
  ApprovalsListResponse,
} from "@labz/contracts";

import { request } from "./_client";

export const approvals = {
  list: () => request<ApprovalsListResponse>("/api/approvals"),
  pending: () => request<ApprovalsListResponse>("/api/approvals/pending"),
  decide: (id: string, body: ApprovalDecisionRequest) =>
    request<ApprovalDecisionResponse>(
      `/api/approvals/${encodeURIComponent(id)}/decision`,
      { method: "POST", body: JSON.stringify(body) },
    ),
};
