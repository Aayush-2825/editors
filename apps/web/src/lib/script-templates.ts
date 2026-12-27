/** Templates of the trade (§12.2 N6): the sections a new script starts with. */
export const SCRIPT_TEMPLATES = [
  { id: "short-ad", label: "Short ad", sections: ["Hook", "Body", "Call to action"] },
  { id: "ugc", label: "UGC", sections: ["Hook", "Problem", "Product in use", "Call to action"] },
  { id: "testimonial", label: "Testimonial", sections: ["Hook", "Question: what was it like before?", "Question: what changed?", "Question: who would you tell?", "Call to action"] },
  { id: "explainer", label: "Explainer", sections: ["Hook", "What it is", "How it works", "Why it matters", "Call to action"] },
  { id: "podcast-clip", label: "Podcast clip", sections: ["Hook", "Clip", "Call to action"] },
] as const;

export const templateSections = (id: string | null): readonly string[] =>
  SCRIPT_TEMPLATES.find((template) => template.id === id)?.sections ?? [];
