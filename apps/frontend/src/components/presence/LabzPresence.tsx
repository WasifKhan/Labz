import { useId, useMemo, type CSSProperties } from "react";
import "./LabzPresence.css";

export type LabzState =
  | "idle"
  | "thinking"
  | "listening"
  | "speaking"
  | "attention"
  | "error";

export interface LabzPresenceProps {
  state?: LabzState;
  /** Logical size in px. The orb scales internally; default 280. */
  size?: number;
  /** Accessible label describing the agent's current state. */
  label?: string;
  /** Optional hint for assistive tech, e.g. a one-line state description. */
  hint?: string;
}

const STATE_HINTS: Record<LabzState, string> = {
  idle: "Labz is idle and listening for direction.",
  thinking: "Labz is thinking.",
  listening: "Labz is listening.",
  speaking: "Labz is responding.",
  attention: "Labz needs your attention.",
  error: "Labz hit an error.",
};

const ORBIT_TRACKS = [
  {
    name: "wide",
    angle: 0,
    tilt: 72,
    duration: 34,
    delay: -2,
    width: 1.24,
    phase: 0,
    spin: "360deg",
    inset: "15% -24%",
    opacity: 0.72,
    radius: 0.49,
  },
  {
    name: "inner",
    angle: 6,
    tilt: 68,
    duration: 13,
    delay: -4,
    width: 0.82,
    phase: 104,
    spin: "-360deg",
    inset: "26% 4%",
    opacity: 0.9,
    radius: 0.34,
  },
  {
    name: "diagonal",
    angle: 32,
    tilt: 66,
    duration: 22,
    delay: -7,
    width: 1.12,
    phase: 36,
    spin: "360deg",
    inset: "-4% -8%",
    opacity: 0.82,
    radius: 0.45,
  },
  {
    name: "x-a",
    angle: 48,
    tilt: 70,
    duration: 26,
    delay: -9,
    width: 1.18,
    phase: 66,
    spin: "-360deg",
    inset: "-11% -10%",
    opacity: 0.78,
    radius: 0.46,
  },
  {
    name: "x-b",
    angle: -47,
    tilt: 65,
    duration: 30,
    delay: -13,
    width: 1.18,
    phase: 132,
    spin: "360deg",
    inset: "-10% -9%",
    opacity: 0.76,
    radius: 0.46,
  },
  {
    name: "vertical",
    angle: 90,
    tilt: 56,
    duration: 42,
    delay: -16,
    width: 0.74,
    phase: 94,
    spin: "-360deg",
    inset: "-9% 15%",
    opacity: 0.52,
    radius: 0.4,
  },
  {
    name: "particle",
    angle: -16,
    tilt: 76,
    duration: 18,
    delay: -5,
    width: 0.98,
    phase: 210,
    spin: "360deg",
    inset: "18% -5%",
    opacity: 0.46,
    radius: 0.38,
  },
  {
    name: "depth-near",
    angle: -8,
    tilt: 82,
    duration: 16,
    delay: -6,
    width: 0.58,
    phase: 18,
    spin: "360deg",
    inset: "13% 23%",
    opacity: 0.34,
    radius: 0.29,
  },
  {
    name: "depth-far",
    angle: 86,
    tilt: 81,
    duration: 24,
    delay: -12,
    width: 0.5,
    phase: 148,
    spin: "-360deg",
    inset: "4% 26%",
    opacity: 0.26,
    radius: 0.33,
  },
] as const;

const ORBIT_FRAGMENTS = [
  { track: "wide", angle: 8, size: 9, shape: "sphere", depth: "front", delay: -1.2 },
  { track: "wide", angle: 47, size: 4, shape: "block", depth: "back", delay: -4.1 },
  { track: "wide", angle: 88, size: 12, shape: "crystal", depth: "front", delay: -7.3 },
  { track: "wide", angle: 136, size: 5, shape: "block", depth: "back", delay: -9.2 },
  { track: "wide", angle: 190, size: 14, shape: "sphere", depth: "front", delay: -11.4 },
  { track: "wide", angle: 242, size: 4, shape: "block", depth: "back", delay: -13.7 },
  { track: "wide", angle: 308, size: 7, shape: "shard", depth: "front", delay: -16.1 },
  { track: "inner", angle: 21, size: 5, shape: "sphere", depth: "front", delay: -0.8 },
  { track: "inner", angle: 117, size: 4, shape: "block", depth: "back", delay: -3.8 },
  { track: "inner", angle: 202, size: 6, shape: "shard", depth: "front", delay: -6.9 },
  { track: "inner", angle: 298, size: 4, shape: "sphere", depth: "back", delay: -10.2 },
  { track: "diagonal", angle: 14, size: 15, shape: "sphere", depth: "front", delay: -2.6 },
  { track: "diagonal", angle: 59, size: 5, shape: "block", depth: "back", delay: -5.8 },
  { track: "diagonal", angle: 116, size: 11, shape: "crystal", depth: "front", delay: -8.6 },
  { track: "diagonal", angle: 171, size: 6, shape: "sphere", depth: "back", delay: -10.3 },
  { track: "diagonal", angle: 219, size: 10, shape: "shard", depth: "front", delay: -13.4 },
  { track: "x-a", angle: 28, size: 8, shape: "shard", depth: "back", delay: -3.2 },
  { track: "x-a", angle: 76, size: 14, shape: "crystal", depth: "front", delay: -6.5 },
  { track: "x-a", angle: 147, size: 5, shape: "block", depth: "front", delay: -9.9 },
  { track: "x-a", angle: 204, size: 11, shape: "sphere", depth: "back", delay: -12.8 },
  { track: "x-a", angle: 328, size: 13, shape: "sphere", depth: "front", delay: -19.6 },
  { track: "x-b", angle: 34, size: 9, shape: "sphere", depth: "back", delay: -4.4 },
  { track: "x-b", angle: 104, size: 5, shape: "block", depth: "front", delay: -8.1 },
  { track: "x-b", angle: 174, size: 12, shape: "crystal", depth: "front", delay: -12.1 },
  { track: "x-b", angle: 248, size: 6, shape: "sphere", depth: "back", delay: -16.8 },
  { track: "vertical", angle: 38, size: 4, shape: "block", depth: "back", delay: -5.6 },
  { track: "vertical", angle: 132, size: 9, shape: "shard", depth: "front", delay: -11.7 },
  { track: "vertical", angle: 270, size: 5, shape: "sphere", depth: "back", delay: -18.8 },
  { track: "particle", angle: 66, size: 3, shape: "sphere", depth: "front", delay: -3.4 },
  { track: "particle", angle: 252, size: 3, shape: "sphere", depth: "back", delay: -12.4 },
  { track: "depth-near", angle: 16, size: 7, shape: "sphere", depth: "front", delay: -2.1 },
  { track: "depth-near", angle: 154, size: 4, shape: "block", depth: "front", delay: -7.7 },
  { track: "depth-near", angle: 286, size: 9, shape: "shard", depth: "front", delay: -11.9 },
  { track: "depth-far", angle: 42, size: 4, shape: "sphere", depth: "back", delay: -4.8 },
  { track: "depth-far", angle: 210, size: 5, shape: "block", depth: "back", delay: -13.5 },
] as const;

const MICRO_PARTICLES = Array.from({ length: 46 }, (_, index) => {
  const layer = index % 6;
  const isBackLayer = layer === 0 || layer === 4;

  return {
    index,
    angle: (index * 137.5 + (index % 4) * 11) % 360,
    radius: 0.27 + (index % 8) * 0.038,
    size: 1.25 + (index % 5) * 0.48,
    delay: -index * 0.43,
    drift: 5.5 + (index % 6) * 1.15,
    opacity: isBackLayer ? 0.22 + (index % 3) * 0.06 : 0.42 + (index % 4) * 0.07,
    blur: isBackLayer ? 0.85 : index % 7 === 0 ? 0.35 : 0,
    z: isBackLayer ? -28 - layer * 3 : 12 + layer * 4,
    scale: isBackLayer ? 0.7 : layer === 5 ? 1.18 : 1,
    duration: 13.5 + (index % 7) * 1.35,
  };
});

const CORE_SPARKS = Array.from({ length: 18 }, (_, index) => ({
  index,
  angle: (index * 113 + (index % 3) * 19) % 360,
  radius: 0.055 + (index % 5) * 0.018,
  size: 1.7 + (index % 4) * 0.45,
  delay: -index * 0.31,
  opacity: 0.38 + (index % 5) * 0.09,
}));

const DATA_TRACES = [
  { angle: -8, radius: 0.3, length: 0.34, duration: 7.5, delay: -0.8, opacity: 0.76 },
  { angle: 18, radius: 0.42, length: 0.24, duration: 9.2, delay: -4.4, opacity: 0.54 },
  { angle: 48, radius: 0.36, length: 0.28, duration: 8.6, delay: -2.2, opacity: 0.62 },
  { angle: 92, radius: 0.27, length: 0.22, duration: 10.5, delay: -5.9, opacity: 0.44 },
  { angle: 137, radius: 0.4, length: 0.3, duration: 8.9, delay: -6.6, opacity: 0.58 },
  { angle: 205, radius: 0.34, length: 0.26, duration: 7.8, delay: -3.5, opacity: 0.7 },
  { angle: 252, radius: 0.43, length: 0.2, duration: 11.2, delay: -8.1, opacity: 0.42 },
  { angle: 316, radius: 0.38, length: 0.32, duration: 9.6, delay: -1.3, opacity: 0.64 },
] as const;

const NODE_BEACONS = [
  { angle: 0, radius: 0.48, size: 6, delay: -1.4 },
  { angle: 45, radius: 0.5, size: 3.5, delay: -5.1 },
  { angle: 90, radius: 0.44, size: 5, delay: -8.8 },
  { angle: 136, radius: 0.49, size: 3, delay: -3.4 },
  { angle: 180, radius: 0.47, size: 5.5, delay: -10.2 },
  { angle: 224, radius: 0.51, size: 3.5, delay: -6.9 },
  { angle: 270, radius: 0.44, size: 5, delay: -12.3 },
  { angle: 318, radius: 0.5, size: 3, delay: -4.7 },
] as const;

/**
 * The central, ambient representation of Labz. The visual language is
 * reference-derived: a transparent glowing AI core, a deep inner command
 * aperture, crystalline orbiting fragments, crossing orbital rails, data
 * traces, and layered front/back motion.
 */
export function LabzPresence({
  state = "idle",
  size = 280,
  label,
  hint,
}: LabzPresenceProps) {
  const hintId = useId();
  const hintText = hint ?? STATE_HINTS[state];
  const ariaLabel = label ?? `Labz · ${state}`;

  const style = useMemo<CSSProperties>(
    () => ({ ["--labz-size" as string]: `min(${size}px, 58vw)` }),
    [size],
  );

  return (
    <div
      className={`labz-presence labz-state-${state}`}
      style={style}
      role="img"
      aria-label={ariaLabel}
      aria-describedby={hintId}
      data-state={state}
    >
      <span className="labz-atmosphere labz-atmosphere-back" aria-hidden="true" />
      <span className="labz-atmosphere labz-atmosphere-front" aria-hidden="true" />

      <span className="labz-data-trace-field" aria-hidden="true">
        {DATA_TRACES.map((trace, index) => (
          <span
            key={index}
            className="labz-data-trace"
            style={{
              ["--trace-angle" as string]: `${trace.angle}deg`,
              ["--trace-radius" as string]: `calc(var(--labz-size) * ${trace.radius})`,
              ["--trace-length" as string]: `calc(var(--labz-size) * ${trace.length})`,
              ["--trace-duration" as string]: `${trace.duration}s`,
              ["--trace-delay" as string]: `${trace.delay}s`,
              ["--trace-opacity" as string]: String(trace.opacity),
            }}
          />
        ))}
      </span>

      <span className="labz-orbital-field labz-orbital-field-back" aria-hidden="true">
        {ORBIT_TRACKS.map((track) => (
          <span
            key={track.name}
            className={`labz-orbit-track labz-orbit-track-${track.name}`}
            style={orbitTrackStyle(track)}
          >
            <span className="labz-orbit-line labz-orbit-line-main" />
            <span className="labz-orbit-line labz-orbit-line-ghost" />
          </span>
        ))}
      </span>

      {ORBIT_FRAGMENTS.filter((fragment) => fragment.depth === "back").map((fragment, index) => (
        <OrbitFragment key={`back-${index}`} fragment={fragment} />
      ))}

      <span className="labz-axis labz-axis-vertical" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="labz-axis labz-axis-horizontal" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>

      <span className="labz-core" aria-hidden="true">
        <span className="labz-core-aura" />
        <span className="labz-core-spark-field">
          {CORE_SPARKS.map((spark) => (
            <span
              key={spark.index}
              className="labz-core-spark"
              style={{
                ["--spark-angle" as string]: `${spark.angle}deg`,
                ["--spark-radius" as string]: `calc(var(--labz-size) * ${spark.radius})`,
                ["--spark-size" as string]: `${spark.size}px`,
                ["--spark-delay" as string]: `${spark.delay}s`,
                ["--spark-opacity" as string]: String(spark.opacity),
              }}
            />
          ))}
        </span>
        <span className="labz-face">
          <span className="labz-face-reticle" />
          <span className="labz-face-pulse" />
          <span className="labz-eye labz-eye-left" />
          <span className="labz-eye labz-eye-right" />
          <span className="labz-smile" />
        </span>
        <span className="labz-core-highlight" />
      </span>

      {ORBIT_FRAGMENTS.filter((fragment) => fragment.depth === "front").map((fragment, index) => (
        <OrbitFragment key={`front-${index}`} fragment={fragment} />
      ))}

      <span className="labz-micro-field" aria-hidden="true">
        {MICRO_PARTICLES.map((particle) => (
          <span
            key={particle.index}
            className="labz-micro-particle"
            style={{
              ["--particle-angle" as string]: `${particle.angle}deg`,
              ["--particle-radius" as string]: `calc(var(--labz-size) * ${particle.radius})`,
              ["--particle-size" as string]: `${particle.size}px`,
              ["--particle-delay" as string]: `${particle.delay}s`,
              ["--particle-drift" as string]: `${particle.drift}px`,
              ["--particle-opacity" as string]: String(particle.opacity),
              ["--particle-blur" as string]: `${particle.blur}px`,
              ["--particle-z" as string]: `${particle.z}px`,
              ["--particle-scale" as string]: String(particle.scale),
              ["--particle-duration" as string]: `${particle.duration}s`,
            }}
          >
            <span />
          </span>
        ))}
      </span>

      <span className="labz-node-field" aria-hidden="true">
        {NODE_BEACONS.map((node, index) => (
          <span
            key={index}
            className="labz-node-beacon"
            style={{
              ["--node-angle" as string]: `${node.angle}deg`,
              ["--node-radius" as string]: `calc(var(--labz-size) * ${node.radius})`,
              ["--node-size" as string]: `${node.size}px`,
              ["--node-delay" as string]: `${node.delay}s`,
            }}
          />
        ))}
      </span>

      <span id={hintId} className="labz-sr-only">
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
      className={`labz-fragment labz-fragment-${fragment.shape} labz-fragment-${fragment.depth}`}
      style={{
        ...orbitTrackStyle(track),
        ["--fragment-angle" as string]: `${fragment.angle}deg`,
        ["--fragment-size" as string]: `${fragment.size}px`,
        ["--fragment-delay" as string]: `${fragment.delay}s`,
      }}
      aria-hidden="true"
    >
      <span className="labz-fragment-body" />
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
    ["--orbit-spin" as string]: track.spin,
    ["--orbit-inset" as string]: track.inset,
    ["--orbit-opacity" as string]: String(track.opacity),
    ["--orbit-radius" as string]: `calc(var(--labz-size) * ${track.radius})`,
  };
}
