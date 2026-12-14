// New features shown to members once, in a popup, after they sign in.
//
// Every feature released for members gets an entry here, with a picture of it in
// `public/announcements/`. Each member sees each entry once: closing it records the
// entry's id on the server, so it does not come back on another device either.
// Ids are permanent: never reuse or rename one, or members see it again.

export type Announcement = {
  /** Permanent id, lowercase words joined by "-". */
  id: string;
  /** Release day (YYYY-MM-DD). Entries older than ANNOUNCEMENT_DAYS are no longer shown. */
  date: string;
  title: string;
  /** Path of the picture under `public/`, and what it shows for screen readers. */
  image: { src: string; alt: string };
  /** What it is for, in one or two sentences. */
  purpose: string;
  /** Short steps, when there is something to learn. */
  howTo?: string[];
  /** A button that lets the member try it at once. */
  action?: { label: string; command: string };
};

/** How long after its release a feature is still announced. */
export const ANNOUNCEMENT_DAYS = 60;

export const ANNOUNCEMENT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Oldest first: that is the order members see them in. */
export const ANNOUNCEMENTS: Announcement[] = [
  {
    id: "metar-command",
    date: "2026-12-14",
    title: "Tempo dos aeroportos com /metar",
    image: { src: "/announcements/metar-command.png", alt: "Janela de comandos com o METAR de Guarulhos: vento, visibilidade, nuvens, temperatura, QNH e o boletim original." },
    purpose: "Consulte o METAR de qualquer aeroporto sem sair do KCord: vento, visibilidade, nuvens, temperatura e QNH, já traduzidos, junto com o boletim original.",
    howTo: [
      "Digite / na caixa de mensagem (ou em qualquer lugar do app) para abrir os comandos.",
      "Escreva metar e o código ICAO do aeroporto, como /metar SBGR, e tecle Enter.",
      "Só você vê o resultado: nada é enviado ao chat.",
    ],
    action: { label: "Experimentar agora", command: "/metar " },
  },
];

/** The entries still announced on a given day, oldest first. */
export function currentAnnouncements(now = Date.now()) {
  const limit = ANNOUNCEMENT_DAYS * 24 * 60 * 60 * 1000;
  return ANNOUNCEMENTS.filter((entry) => {
    const released = Date.parse(`${entry.date}T00:00:00Z`);
    return released <= now && now - released < limit;
  });
}

/** What `GET /api/announcements` answers: the ids this member already closed. */
export type AnnouncementStatus = { seen: string[] };
