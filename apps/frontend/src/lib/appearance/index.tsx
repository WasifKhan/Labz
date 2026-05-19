import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type AppThemeMode = "dark" | "light";
export type LabzBallThemeId = "cyan" | "violet" | "amber" | "emerald";

export interface LabzBallTheme {
  id: LabzBallThemeId;
  label: string;
  dark: LabzBallVisualTokens;
  light: LabzBallVisualTokens;
}

export interface LabzBallVisualTokens {
  core: string;
  coreDeep: string;
  coreSoft: string;
  face: string;
  ring: string;
  ring2: string;
  shard: string;
  shard2: string;
  glow: string;
  glow2: string;
  shadow: string;
}

interface AppearanceContextValue {
  mode: AppThemeMode;
  setMode: (mode: AppThemeMode) => void;
  toggleMode: () => void;
  labzBallTheme: LabzBallThemeId;
  setLabzBallTheme: (theme: LabzBallThemeId) => void;
  orbitSpeed: number;
  setOrbitSpeed: (speed: number) => void;
}

const STORAGE_KEY = "labz.appearance.v1";
const DEFAULT_MODE: AppThemeMode = "dark";
const DEFAULT_LABZBALL_THEME: LabzBallThemeId = "cyan";
const DEFAULT_ORBIT_SPEED = 1;
export const ORBIT_SPEED_MIN = 0.55;
export const ORBIT_SPEED_MAX = 1.85;
export const ORBIT_SPEED_STEP = 0.05;

export const LABZBALL_THEMES: LabzBallTheme[] = [
  {
    id: "cyan",
    label: "Cyan",
    dark: {
      core: "#23f3ff",
      coreDeep: "#022f44",
      coreSoft: "#9dfcff",
      face: "#50f5ff",
      ring: "#02e7ff",
      ring2: "#2587ff",
      shard: "#54fbff",
      shard2: "#1c73ff",
      glow: "rgba(2, 231, 255, 0.72)",
      glow2: "rgba(37, 135, 255, 0.42)",
      shadow: "rgba(0, 10, 18, 0.96)",
    },
    light: {
      core: "#42ecff",
      coreDeep: "#037292",
      coreSoft: "#e5ffff",
      face: "#55f7ff",
      ring: "#62f2ff",
      ring2: "#93b9ff",
      shard: "#7bfaff",
      shard2: "#89abff",
      glow: "rgba(66, 236, 255, 0.44)",
      glow2: "rgba(147, 185, 255, 0.25)",
      shadow: "rgba(0, 86, 112, 0.9)",
    },
  },
  {
    id: "violet",
    label: "Violet",
    dark: {
      core: "#f142ff",
      coreDeep: "#160a4d",
      coreSoft: "#ffc2ff",
      face: "#8b7cff",
      ring: "#ef43ff",
      ring2: "#414cff",
      shard: "#ff5cff",
      shard2: "#6a66ff",
      glow: "rgba(239, 67, 255, 0.70)",
      glow2: "rgba(65, 76, 255, 0.46)",
      shadow: "rgba(9, 5, 21, 0.96)",
    },
    light: {
      core: "#d79aff",
      coreDeep: "#5d3edb",
      coreSoft: "#fff3ff",
      face: "#ffffff",
      ring: "#dba8ff",
      ring2: "#9dc7ff",
      shard: "#e9bdff",
      shard2: "#9fcaff",
      glow: "rgba(216, 168, 255, 0.40)",
      glow2: "rgba(157, 199, 255, 0.24)",
      shadow: "rgba(66, 42, 170, 0.9)",
    },
  },
  {
    id: "amber",
    label: "Amber",
    dark: {
      core: "#ffb21e",
      coreDeep: "#2b1400",
      coreSoft: "#ffe5a8",
      face: "#ffd873",
      ring: "#ffad1f",
      ring2: "#ffdf72",
      shard: "#ffc452",
      shard2: "#ffe58d",
      glow: "rgba(255, 173, 31, 0.70)",
      glow2: "rgba(255, 223, 114, 0.35)",
      shadow: "rgba(15, 9, 0, 0.96)",
    },
    light: {
      core: "#f2a62a",
      coreDeep: "#a15d0c",
      coreSoft: "#fff5da",
      face: "#fff9e6",
      ring: "#ffc566",
      ring2: "#f2a62a",
      shard: "#ffd58b",
      shard2: "#f4b65d",
      glow: "rgba(255, 197, 102, 0.36)",
      glow2: "rgba(242, 166, 42, 0.20)",
      shadow: "rgba(169, 96, 15, 0.84)",
    },
  },
  {
    id: "emerald",
    label: "Emerald",
    dark: {
      core: "#47f7b4",
      coreDeep: "#022b21",
      coreSoft: "#d5ffe9",
      face: "#6bffd0",
      ring: "#38f2ae",
      ring2: "#21d7ff",
      shard: "#70ffd1",
      shard2: "#32d5ff",
      glow: "rgba(56, 242, 174, 0.62)",
      glow2: "rgba(33, 215, 255, 0.34)",
      shadow: "rgba(0, 14, 9, 0.96)",
    },
    light: {
      core: "#65e8b0",
      coreDeep: "#13856f",
      coreSoft: "#effff8",
      face: "#43f4d9",
      ring: "#76eec1",
      ring2: "#6eefff",
      shard: "#8bf2c9",
      shard2: "#70eaff",
      glow: "rgba(101, 232, 176, 0.35)",
      glow2: "rgba(112, 234, 255, 0.22)",
      shadow: "rgba(0, 108, 86, 0.88)",
    },
  },
];

const AppearanceContext = createContext<AppearanceContextValue | null>(null);

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const initial = useMemo(readStoredAppearance, []);
  const [mode, setModeState] = useState<AppThemeMode>(initial.mode);
  const [labzBallTheme, setLabzBallThemeState] = useState<LabzBallThemeId>(
    initial.labzBallTheme,
  );
  const [orbitSpeed, setOrbitSpeedState] = useState(initial.orbitSpeed);

  useEffect(() => {
    applyAppearance(mode, labzBallTheme, orbitSpeed);
    writeStoredAppearance({ mode, labzBallTheme, orbitSpeed });
  }, [mode, labzBallTheme, orbitSpeed]);

  const setMode = useCallback((next: AppThemeMode) => {
    setModeState(isAppThemeMode(next) ? next : DEFAULT_MODE);
  }, []);

  const toggleMode = useCallback(() => {
    setModeState((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const setLabzBallTheme = useCallback((next: LabzBallThemeId) => {
    setLabzBallThemeState(isLabzBallThemeId(next) ? next : DEFAULT_LABZBALL_THEME);
  }, []);

  const setOrbitSpeed = useCallback((next: number) => {
    setOrbitSpeedState(clampOrbitSpeed(next));
  }, []);

  const value = useMemo<AppearanceContextValue>(
    () => ({
      mode,
      setMode,
      toggleMode,
      labzBallTheme,
      setLabzBallTheme,
      orbitSpeed,
      setOrbitSpeed,
    }),
    [mode, setMode, toggleMode, labzBallTheme, setLabzBallTheme, orbitSpeed, setOrbitSpeed],
  );

  return (
    <AppearanceContext.Provider value={value}>
      {children}
    </AppearanceContext.Provider>
  );
}

export function useAppearance(): AppearanceContextValue {
  const ctx = useContext(AppearanceContext);
  if (!ctx) {
    throw new Error("useAppearance must be called inside <AppearanceProvider>.");
  }
  return ctx;
}

function applyAppearance(
  mode: AppThemeMode,
  labzBallTheme: LabzBallThemeId,
  orbitSpeed: number,
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const tokens = themeById(labzBallTheme)[mode];

  root.dataset.appTheme = mode;
  root.dataset.labzballTheme = labzBallTheme;
  root.style.colorScheme = mode;
  root.style.setProperty("--labzball-core", tokens.core);
  root.style.setProperty("--labzball-core-deep", tokens.coreDeep);
  root.style.setProperty("--labzball-core-soft", tokens.coreSoft);
  root.style.setProperty("--labzball-face", tokens.face);
  root.style.setProperty("--labzball-ring", tokens.ring);
  root.style.setProperty("--labzball-ring-2", tokens.ring2);
  root.style.setProperty("--labzball-shard", tokens.shard);
  root.style.setProperty("--labzball-shard-2", tokens.shard2);
  root.style.setProperty("--labzball-glow", tokens.glow);
  root.style.setProperty("--labzball-glow-2", tokens.glow2);
  root.style.setProperty("--labzball-shadow", tokens.shadow);
  root.style.setProperty("--labzball-orbit-speed", String(orbitSpeed));
  root.style.setProperty("--labzball-orbit-scale", String(1 / orbitSpeed));
}

function readStoredAppearance(): {
  mode: AppThemeMode;
  labzBallTheme: LabzBallThemeId;
  orbitSpeed: number;
} {
  if (typeof localStorage === "undefined") {
    return {
      mode: DEFAULT_MODE,
      labzBallTheme: DEFAULT_LABZBALL_THEME,
      orbitSpeed: DEFAULT_ORBIT_SPEED,
    };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) as Partial<{
      mode: string;
      labzBallTheme: string;
      orbitSpeed: number;
    }> : {};
    return {
      mode: isAppThemeMode(parsed.mode) ? parsed.mode : DEFAULT_MODE,
      labzBallTheme: isLabzBallThemeId(parsed.labzBallTheme)
        ? parsed.labzBallTheme
        : DEFAULT_LABZBALL_THEME,
      orbitSpeed: clampOrbitSpeed(parsed.orbitSpeed ?? DEFAULT_ORBIT_SPEED),
    };
  } catch {
    return {
      mode: DEFAULT_MODE,
      labzBallTheme: DEFAULT_LABZBALL_THEME,
      orbitSpeed: DEFAULT_ORBIT_SPEED,
    };
  }
}

function writeStoredAppearance(next: {
  mode: AppThemeMode;
  labzBallTheme: LabzBallThemeId;
  orbitSpeed: number;
}): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Appearance is local UI state; storage failures should not block Labz.
  }
}

function themeById(id: LabzBallThemeId): LabzBallTheme {
  return LABZBALL_THEMES.find((theme) => theme.id === id) ?? LABZBALL_THEMES[0]!;
}

function clampOrbitSpeed(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ORBIT_SPEED;
  return Math.min(ORBIT_SPEED_MAX, Math.max(ORBIT_SPEED_MIN, value));
}

function isAppThemeMode(value: unknown): value is AppThemeMode {
  return value === "dark" || value === "light";
}

function isLabzBallThemeId(value: unknown): value is LabzBallThemeId {
  return LABZBALL_THEMES.some((theme) => theme.id === value);
}
