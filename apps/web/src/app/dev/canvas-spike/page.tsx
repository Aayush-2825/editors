import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CanvasSpike } from "@/components/canvas/spike/canvas-spike";

export const metadata: Metadata = { title: "Canvas spike" };

type Query = Record<string, string | string[] | undefined>;

/** A whole number from the address, from 0 to the canvas's own limit (CANVAS-MODE-PLAN section 4). */
function count(value: Query[string], standard: number, most: number): number {
  const asked = typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
  return Number.isNaN(asked) ? standard : Math.min(most, Math.max(0, asked));
}

/** Dev only, on made-up data. 404 in production builds. */
export default async function CanvasSpikePage({ searchParams }: { searchParams: Promise<Query> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const query = await searchParams;
  return (
    <CanvasSpike
      items={count(query.items, 300, 2_000)}
      posters={count(query.posters, 120, 2_000)}
      edges={count(query.edges, 400, 4_000)}
      onlyVisible={query.cull !== "off"}
    />
  );
}
