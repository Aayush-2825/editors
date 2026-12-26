import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DesignBoardClient } from "@/components/design-board/design-board-client";

export const metadata: Metadata = { title: "Design board" };

export default function DesignBoardPage() {
  if (process.env.NODE_ENV === "production") {
    notFound();
  }

  return <DesignBoardClient />;
}
