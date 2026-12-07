"use client";

import * as React from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { cn } from "../lib/utils";

export function Tabs({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      className={cn("flex flex-col gap-4", className)}
      {...props}
    />
  );
}

export function TabsList({
  className,
  variant = "default",
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & {
  variant?: "default" | "underline" | "segmented" | "playhead";
}) {
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const [indicator, setIndicator] = React.useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });

  const updateIndicator = React.useCallback(() => {
    const el = listRef.current;
    if (!el || variant !== "playhead") return;
    const active = el.querySelector<HTMLElement>('[data-state="active"]');
    if (!active) return;
    setIndicator({
      left: active.offsetLeft,
      width: active.offsetWidth,
    });
  }, [variant]);

  React.useLayoutEffect(() => {
    if (variant !== "playhead") return;
    updateIndicator();
    const el = listRef.current;
    if (!el) return;

    const observer = new MutationObserver(updateIndicator);
    observer.observe(el, {
      attributes: true,
      subtree: true,
      attributeFilter: ["data-state"],
    });
    window.addEventListener("resize", updateIndicator);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateIndicator);
    };
  }, [variant, updateIndicator]);

  return (
    <TabsPrimitive.List
      ref={listRef}
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(
        variant === "underline"
          ? "inline-flex w-full items-center justify-start gap-6 overflow-x-auto overflow-y-hidden border-b border-border bg-transparent p-0 text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          : variant === "playhead"
            ? "relative inline-flex w-full items-center justify-start gap-6 overflow-x-auto overflow-y-hidden border-b border-border bg-transparent p-0 text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            : variant === "segmented"
              ? "inline-flex min-h-10 w-fit max-w-full items-center justify-start gap-1 overflow-x-auto overflow-y-hidden rounded-md border border-border bg-secondary p-1 text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              : "bg-card text-muted-foreground inline-flex min-h-10 w-fit max-w-full items-center justify-start gap-1 overflow-x-auto overflow-y-hidden rounded-md border border-border p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
      {...props}
    >
      {children}
      {variant === "playhead" && indicator.width > 0 ? (
        <span
          aria-hidden="true"
          style={{
            transform: `translateX(${indicator.left}px)`,
            width: indicator.width,
          }}
          className="pointer-events-none absolute bottom-0 left-0 h-0.5 bg-studio-red transition-[transform,width] duration-250 ease-[var(--ease-studio-out)]"
        />
      ) : null}
    </TabsPrimitive.List>
  );
}

export function TabsTrigger({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger> & {
  variant?: "default" | "underline" | "segmented" | "playhead";
}) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      data-variant={variant}
      className={cn(
        variant === "underline"
          ? "relative inline-flex h-11 flex-none items-center justify-center gap-2 border-b-2 border-transparent px-0.5 pb-2.5 pt-2 text-[13px] font-medium whitespace-nowrap text-muted-foreground transition-[color,border-color] duration-150 ease-[var(--ease-studio-out)] hover:text-foreground data-[state=active]:border-studio-red data-[state=active]:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:text-tertiary-foreground cursor-pointer"
          : variant === "playhead"
            ? "relative inline-flex h-11 flex-none items-center justify-center gap-2 px-0.5 pb-2.5 pt-2 text-[13px] font-medium whitespace-nowrap text-muted-foreground transition-colors duration-150 ease-[var(--ease-studio-out)] hover:text-foreground data-[state=active]:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:text-tertiary-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 cursor-pointer"
            : variant === "segmented"
              ? "inline-flex h-8 flex-none items-center justify-center gap-2 rounded-md border border-transparent px-3 py-1 text-[13px] font-medium whitespace-nowrap text-muted-foreground transition-[color,background-color,border-color] duration-150 ease-[var(--ease-studio-out)] hover:text-foreground data-[state=active]:border-border data-[state=active]:bg-card data-[state=active]:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:text-tertiary-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 cursor-pointer"
              : "data-[state=active]:bg-secondary data-[state=active]:text-foreground data-[state=active]:border-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring inline-flex h-8 flex-none items-center justify-center gap-1.5 rounded-sm border border-transparent px-3 py-1 text-[13px] font-medium whitespace-nowrap transition-[color,background-color,border-color] duration-150 disabled:pointer-events-none disabled:text-tertiary-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 cursor-pointer",
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 outline-none", className)}
      {...props}
    />
  );
}
