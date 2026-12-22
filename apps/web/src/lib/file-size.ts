const KB = 1024;

/** `812 KB`, `5.0 MB`, `1.25 GB`. */
export function fileSize(bytes: number): string {
  if (bytes >= KB ** 3) return `${(bytes / KB ** 3).toFixed(2)} GB`;
  if (bytes >= KB ** 2) return `${(bytes / KB ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / KB))} KB`;
}
