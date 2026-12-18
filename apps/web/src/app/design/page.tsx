import { notFound } from "next/navigation";
import { DesignPreview } from "@/components/design/design-preview";

/** Dev-only preview of every primitive and state. 404 in production builds. */
export default function DesignPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <DesignPreview />;
}
