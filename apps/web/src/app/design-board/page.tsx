import { notFound } from "next/navigation";
import { DesignBoardClient } from "@/components/design-board/design-board-client";

export default function DesignBoardPage() {
  if (process.env.NODE_ENV === "production") {
    notFound();
  }

  return <DesignBoardClient />;
}
