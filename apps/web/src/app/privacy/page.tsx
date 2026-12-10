import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy Policy | Codec Studio",
  description: "Codec Studio Privacy Policy.",
};

export default function PrivacyPage() {
  return (
    <div className="mx-auto max-w-2xl px-6 py-24 text-foreground">
      <h1 className="text-2xl font-medium tracking-tight mb-6">Privacy Policy</h1>
      <p className="text-muted-foreground leading-relaxed">
        This Privacy Policy explains how Codec Studio collects, uses, and
        protects your information.
      </p>
    </div>
  );
}