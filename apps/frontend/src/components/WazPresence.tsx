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

/**
 * The central, ambient representation of the Waz agent. Visually it is
 * a translucent sphere with an internal neural-graph mesh, orbiting
 * satellites, and two halo rings. Animation is purely CSS-driven so it
 * stays calm and runs on the GPU.
 *
 * State drives keyframe tempo and hue; the underlying structure is
 * constant so the entity reads as one continuous presence.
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
      <span className="waz-aura waz-aura-outer" aria-hidden="true" />
      <span className="waz-aura waz-aura-inner" aria-hidden="true" />

      <span className="waz-core" aria-hidden="true">
        <span className="waz-nebula" aria-hidden="true" />
        <span className="waz-nebula waz-nebula-alt" aria-hidden="true" />

        <svg
          className="waz-mesh"
          viewBox="0 0 100 100"
          preserveAspectRatio="xMidYMid meet"
          aria-hidden="true"
        >
          <g className="waz-mesh-rot">
            <g className="waz-mesh-edges">
              <line x1="50" y1="10" x2="82" y2="32" />
              <line x1="82" y1="32" x2="88" y2="64" />
              <line x1="88" y1="64" x2="66" y2="88" />
              <line x1="66" y1="88" x2="34" y2="86" />
              <line x1="34" y1="86" x2="14" y2="62" />
              <line x1="14" y1="62" x2="18" y2="30" />
              <line x1="18" y1="30" x2="50" y2="10" />
              <line x1="50" y1="10" x2="50" y2="50" />
              <line x1="82" y1="32" x2="50" y2="50" />
              <line x1="88" y1="64" x2="50" y2="50" />
              <line x1="66" y1="88" x2="50" y2="50" />
              <line x1="34" y1="86" x2="50" y2="50" />
              <line x1="14" y1="62" x2="50" y2="50" />
              <line x1="18" y1="30" x2="50" y2="50" />
            </g>
            <g className="waz-mesh-nodes">
              <circle cx="50" cy="10" r="1.9" />
              <circle cx="82" cy="32" r="1.6" />
              <circle cx="88" cy="64" r="1.5" />
              <circle cx="66" cy="88" r="1.7" />
              <circle cx="34" cy="86" r="1.5" />
              <circle cx="14" cy="62" r="1.7" />
              <circle cx="18" cy="30" r="1.5" />
              <circle cx="50" cy="50" r="2.3" className="waz-mesh-center" />
            </g>
          </g>
        </svg>

        <span className="waz-shine" aria-hidden="true" />
      </span>

      <span className="waz-orbit waz-orbit-1" aria-hidden="true">
        <span className="waz-sat" />
      </span>
      <span className="waz-orbit waz-orbit-2" aria-hidden="true">
        <span className="waz-sat" />
      </span>
      <span className="waz-orbit waz-orbit-3" aria-hidden="true">
        <span className="waz-sat" />
      </span>

      <span className="waz-ring waz-ring-a" aria-hidden="true" />
      <span className="waz-ring waz-ring-b" aria-hidden="true" />

      <span id={hintId} className="waz-sr-only">
        {hintText}
      </span>
    </div>
  );
}
