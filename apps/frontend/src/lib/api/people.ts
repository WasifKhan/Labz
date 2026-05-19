import type { PeopleListResponse } from "@labz/contracts";

import { request } from "./_client";

export const people = {
  list: () => request<PeopleListResponse>("/api/people"),
};
