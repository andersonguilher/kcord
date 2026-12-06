import { useCallback, useEffect, useState } from "react";
import { TERMS_VERSION, type TermsStatus } from "../../shared/terms";

/** The terms every signed-in member accepts once per version. */
export function useTerms(authenticated: boolean) {
  const [status, setStatus] = useState<TermsStatus | null>(null);

  useEffect(() => {
    if (!authenticated) {
      setStatus(null);
      return;
    }
    let active = true;
    void fetch("/api/terms", { cache: "no-store", credentials: "same-origin" })
      .then((response) => response.ok ? response.json() as Promise<TermsStatus> : null)
      .then((result) => { if (active && result) setStatus(result); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [authenticated]);

  const accept = useCallback(async () => {
    const response = await fetch("/api/terms/accept", {
      method: "POST",
      body: JSON.stringify({ version: TERMS_VERSION }),
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
    });
    const result = await response.json().catch(() => null) as (TermsStatus & { error?: string }) | null;
    if (!response.ok || !result) throw new Error(result?.error || "Não foi possível salvar o aceite.");
    setStatus(result);
  }, []);

  return {
    status,
    /** Known to be pending: the screen blocks the app until accepted. */
    required: Boolean(status?.required),
    accept,
  };
}
