import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClientRouter } from "../server/client-files.ts";

let directory: string;
let server: Server | undefined;
let base: string;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "kcord-client-files-"));
  mkdirSync(join(directory, "assets"));
  writeFileSync(join(directory, "index.html"), "<!doctype html><title>app</title>");
  writeFileSync(join(directory, "sw.js"), "// worker");
  writeFileSync(join(directory, "assets", "index-abc123.js"), "export {};");
  const app = express();
  app.use(createClientRouter(directory));
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${(server?.address() as AddressInfo | undefined)?.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  rmSync(directory, { recursive: true, force: true });
});

describe("client files", () => {
  it("lets browsers keep hashed build assets for a year without asking again", async () => {
    const response = await fetch(`${base}/assets/index-abc123.js`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  it("makes browsers check the page and the other files every time", async () => {
    for (const path of ["/", "/index.html", "/sw.js", "/some/channel"]) {
      const response = await fetch(`${base}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=0");
    }
  });

  it("answers 404 for an asset that does not exist, instead of the app page", async () => {
    const response = await fetch(`${base}/assets/index-old999.js`);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBeNull();
    expect(await response.text()).toBe("");
  });
});
