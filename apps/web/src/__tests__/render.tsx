import * as React from "react";
import { render, type RenderOptions } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * Render helper for components that contain a Tooltip (Button with a disabled reason,
 * the rail). The app shells mount the one TooltipProvider; tests of a single primitive
 * render through here instead.
 */
export function renderWithTooltips(ui: React.ReactElement, options?: RenderOptions) {
  return render(ui, {
    wrapper: ({ children }) => <TooltipProvider>{children}</TooltipProvider>,
    ...options,
  });
}
