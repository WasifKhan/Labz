import type {
  AuthLoginUrlResponse,
  AuthLogoutResponse,
  AuthSessionResponse,
} from "@waz/contracts";

import { request } from "./_client";

export const auth = {
  session: () => request<AuthSessionResponse>("/api/auth/session"),
  loginUrl: () => request<AuthLoginUrlResponse>("/api/auth/login"),
  logout: () =>
    request<AuthLogoutResponse>("/api/auth/logout", { method: "POST" }),
};
