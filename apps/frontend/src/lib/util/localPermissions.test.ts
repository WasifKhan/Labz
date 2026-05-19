// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  initializeAppPermissionPolicy,
  isLocalDevelopmentOrigin,
} from "./localPermissions";

describe("local development permission policy", () => {
  it("detects localhost and loopback origins as local development", () => {
    expect(isLocalDevelopmentOrigin(new URL("http://localhost:5173"))).toBe(true);
    expect(isLocalDevelopmentOrigin(new URL("http://127.0.0.1:5173"))).toBe(true);
    expect(isLocalDevelopmentOrigin(new URL("http://127.12.34.56:5173"))).toBe(true);
    expect(isLocalDevelopmentOrigin(new URL("http://labz.localhost:5173"))).toBe(true);
  });

  it("does not treat deployed origins as local development", () => {
    expect(isLocalDevelopmentOrigin(new URL("https://labz.ai"))).toBe(false);
    expect(isLocalDevelopmentOrigin(new URL("https://labz.vercel.app"))).toBe(false);
  });

  it("grants voice permissions by default only on local development origins", () => {
    const local = initializeAppPermissionPolicy(new URL("http://localhost:5173"));
    expect(local.localDevelopment).toBe(true);
    expect(local.permissions["voice.audio"]).toBe("granted");
    expect(local.permissions["voice.input"]).toBe("granted");

    const production = initializeAppPermissionPolicy(new URL("https://labz.ai"));
    expect(production.localDevelopment).toBe(false);
    expect(production.permissions["voice.audio"]).toBe("pending");
    expect(production.permissions["voice.input"]).toBe("pending");
  });
});
