export type AppPermissionName = "voice.audio" | "voice.input";

export type AppPermissionGrant = "granted" | "pending";

export interface AppPermissionPolicy {
  readonly localDevelopment: boolean;
  readonly origin: string;
  readonly permissions: Record<AppPermissionName, AppPermissionGrant>;
}

let loggedPolicy = false;

export function isLocalDevelopmentOrigin(loc: Location | URL | null = currentLocation()): boolean {
  if (!loc) return false;
  const host = loc.hostname.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

export function initializeAppPermissionPolicy(
  loc: Location | URL | null = currentLocation(),
): AppPermissionPolicy {
  const localDevelopment = isLocalDevelopmentOrigin(loc);
  const origin = loc?.origin ?? "unknown";
  const grant: AppPermissionGrant = localDevelopment ? "granted" : "pending";
  const policy: AppPermissionPolicy = {
    localDevelopment,
    origin,
    permissions: {
      "voice.audio": grant,
      "voice.input": grant,
    },
  };

  if (!loggedPolicy) {
    loggedPolicy = true;
    logPermissionPolicy(policy);
  }

  return policy;
}

export function appPermissionState(name: AppPermissionName): AppPermissionGrant {
  return initializeAppPermissionPolicy().permissions[name];
}

export function __resetLocalPermissionLogsForTests(): void {
  loggedPolicy = false;
}

function currentLocation(): Location | null {
  if (typeof window === "undefined") return null;
  return window.location;
}

function logPermissionPolicy(policy: AppPermissionPolicy): void {
  const payload = {
    origin: policy.origin,
    localDevelopment: policy.localDevelopment,
    voiceAudio: policy.permissions["voice.audio"],
    voiceInput: policy.permissions["voice.input"],
  };
  if (policy.localDevelopment) {
    console.info("[labz:permissions] Local development origin detected; app-level permissions default to granted.", payload);
  } else {
    console.info("[labz:permissions] Production/non-local origin detected; preserving normal permission flow.", payload);
  }
}
