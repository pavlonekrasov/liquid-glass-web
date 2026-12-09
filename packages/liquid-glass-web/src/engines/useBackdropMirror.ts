"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import {
  createBackdropMirrorController,
  type BackdropMirrorController,
} from "../controllers/backdropMirrorController.ts";
import type { BackdropMirrorOptics, BackdropMirrorState } from "./backdropMirror.ts";

/**
 * Gives Tier 2 glass (`svg-content`: Safari, every iOS browser, Firefox) real GPU
 * glass refraction of whatever sits behind it — automatic `.lgw-scene` DOM/CSS/SVG/media
 * AND opt-in `data-lgw-backdrop` media. Does nothing in Chromium (Tier 0/1).
 * A React caller of `createBackdropMirrorController` (`./controllers`).
 */
export function useBackdropMirror(
  elRef: RefObject<HTMLElement | null>,
  eligible: boolean,
  optics: BackdropMirrorOptics,
  allowOnChromium = false,
): BackdropMirrorState {
  const [state, setState] = useState<BackdropMirrorState>({
    active: false,
    needsSvgFilter: false,
  });
  const controllerRef = useRef<BackdropMirrorController | null>(null);
  const inputRef = useRef({ eligible, optics, allowOnChromium });
  inputRef.current = { eligible, optics, allowOnChromium };

  useEffect(() => {
    const controller = createBackdropMirrorController(() => elRef.current, inputRef.current, {
      onState: setState,
    });
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, [elRef]);

  useEffect(() => {
    controllerRef.current?.update({ eligible, optics, allowOnChromium });
  });

  return eligible ? state : { active: false, needsSvgFilter: false };
}
