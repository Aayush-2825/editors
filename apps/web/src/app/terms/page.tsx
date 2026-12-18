import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Terms of Service | Codec Studio",
  description: "Codec Studio Terms of Service.",
};

export default function TermsPage() {
  return (
    <div className="mx-auto max-w-2xl px-6 py-24 text-foreground">
      <h1 className="text-2xl font-medium tracking-tight mb-6">Terms of Service</h1>
      <p className="text-muted-foreground leading-relaxed">
        These Terms of Service govern your use of Codec Studio. Please read
        them carefully before creating a workspace or using the platform.
      </p>
    </div>
  );
}