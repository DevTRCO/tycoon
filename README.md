# Tycoon

Multiplayer-Kartenspiel (Tycoon / Daifugō) mit Spielgeld.

- `packages/engine` – Regel-Engine (reines TypeScript, mit Tests)
- `apps/table-server` – Tisch-Server (Cloudflare Durable Object, WebSockets)
- `apps/web` – Oberfläche (Next.js)
- `design/` – Stil- und Kartenentwürfe

## Lokal starten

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

Dann http://localhost:3000 öffnen. Der Tisch-Server läuft auf Port 8787;
eine andere Adresse lässt sich über `NEXT_PUBLIC_TABLE_SERVER` setzen.

## Prüfen

```bash
npm test
```

```bash
npm run typecheck
```
