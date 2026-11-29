import { join } from "node:path";
import express from "express";

/** Serves the built client from `directory`; unknown addresses get the app page. */
export function createClientRouter(directory: string) {
  const router = express.Router();
  // Build assets carry a content hash in their name, so they never change: browsers
  // keep them without asking again, even across releases. The voice filter alone is
  // about 23 MB per download. A missing asset is a real 404, so that the app page
  // is never kept under an asset's address.
  router.use(
    "/assets",
    express.static(join(directory, "assets"), { immutable: true, maxAge: "1y" }),
    (_request, response) => { response.status(404).end(); },
  );
  router.use(express.static(directory));
  router.use((_request, response) => response.sendFile(join(directory, "index.html")));
  return router;
}
