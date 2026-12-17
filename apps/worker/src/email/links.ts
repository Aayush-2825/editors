/** The workspace origin an email link points at: `<slug>.<root>` on the app's scheme and port. */
export function workspaceOrigin(slug: string, config: { appUrl: string; rootDomain: string }): string {
  const root = config.rootDomain.trim().toLowerCase().split(":")[0] || "localhost";
  try {
    const parsed = new URL(config.appUrl);
    return `${parsed.protocol}//${slug}.${root}${parsed.port ? `:${parsed.port}` : ""}`;
  } catch {
    return root === "localhost" ? `http://${slug}.${root}:3000` : `https://${slug}.${root}`;
  }
}
