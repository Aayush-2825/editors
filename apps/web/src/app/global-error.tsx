"use client";

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en" className="dark">
      <body className="flex min-h-dvh w-full items-center justify-center bg-[#0A0A0A] px-6 font-sans text-[#EDEDED] antialiased">
        <div className="flex max-w-md flex-col items-start gap-4">
          <h1 className="text-3xl font-normal tracking-tight">
            Something went wrong
          </h1>
          <p className="text-sm text-[#A3A3A3]">
            The application hit an unexpected interruption. Reload to continue.
          </p>
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex h-10 cursor-pointer items-center justify-center rounded-md bg-[#D92D27] px-4 text-sm font-medium text-[#EDEDED]"
          >
            Reload
          </button>
        </div>
      </body>
    </html>
  );
}
