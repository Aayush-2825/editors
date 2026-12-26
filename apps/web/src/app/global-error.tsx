"use client";

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en" className="dark">
      {/* It replaces the root layout, and the title with it. */}
      <title>Something went wrong | Codec Studio</title>
      <body className="flex min-h-dvh w-full items-center justify-center bg-canvas px-6 font-sans text-fg-primary antialiased">
        <div className="flex max-w-md flex-col items-start gap-4">
          <h1 className="text-display tracking-heading">
            Something went wrong
          </h1>
          <p className="text-sm text-fg-secondary">
            The application hit an unexpected interruption. Reload to continue.
          </p>
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex h-10 cursor-pointer items-center justify-center rounded-md bg-status-urgent px-4 text-sm font-medium text-status-urgent-on"
          >
            Reload
          </button>
        </div>
      </body>
    </html>
  );
}
