/**
 * Runtime detection helpers shared by the persistence layer.
 *
 * The Cloudflare Worker deployment runs the same repositories/services as the Node.js server,
 * but a few environment primitives differ (virtual read-only bundle filesystem, no reuse of
 * sockets across requests). These helpers keep those differences in one place.
 */

/** True when executing inside the Cloudflare Workers (workerd) runtime. */
export function isCloudflareWorkersRuntime(): boolean {
  const nav = (globalThis as { navigator?: { userAgent?: unknown } }).navigator;
  return Boolean(nav && typeof nav.userAgent === 'string' && nav.userAgent === 'Cloudflare-Workers');
}
