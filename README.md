# Tycoon

Multiplayer-Kartenspiel (Tycoon / Daifugō) mit Spielgeld. Chips kann man weder kaufen noch auszahlen.

## Aufbau

| Ordner | Aufgabe |
| --- | --- |
| `packages/engine` | Regel-Engine: reines TypeScript, keine Abhängigkeiten |
| `packages/protocol` | Nachrichten zwischen Browser und Tisch-Server, signierte Tickets |
| `packages/db` | Konten, Chips-Ledger, Match-Buchung (lokal PGlite, online Neon) |
| `apps/table-server` | Tisch-Server: Cloudflare Worker mit einem Durable Object pro Tisch |
| `apps/web` | Oberfläche und API (Next.js): Lobby, Tisch, Konto, Rangliste |
| `design/` | Stil- und Kartenentwürfe |

Der Tisch-Server mischt, prüft jeden Zug und kennt als einziger alle Hände. Die Web-App besitzt die
Datenbank; der Tisch-Server meldet ihr Match-Start und Ergebnis über einen signierten Aufruf.

## Lokal starten

Voraussetzung: Node.js 22 oder neuer.

```bash
npm install
```

In zwei Terminals:

```bash
npm run dev:server
```

```bash
npm run dev:web
```

Dann http://localhost:3000 öffnen. Beim ersten Start werden `apps/web/.env.local` und
`apps/table-server/.dev.vars` aus den Beispieldateien angelegt. Die lokale Datenbank liegt als Datei
unter `apps/web/.data/`; zum Zurücksetzen den Ordner löschen.

Für ein Spiel zu zweit auf einem Rechner: einen privaten Raum öffnen und den Link in einem zweiten
Browser-Profil oder privaten Fenster aufrufen.

## Prüfen

```bash
npm test
```

```bash
npm run typecheck
```

End-to-End-Tests gegen einen laufenden Tisch-Server (ohne `WEB_ORIGIN`, also ohne Buchung der Ergebnisse):

```bash
E2E_SERVER=ws://localhost:8787 npx vitest run apps/table-server
```

## Online

- Spiel: https://tycoon-lake.vercel.app (Vercel, Projekt `tycoon`, Root `apps/web`, baut bei jedem Push auf `main`)
- Tisch-Server: `tycoon-table-server` auf Cloudflare Workers, Veröffentlichen mit `npx wrangler deploy` in `apps/table-server`
- Datenbank: Neon-Projekt `tycoon` (Frankfurt); die Tabellen legt die App beim ersten Zugriff an

Einstellungen (Werte stehen nur bei den Diensten, nie im Repo):

| Wo | Name | Inhalt |
| --- | --- | --- |
| Vercel | `TICKET_SECRET` | langes Zufallsgeheimnis, identisch mit Cloudflare |
| Vercel | `DATABASE_URL` | Neon-Verbindungs-URL (Pooler) |
| Vercel | `NEXT_PUBLIC_TABLE_SERVER` | `wss://…workers.dev` des Tisch-Servers |
| Cloudflare | `TICKET_SECRET` | wie bei Vercel |
| Cloudflare | `WEB_ORIGIN` | Adresse der Vercel-App |

## Test environment (branch `dev`)

Every push to `dev` builds a preview with its own data. Nothing there touches the live game.

| Part | Where |
| --- | --- |
| Web preview | https://tycoon-git-dev-devtrcos-projects.vercel.app |
| Table server | `tycoon-table-server-dev` on Cloudflare |
| Database | Neon branch `dev` |

Deploy the dev table server from `apps/table-server` with `npx wrangler deploy --name tycoon-table-server-dev`.

Art goes into `apps/web/public/art/`. The list of slots and sizes is in `apps/web/public/art/README.md`.
