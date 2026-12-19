import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// `card` is the density padding key; a caller's p-0 must still override p-card.
const twMerge = extendTailwindMerge({ extend: { theme: { spacing: ["card"] } } });

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
