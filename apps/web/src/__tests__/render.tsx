import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderOptions } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * Render helper with what the app's providers give a component: the one
 * TooltipProvider (Button with a disabled reason, the rail) and a QueryClient
 * (paged lists), fresh per render so that nothing is cached between tests.
 */
export function renderWithTooltips(ui: React.ReactElement, options?: RenderOptions) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <TooltipProvider>{children}</TooltipProvider>
      </QueryClientProvider>
    ),
    ...options,
  });
}
