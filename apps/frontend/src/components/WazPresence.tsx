import { useId, useMemo, type CSSProperties } from "react";
import "./WazPresence.css";

export type WazState =
  | "idle"
  | "thinking"
  | "listening"
  | "speaking"
  | "attention"
  | "error";

export interface WazPresenceProps {
  state?: WazState;
  /** Logical size in px. The orb scales internally; default 280. */
  size?: number;
  /** Accessible label describing the agent's current state. */
  label?: string;
  /** Optional hint for assistive tech, e.g. a one-line state description. */
  hint?: string;
}

const STATE_HINTS: Record<WazState, string> = {
  idle: "Waz is idle and listening for direction.",
  thinking: "Waz is thinking.",
  listening: "Waz is listening.",
  speaking: "Waz is responding.",
  attention: "Waz needs your attention.",
  error: "Waz hit an error.",
};

const RING_SEGMENTS = Array.from({ length: 28 }, (_, index) => ({
  index,
  angle: index * (360 / 28),
  width: index % 4 === 0 ? 9 : index % 3 === 0 ? 5 : 3,
  depth: index % 5 === 0 ? 1.1 : index % 2 === 0 ? 0.82 : 0.55,
}));

const ORBIT_TRACKS = [
  { name: "equator", angle: 0, tilt: 72, duration: 19, delay: -2, width: 1.16, phase: 0 },
  { name: "x-a", angle: 44, tilt: 68, duration: 25, delay: -7, width: 1.18, phase: 35 },
  { name: "x-b", angle: -46, tilt: 66, duration: 29, delay: -12, width: 1.18, phase: 70 },
  { name: "high", angle: 90, tilt: 58, duration: 36, delay: -16, width: 0.88, phase: 95 },
] as const;

const ORBIT_FRAGMENTS = [
  { track: "equator", angle: 8, size: 9, shape: "sphere", depth: "front", delay: -1.2 },
  { track: "equator", angle: 47, size: 4, shape: "block", depth: "back", delay: -4.1 },
  { track: "equator", angle: 88, size: 12, shape: "crystal", depth: "front", delay: -7.3 },
  { track: "equator", angle: 136, size: 5, shape: "block", depth: "back", delay: -9.2 },
  { track: "equator", angle: 190, size: 14, shape: "sphere", depth: "front", delay: -11.4 },
  { track: "equator", angle: 242, size: 4, shape: "block", depth: "back", delay: -13.7 },
  { track: "equator", angle: 308, size: 7, shape: "shard", depth: "front", delay: -16.1 },
  { track: "x-a", angle: 14, size: 15, shape: "sphere", depth: "front", delay: -2.6 },
  { track: "x-a", angle: 59, size: 5, shape: "block", depth: "back", delay: -5.8 },
  { track: "x-a", angle: 116, size: 11, shape: "crystal", depth: "front", delay: -8.6 },
  { track: "x-a", angle: 171, size: 6, shape: "sphere", depth: "back", delay: -10.3 },
  { track: "x-a", angle: 219, size: 10, shape: "shard", depth: "front", delay: -13.4 },
  { track: "x-a", angle: 291, size: 5, shape: "block", depth: "back", delay: -17.1 },
  { track: "x-b", angle: 28, size: 8, shape: "shard", depth: "back", delay: -3.2 },
  { track: "x-b", angle: 76, size: 14, shape: "crystal", depth: "front", delay: -6.5 },
  { track: "x-b", angle: 147, size: 5, shape: "block", depth: "front", delay: -9.9 },
  { track: "x-b", angle: 204, size: 11, shape: "sphere", depth: "back", delay: -12.8 },
  { track: "x-b", angle: 261, size: 4, shape: "block", depth: "front", delay: -15.1 },
  { track: "x-b", angle: 328, size: 13, shape: "sphere", depth: "front", delay: -19.6 },
  { track: "high", angle: 34, size: 9, shape: "sphere", depth: "back", delay: -4.4 },
  { track: "high", angle: 104, size: 5, shape: "block", depth: "front", delay: -8.1 },
  { track: "high", angle: 174, size: 12, shape: "crystal", depth: "front", delay: -12.1 },
  { track: "high", angle: 248, size: 6, shape: "sphere", depth: "back", delay: -16.8 },
  { track: "high", angle: 306, size: 4, shape: "block", depth: "front", delay: -20.2 },
] as const;

const MICRO_PARTICLES = Array.from({ length: 34 }, (_, index) => ({
  index,
  angle: (index * 137.5) % 360,
  radius: 32 + (index % 7) * 7,
  size: 1.4 + (index % 4) * 0.55,
  delay: -index * 0.47,
  drift: 7 + (index % 5) * 1.4,
}));

/**
 * The central, ambient representation of Waz. The visual language is
 * reference-derived: a segmented translucent energy core, a deep inner
 * face aperture, crystalline orbiting fragments, crossing orbital rails,
 * and layered front/back motion.
 */
export function WazPresence({
  state = "idle",
  size = 280,
  label,
  hint,
}: WazPresenceProps) {
  const hintId = useId();
  const hintText = hint ?? STATE_HINTS[state];
  const ariaLabel = label ?? `Waz · ${state}`;

  const style = useMemo<CSSProperties>(
    () => ({ ["--waz-size" as string]: `${size}px` }),
    [size],
  );

  return (
    <div
      className={`waz-presence waz-state-${state}`}
      style={style}
      role="img"
      aria-label={ariaLabel}
      aria-describedby={hintId}
      data-state={state}
    >
      <span className="waz-atmosphere waz-atmosphere-back" aria-hidden="true" />
      <span className="waz-atmosphere waz-atmosphere-front" aria-hidden="true" />

      <span className="waz-orbital-field waz-orbital-field-back" aria-hidden="true">
        {ORBIT_TRACKS.map((track) => (
          <span
            key={track.name}
            className={`waz-orbit-track waz-orbit-track-${track.name}`}
            style={orbitTrackStyle(track)}
          >
            <span className="waz-orbit-line waz-orbit-line-main" />
            <span className="waz-orbit-line waz-orbit-line-ghost" />
          </span>
        ))}
      </span>

      {ORBIT_FRAGMENTS.filter((fragment) => fragment.depth === "back").map((fragment, index) => (
        <OrbitFragment key={`back-${index}`} fragment={fragment} />
      ))}

      <span className="waz-axis waz-axis-vertical" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="waz-axis waz-axis-horizontal" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>

      <span className="waz-core" aria-hidden="true">
        <span className="waz-core-shell waz-core-shell-back" />
        <span className="waz-core-energy waz-core-energy-a" />
        <span className="waz-core-energy waz-core-energy-b" />
        <span className="waz-core-facets" />
        <span className="waz-core-grid">
          {RING_SEGMENTS.map((segment) => (
            <span
              key={segment.index}
              style={{
                ["--seg-angle" as string]: `${segment.angle}deg`,
                ["--seg-width" as string]: `${segment.width}%`,
                ["--seg-depth" as string]: String(segment.depth),
              }}
            />
          ))}
        </span>
        <span className="waz-core-rings waz-core-rings-a" />
        <span className="waz-core-rings waz-core-rings-b" />
        <span className="waz-face">
          <span className="waz-eye waz-eye-left" />
          <span className="waz-eye waz-eye-right" />
          <span className="waz-smile" />
        </span>
        <span className="waz-core-highlight" />
      </span>

      {ORBIT_FRAGMENTS.filter((fragment) => fragment.depth === "front").map((fragment, index) => (
        <OrbitFragment key={`front-${index}`} fragment={fragment} />
      ))}

      <span className="waz-micro-field" aria-hidden="true">
        {MICRO_PARTICLES.map((particle) => (
          <span
            key={particle.index}
            className="waz-micro-particle"
            style={{
              ["--particle-angle" as string]: `${particle.angle}deg`,
              ["--particle-radius" as string]: `${particle.radius}%`,
              ["--particle-size" as string]: `${particle.size}px`,
              ["--particle-delay" as string]: `${particle.delay}s`,
              ["--particle-drift" as string]: `${particle.drift}px`,
            }}
          />
        ))}
      </span>

      <span className="waz-scan-rings" aria-hidden="true">
        <span />
        <span />
      </span>

      <span id={hintId} className="waz-sr-only">
        {hintText}
      </span>
    </div>
  );
}

function OrbitFragment({
  fragment,
}: {
  fragment: (typeof ORBIT_FRAGMENTS)[number];
}) {
  const track = ORBIT_TRACKS.find((candidate) => candidate.name === fragment.track) ?? ORBIT_TRACKS[0];
  return (
    <span
      className={`waz-fragment waz-fragment-${fragment.shape} waz-fragment-${fragment.depth}`}
      style={{
        ...orbitTrackStyle(track),
        ["--fragment-angle" as string]: `${fragment.angle}deg`,
        ["--fragment-size" as string]: `${fragment.size}px`,
        ["--fragment-delay" as string]: `${fragment.delay}s`,
      }}
      aria-hidden="true"
    >
      <span className="waz-fragment-body" />
    </span>
  );
}

function orbitTrackStyle(track: (typeof ORBIT_TRACKS)[number]): CSSProperties {
  return {
    ["--orbit-angle" as string]: `${track.angle}deg`,
    ["--orbit-tilt" as string]: `${track.tilt}deg`,
    ["--orbit-duration" as string]: `${track.duration}s`,
    ["--orbit-delay" as string]: `${track.delay}s`,
    ["--orbit-width" as string]: String(track.width),
    ["--orbit-phase" as string]: `${track.phase}deg`,
  };
}
