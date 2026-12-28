import { Suspense } from "react";
import { BoardPage } from "@/components/storyboards/board-page";

export default function StoryboardPage() {
  return (
    <Suspense>
      <BoardPage />
    </Suspense>
  );
}
