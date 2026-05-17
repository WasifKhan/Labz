import type { PeopleListResponse } from "@waz/contracts";

import { request } from "./_client";

export const people = {
  list: () => request<PeopleListResponse>("/api/people"),
};
