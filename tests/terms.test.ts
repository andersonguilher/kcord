import { describe, expect, it } from "vitest";
import { TERMS_VERSION } from "../shared/terms.ts";
import { AppStateStore } from "../server/app-state.ts";
import { createTermsStore, requireAcceptedTerms, TERMS_REQUIRED } from "../server/terms.ts";
import { createVoiceSampleStore } from "../server/voice-samples.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const newStore = () => createTermsStore(new AppStateStore(":memory:"));

describe("terms acceptance", () => {
  it("requires the terms until the member accepts the current version", () => {
    const store = newStore();
    expect(store.status("123")).toEqual({ version: TERMS_VERSION, acceptedVersion: null, required: true });
    expect(store.accept("123")).toEqual({ version: TERMS_VERSION, acceptedVersion: TERMS_VERSION, required: false });
    expect(store.status("123").required).toBe(false);
  });

  it("keeps each member's answer apart, by Discord ID", () => {
    const store = newStore();
    store.accept("123");
    expect(store.status("456").required).toBe(true);
  });
});

describe("members who answered the old voice invitation", () => {
  it("must accept the terms like everyone else, and a past refusal does not count", () => {
    const state = new AppStateStore(":memory:");
    const terms = createTermsStore(state);
    const voice = createVoiceSampleStore(state, mkdtempSync(join(tmpdir(), "kcord-terms-voice-")));
    const refused = { discordUserId: "111", displayName: "Recusou" };
    const agreed = { discordUserId: "222", displayName: "Aceitou" };
    voice.decide(refused, "declined");
    voice.decide(agreed, "accepted");

    // Neither has accepted the terms: both are asked again.
    expect(terms.status("111").required).toBe(true);
    expect(terms.status("222").required).toBe(true);

    // The member who refused before can now accept; the new answer replaces the old one.
    expect(voice.decide(refused, "accepted").consent).toBe("accepted");
    terms.accept("111");
    expect(terms.status("111").required).toBe(false);
    expect(voice.status("111").askAgain).toBe(false);
  });
});

describe("forgetting the refusals of the old invitation", () => {
  it("drops refusals once and keeps acceptances and samples", () => {
    const state = new AppStateStore(":memory:");
    const voice = createVoiceSampleStore(state, mkdtempSync(join(tmpdir(), "kcord-terms-forget-")));
    voice.decide({ discordUserId: "111", displayName: "Recusou" }, "declined");
    voice.decide({ discordUserId: "222", displayName: "Aceitou" }, "accepted");

    expect(voice.forgetRefusals()).toBe(1);
    expect(voice.status("111").consent).toBeNull();
    expect(voice.status("222").consent).toBe("accepted");

    // A refusal given after the cleanup is a real answer and stays.
    voice.decide({ discordUserId: "333", displayName: "Depois" }, "declined");
    expect(voice.forgetRefusals()).toBe(0);
    expect(voice.status("333").consent).toBe("declined");
  });
});

describe("access without accepting", () => {
  const run = (path: string, discordUserId: string | null, setup: (terms: ReturnType<typeof createTermsStore>, voice: ReturnType<typeof createVoiceSampleStore>) => void = () => undefined) => {
    const state = new AppStateStore(":memory:");
    const terms = createTermsStore(state);
    const voice = createVoiceSampleStore(state, mkdtempSync(join(tmpdir(), "kcord-terms-gate-")));
    setup(terms, voice);
    const handler = requireAcceptedTerms({ terms, voice, identify: () => (discordUserId ? { discordUserId } : null) });
    let status = 200;
    let body: unknown;
    let passed = false;
    const response = { status(code: number) { status = code; return response; }, json(value: unknown) { body = value; } };
    handler({ path } as never, response as never, () => { passed = true; });
    return { passed, status, body };
  };
  const accepted = (terms: ReturnType<typeof createTermsStore>, voice: ReturnType<typeof createVoiceSampleStore>) => {
    voice.decide({ discordUserId: "123", displayName: "Ana" }, "accepted");
    terms.accept("123");
  };

  it("refuses the API and files to a member who has not accepted", () => {
    for (const path of ["/api/profile", "/api/files", "/api/admin/stats", "/files/abc.png"]) {
      const result = run(path, "123");
      expect(result.passed, path).toBe(false);
      expect(result.status).toBe(403);
      expect(result.body).toMatchObject({ error: TERMS_REQUIRED });
    }
  });

  it("keeps reachable what is needed to accept", () => {
    for (const path of ["/api/health", "/api/terms", "/api/terms/accept", "/api/voice-sample/consent", "/api/auth/me", "/api/discord/logout", "/api/client-reports", "/assets/app.js"]) {
      expect(run(path, "123").passed, path).toBe(true);
    }
  });

  it("lets through a member who accepted the terms and the voice", () => {
    expect(run("/api/profile", "123", accepted).passed).toBe(true);
  });

  it("blocks a member who withdrew the voice consent after accepting", () => {
    const withdrawn = (terms: ReturnType<typeof createTermsStore>, voice: ReturnType<typeof createVoiceSampleStore>) => {
      accepted(terms, voice);
      voice.decide({ discordUserId: "123", displayName: "Ana" }, "declined");
    };
    expect(run("/api/profile", "123", withdrawn).passed).toBe(false);
  });

  it("leaves visitors who are not signed in to the other checks", () => {
    expect(run("/api/profile", null).passed).toBe(true);
  });
});
