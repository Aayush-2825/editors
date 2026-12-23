import { Suspense } from "react";
import { TasksPage } from "@/components/tasks/tasks-page";

export default function TasksRoute() {
  return (
    <Suspense>
      <TasksPage />
    </Suspense>
  );
}
