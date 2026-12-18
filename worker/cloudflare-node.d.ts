/**
 * Minimal typings for the `cloudflare:node` built-in module used by `worker/index.ts`.
 * Kept local so the project does not have to mix the full `@cloudflare/workers-types` global
 * declarations with the DOM + Node typings used by the Vite/Express app.
 */
declare module 'cloudflare:node' {
  interface NodeStyleServer {
    listen(...args: unknown[]): this;
    address(): unknown;
  }

  interface NodeHttpHandler {
    fetch(request: Request, env?: unknown, ctx?: unknown): Promise<Response>;
  }

  export function httpServerHandler(port: number): NodeHttpHandler;
  export function httpServerHandler(options: { port: number }): NodeHttpHandler;
  export function httpServerHandler(server: NodeStyleServer): NodeHttpHandler;
}
