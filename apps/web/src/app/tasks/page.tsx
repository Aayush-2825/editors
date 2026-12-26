import { Suspense } from "react";
import type { Metadata } from "next";
import { TasksPage } from "@/components/tasks/tasks-page";

export const metadata: Metadata = { title: "Tasks" };

export default function TasksRoute() {
  return (
    <Suspense>
      <TasksPage />
    </Suspense>
  );
}
