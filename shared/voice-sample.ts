// Voice samples members donate, with explicit consent, to the SkyHub neural voice
// project. Shared so the client stops recording where the server starts accepting.

/** Speech the client collects before sending; pauses between phrases do not count. */
export const VOICE_SAMPLE_SECONDS = 60;
/** The longest sample the server keeps; the client always sends a little over the minimum. */
export const VOICE_SAMPLE_MAX_SECONDS = 120;
/** The client records at its audio context's rate; the server refuses anything above it. */
export const VOICE_SAMPLE_MAX_RATE = 48_000;
/** 16-bit mono at the highest rate for the longest sample, plus room for the header. */
export const VOICE_SAMPLE_MAX_BYTES = VOICE_SAMPLE_MAX_SECONDS * VOICE_SAMPLE_MAX_RATE * 2 + 4096;

/** Public page that explains the project to members. */
export const SKYHUB_VOICE_PROJECT_URL = "https://kafly.com.br/homolog/live";

/** The client reports its count each time it grows by this much speech. */
export const VOICE_SAMPLE_PROGRESS_STEP_SECONDS = 5;

export type VoiceSampleConsent = "accepted" | "declined";

/** What `GET /api/voice-sample` answers for the signed-in member. */
export type VoiceSampleStatus = {
  consent: VoiceSampleConsent | null;
  /** Length of the saved sample, or null while none was sent. */
  seconds: number | null;
  /** Declined before the invitation was reworded: asked once more, never again. */
  askAgain: boolean;
};

/** One member as the owner's panel lists them (`GET /api/admin/voice-samples`). */
export type VoiceSampleAdminEntry = {
  discordUserId: string;
  displayName: string;
  consent: VoiceSampleConsent;
  decidedAt: string;
  /** Present once the sample was received. */
  file: string | null;
  seconds: number | null;
  recordedAt: string | null;
  /** Speech collected in the member's app while the sample is pending; null until it reports. */
  progressSeconds: number | null;
};
