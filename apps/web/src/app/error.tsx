"use client";

import Link from "next/link";
import { Button } from "@repo/ui";

export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-background px-6 text-foreground">
      <div className="flex max-w-md flex-col items-start gap-4">
        <h1 className="font-serif text-4xl font-normal tracking-tight">
          Something went wrong
        </h1>
        <p className="text-sm text-muted-foreground">
          This screen could not be loaded right now. Try again or return home.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button variant="brand" onClick={() => reset()}>
            Try again
          </Button>
          <Button variant="outline" asChild>
            <Link href="/">Return home</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
