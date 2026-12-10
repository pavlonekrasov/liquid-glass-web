"use client";

import { createContext, useContext } from "react";
import type { ContainerController } from "../controllers/containerController.ts";

/**
 * The container's L2 controller, for the React components that become thin callers of their own
 * controllers (F-1 rows after the container): they hand it to `create*Controller`. They still read
 * the container's values (`useGlassContainer()`) while rendering, so they match its current render.
 * Internal: not exported from the package root.
 */
export const GlassContainerControllerContext = createContext<ContainerController | null>(null);

/** The enclosing GlassContainer's controller, or null outside a container. */
export function useContainerController(): ContainerController | null {
  return useContext(GlassContainerControllerContext);
}
