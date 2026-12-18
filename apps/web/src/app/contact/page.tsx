import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Contact | Codec Studio",
  description: "Contact Codec Studio.",
};

export default function ContactPage() {
  return (
    <div className="mx-auto max-w-2xl px-6 py-24 text-foreground">
      <h1 className="text-2xl font-medium tracking-tight mb-6">Contact</h1>
      <p className="text-muted-foreground leading-relaxed">
        Get in touch with the Codec Studio team about your agency workspace,
        pricing, or enterprise rollout.
      </p>
    </div>
  );
}