import type { RequestHandler } from "express";

// The service was discontinued: with KAFCORD_SHUTDOWN=1 the server keeps serving the
// client (so it can show the farewell screen) but refuses every account, API, file and
// real-time connection.
export const SERVICE_DISCONTINUED = "service_discontinued";

export function isServiceShutdown(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|yes)$/i.test(env.KAFCORD_SHUTDOWN?.trim() ?? "");
}

// Paths that must stay reachable: the health check tells the client to show the farewell
// screen, and the client itself (HTML, scripts, styles) is plain static content.
const refusedPrefixes = ["/api", "/auth", "/files", "/avatars", "/download", "/downloads"];

export function refuseWhenShutdown(enabled: boolean): RequestHandler {
  return (request, response, next) => {
    if (!enabled || request.path === "/api/health") {
      next();
      return;
    }
    if (!refusedPrefixes.some((prefix) => request.path === prefix || request.path.startsWith(`${prefix}/`))) {
      next();
      return;
    }
    response.status(410).json({ error: SERVICE_DISCONTINUED, message: "O KCord foi encerrado." });
  };
}
