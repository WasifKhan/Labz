import { useEffect, useRef, useState } from "react";

import { shouldIgnoreGlobalShortcutForTyping } from "../../lib/keyboard";

interface UsePushToTalkOptions {
  enabled: boolean;
  blocked?: boolean;
  onStart: () => boolean | Promise<boolean>;
  onStop: () => void;
}

export function usePushToTalk({
  enabled,
  blocked,
  onStart,
  onStop,
}: UsePushToTalkOptions): boolean {
  const [active, setActive] = useState(false);
  const heldRef = useRef(false);
  const startedRef = useRef(false);
  const startSeqRef = useRef(0);
  const onStartRef = useRef(onStart);
  const onStopRef = useRef(onStop);

  useEffect(() => {
    onStartRef.current = onStart;
  }, [onStart]);

  useEffect(() => {
    onStopRef.current = onStop;
  }, [onStop]);

  useEffect(() => {
    if (!enabled) {
      forceRelease();
      return undefined;
    }

    const onKeyDown = (ev: KeyboardEvent) => {
      if (!isSpaceKey(ev)) return;
      if (heldRef.current) {
        ev.preventDefault();
        return;
      }
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (shouldIgnoreGlobalShortcutForTyping(ev.target)) return;
      if (blocked) return;

      ev.preventDefault();
      heldRef.current = true;
      const seq = startSeqRef.current + 1;
      startSeqRef.current = seq;

      try {
        const started = onStartRef.current();
        if (isPromiseLike(started)) {
          void started.then((value) => finishStart(seq, value)).catch(() => {
            if (startSeqRef.current !== seq) return;
            heldRef.current = false;
            startedRef.current = false;
            setActive(false);
          });
        } else {
          finishStart(seq, started);
        }
      } catch {
        if (startSeqRef.current !== seq) return;
        heldRef.current = false;
        startedRef.current = false;
        setActive(false);
      }
    };

    const onKeyUp = (ev: KeyboardEvent) => {
      if (!isSpaceKey(ev)) return;
      release();
    };

    const onBlur = () => release();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") release();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      release();
    };
  }, [blocked, enabled]);

  function release() {
    if (!heldRef.current) return;
    heldRef.current = false;
    setActive(false);
    if (startedRef.current) {
      startedRef.current = false;
      onStopRef.current();
    }
  }

  function forceRelease() {
    const shouldStop = heldRef.current || startedRef.current;
    heldRef.current = false;
    startedRef.current = false;
    startSeqRef.current += 1;
    setActive(false);
    if (shouldStop) onStopRef.current();
  }

  function finishStart(seq: number, started: boolean) {
    if (startSeqRef.current !== seq) return;
    if (!started) {
      heldRef.current = false;
      startedRef.current = false;
      setActive(false);
      return;
    }
    startedRef.current = true;
    if (!heldRef.current) {
      startedRef.current = false;
      onStopRef.current();
      setActive(false);
      return;
    }
    setActive(true);
  }

  return active;
}

function isSpaceKey(ev: KeyboardEvent): boolean {
  return ev.code === "Space" || ev.key === " ";
}

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}
