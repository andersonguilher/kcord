import express from "express";
import { z } from "zod";
import { TERMS_VERSION, type TermsStatus } from "../shared/terms.ts";
import type { AppStateStore } from "./app-state.ts";

const STATE_KEY = "terms-acceptance";

/** One member's acceptance, keyed by the immutable Discord user ID. */
type TermsRecord = { version: number; acceptedAt: string };

const acceptSchema = z.object({ version: z.number().int() });
const discordIdPattern = /^\d{1,20}$/;

/** Acceptances live in the database; the text itself ships with the client. */
export function createTermsStore(state: AppStateStore) {
  const records = (): Record<string, TermsRecord> => {
    const stored = state.get<Record<string, TermsRecord>>(STATE_KEY);
    return stored && typeof stored === "object" ? stored : {};
  };

  const status = (discordUserId: string): TermsStatus => {
    const accepted = records()[discordUserId]?.version ?? null;
    return { version: TERMS_VERSION, acceptedVersion: accepted, required: accepted === null || accepted < TERMS_VERSION };
  };

  return {
    status,
    accept(discordUserId: string): TermsStatus {
      const all = records();
      all[discordUserId] = { version: TERMS_VERSION, acceptedAt: new Date().toISOString() };
      state.set(STATE_KEY, all);
      return status(discordUserId);
    },
  };
}

export type TermsStore = ReturnType<typeof createTermsStore>;

/** Code the API answers while a member has not accepted the terms. */
export const TERMS_REQUIRED = "terms_required";

/**
 * One agreement covers the terms and the voice sample: a member who has not accepted
 * the current terms, or who withdrew the voice consent, does not use the app.
 */
export function memberMustAccept(
  terms: TermsStore,
  voice: { status(discordUserId: string): { consent: string | null } },
  discordUserId: string,
) {
  return terms.status(discordUserId).required || voice.status(discordUserId).consent !== "accepted";
}

// What a member who has not accepted still needs: reading the session, answering the
// terms and the voice consent, signing in or out, and reporting failures.
const reachableWithoutAcceptance = new Set([
  "/api/health",
  "/api/terms",
  "/api/terms/accept",
  "/api/voice-sample",
  "/api/voice-sample/consent",
  "/api/auth/me",
  "/api/auth/handoff",
  "/api/auth/handoff/claim",
  "/api/discord/status",
  "/api/discord/logout",
  "/api/client-reports",
]);

/** Refuses the API and uploaded files to signed-in members who have not accepted. */
export function requireAcceptedTerms(options: {
  terms: TermsStore;
  voice: { status(discordUserId: string): { consent: string | null } };
  identify: (request: express.Request) => { discordUserId: string } | null;
}): express.RequestHandler {
  return (request, response, next) => {
    const guarded = request.path.startsWith("/api/") || request.path.startsWith("/files/");
    if (!guarded || reachableWithoutAcceptance.has(request.path)) {
      next();
      return;
    }
    const identity = options.identify(request);
    if (identity && memberMustAccept(options.terms, options.voice, identity.discordUserId)) {
      response.status(403).json({ error: TERMS_REQUIRED, message: "Aceite os termos de uso para usar o KCord." });
      return;
    }
    next();
  };
}

type TermsRouterDependencies = {
  store: TermsStore;
  identify: (request: express.Request) => { discordUserId: string } | null;
};

export function createTermsRouter({ store, identify }: TermsRouterDependencies) {
  const router = express.Router();

  const member = (request: express.Request, response: express.Response) => {
    const identity = identify(request);
    if (!identity || !discordIdPattern.test(identity.discordUserId)) {
      response.status(401).json({ error: "Entre com o Discord para continuar." });
      return null;
    }
    return identity;
  };

  router.get("/api/terms", (request, response) => {
    const identity = member(request, response);
    if (!identity) return;
    response.setHeader("Cache-Control", "no-store");
    response.json(store.status(identity.discordUserId));
  });

  router.post("/api/terms/accept", (request, response) => {
    const identity = member(request, response);
    if (!identity) return;
    const parsed = acceptSchema.safeParse(request.body);
    // The member accepts the text they were shown; an outdated screen must not accept a newer one.
    if (!parsed.success || parsed.data.version !== TERMS_VERSION) {
      response.status(409).json({ error: "Os termos foram atualizados. Recarregue o app para lê-los." });
      return;
    }
    response.json(store.accept(identity.discordUserId));
  });

  return router;
}
