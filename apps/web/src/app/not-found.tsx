import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@repo/ui";
import { CodecArt } from "@/components/icons/codec-art";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-background px-6 text-foreground">
      <div className="flex max-w-md flex-col items-start gap-4">
        <CodecArt name="emblem-not-found" />
        <h1 className="text-display tracking-heading">
          Page not found
        </h1>
        <p className="text-sm text-muted-foreground">
          The page you requested does not exist or has moved.
        </p>
        <Button asChild>
          <Link href="/">Return home</Link>
        </Button>
      </div>
    </div>
  );
}
