# Project status

KCord is a web and Windows community platform for text, voice, files, camera and
screen sharing. It is a local-first MVP in active development, used by one real
community, and not yet a production-ready Discord replacement. See
`docs/ARCHITECTURE.md` for system boundaries and known limits.

## Stack

- Client: React 19, TypeScript, Vite (`src/`).
- Server: Node.js, Express, Socket.IO, SQLite (`server/`), shared event schemas in `shared/`.
- Media: browser WebRTC, peer-to-peer mesh with a coturn relay fallback; selected
  voice channels can use a self-hosted LiveKit SFU instead.
- Audio: DeepFilterNet3 voice filter and a voice activity gate, both on the
  member's device.
- Desktop: Electron shell for Windows with a native per-application audio helper in Rust.

## Quality gates

Run before every change (`docs/WORKFLOW.md` has the full command list):

- `npm run typecheck`, `npm run lint`, `npm test` (unit and hook tests).
- `npm run build` then `npm run test:ui`: a real-browser end-to-end test with two
  fake signed-in users covering chat, private messages, voice with real WebRTC
  audio, camera, screen sharing, audio settings and the owner panel.
- `npm run test:smoke` and the isolated `test:*` integration scripts against a server.
- GitHub Actions runs these on every pull request and push to `main`. `verify` and
  `ui` are required to merge; `ui-livekit` is optional because it fails now and then.

## Service closing (2026-12-06)

The project is being closed. Branch `feat/service-shutdown` adds a reversible
discontinued-service mode (`KAFCORD_SHUTDOWN=1`): the server refuses accounts, API,
files and real-time connections and the client shows a farewell message. It is not
merged or deployed yet; removing the flag brings the service back. See
`docs/ARCHITECTURE.md` and `deploy/README.md`.

## Recent changes (2026-11-29)

- Voice filter that removes non-voice sounds, and a voice activity mode that really
  silences the microphone. Neither applies on iPhone and iPad.
- The owner can upload and delete sound effects (up to 1 MB and 30 seconds);
  playing one again restarts it.
- A screen share without a camera shows a single tile, and starts sharp.
- Patched `multer` and `body-parser`; long browser cache for build assets; nightly
  server backup (`deploy/backup/`).

## Architecture work in progress

1. Safety net (CI, lint, unit tests, shared zod schemas for every socket event): done.
2. Splitting the monoliths: the server is modular. The client's call layer
   (microphone, peer connections, camera, screen sharing and viewing) and the
   chat, audio, push-to-talk, update and admin logic are hooks under `src/hooks`.
   Remaining in `src/App.tsx`: the JSX, auth/profile screens and join/leave orchestration.
3. Durable state in SQLite: done.
4. Replace the peer-to-peer mesh with a self-hosted SFU (LiveKit) behind a per-channel flag.
   Server and client are done and one channel is on trial; it still needs a test with
   several real members before more channels move. See `docs/LIVEKIT.md`.
5. Signed Windows releases built and signed in CI (see `CODE_SIGNING_POLICY.md`).

## Known limitations

- No object storage or database server: SQLite and a local uploads folder.
- Mesh calls degrade with many participants.
- Backups stay on the server's own disk.
- The voice filter has not been measured for processor use on modest computers.
- Phone layouts and iOS background behaviour are only manually tested.
- The Windows installer is not yet code signed, so Windows or antivirus software
  may warn about it.

## Next step

Try the LiveKit channel with several members and fix the intermittent `ui-livekit`
test before moving more channels; then finish the client split (join/leave and the
JSX into components).
