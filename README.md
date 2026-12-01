# ft_transcendence

A real-time **Pong** platform with chat and tournaments. Built for the **42** curriculum and deployed as Docker microservices behind a **Traefik** reverse proxy.

## Features

| Area | Description |
|------|-------------|
| **Authentication** | **42 Intra** OAuth, local registration, JWT/cookie sessions, **2FA** (TOTP) |
| **Gameplay** | Browser **Pong** (Canvas), match invites, local and online play |
| **Tournaments** | Create tournaments, invite players, brackets and match flow |
| **Social** | Real-time chat (**Socket.IO**), friends, blocks, notifications |
| **Profile** | Avatar, display name, match history, preferred UI language |
| **i18n** | French, English, and Spanish UI |
| **Observability** | **Prometheus** + **Grafana**, centralized logging via **ELK** (Elasticsearch, Logstash, Kibana) |

## Architecture

```text
Client (React + Vite)
        │
        ▼
   Traefik (TLS, routing)
        │
        ├── webapp        — frontend
        ├── auth          — users, 42 OAuth, 2FA
        ├── chat          — WebSockets, chat, game invites
        ├── tournament    — tournament API
        ├── prometheus / grafana
        └── elk           — elasticsearch, logstash, kibana
```

Stack:

- **Frontend:** React 19, TypeScript, Vite, React Router, Socket.IO client, Ionic UI
- **Backend:** Node.js, Fastify, SQLite (better-sqlite3), Socket.IO
- **Infrastructure:** Docker Compose, Traefik v3, TLS (local certificates)

## How the project works

The following sections explain how components connect and what each layer does in a typical flow: sign-in → home → chat / play / tournament.

### End-to-end data flow

```mermaid
sequenceDiagram
    participant B as Browser (webapp)
    participant T as Traefik
    participant A as auth
    participant C as chat
    participant Tr as tournament

    B->>T: HTTPS /auth/session (cookie appToken)
    T->>A: proxy /auth/*
    A-->>B: profile, 2FA flags

    B->>T: WSS /chat/socket.io
    T->>C: WebSocket upgrade
    C-->>B: users:online, messages, game:start

    B->>T: REST /tournament/*
    T->>Tr: JWT from cookie
    Tr-->>B: bracket, match history
```

The browser always talks to a single origin (`https://localhost:8443`). Traefik routes by path prefix to the right container and terminates TLS. The `appToken` cookie (JWT) is shared by HTTP services and Socket.IO middleware.

---

### Traefik (reverse proxy)

**Purpose:** single entry point, HTTPS, routing by `Host` and `PathPrefix`.

**Behavior:**

- Containers **auth**, **chat**, **tournament**, **webapp**, **grafana**, **prometheus**, and **kibana** register via Docker labels (`traefik.enable=true`, `PathPrefix` rules).
- TLS is defined in `reverse-proxy/dynamics/tls.yml` (certificates under `reverse-proxy/certs/`).
- HTTP on port 8082 is redirected globally to HTTPS (8443 externally).
- Access logs and Prometheus metrics (with router labels) are enabled; sensitive routes such as Kibana can use Basic Auth (`reverse-proxy/auth/kibana.htpasswd`).

**Why it matters:** the frontend can call `fetch('https://localhost:8443/auth/...')` and `io('https://localhost:8443', { path: '/chat/socket.io' })` without cross-origin issues — the browser sees one site.

---

### `auth` service (port 3001, prefix `/auth`)

**Purpose:** accounts, sessions, 42 OAuth, 2FA, profile, internal user list for chat.

**Storage:** SQLite (`auth.db` in volume `auth-data`), schema in `server/services/auth/db/schema.sql`.

**42 Intra sign-in:**

1. `GET /auth/42/login` generates `state`, stores it in memory (~5 min TTL), redirects to `api.intra.42.fr/oauth/authorize`.
2. `GET /auth/callback` validates `state`, exchanges `code` for a token, calls `/v2/me`, creates or updates the user (`createIntraUser`).
3. Sets JWT `appToken` in an `httpOnly`, `secure`, `sameSite: lax` cookie. Payload includes `id`, `login`, `displayName`, and **`twofaPassed`** — `false` when 2FA is enabled but not verified yet.

**Local registration / login:** dedicated routes with bcrypt password hashing, separate from Intra id.

**Session:**

- `GET /auth/session` — reads the cookie, returns public user fields and 2FA status.
- `POST /auth/logout` — clears the cookie.

**2FA (TOTP):**

- `POST /auth/2fa/setup` — secret + QR (otplib, qrcode).
- `POST /auth/2fa/verify` — confirms code, enables 2FA, refreshes JWT with `twofaPassed: true`.
- Until `twofaPassed === true`, chat **rejects** WebSocket connections (see chat middleware).

**Profile:** avatar upload (multipart), `displayName`, language (`PATCH /auth/language`: `fr` | `en` | `es`). Static avatars are served under `/auth/avatars/`.

**Chat integration:** chat periodically calls internal `GET /auth/internal/users` (header `x-internal: chat`) and upserts users into its own DB (`authSync.ts`) so the chat user list does not hit auth on every UI action.

**Metrics:** `GET /auth/metrics` (Prometheus), DB file size polling.

---

### `chat` service (port 3002, WebSocket `/chat/socket.io`)

**Purpose:** real-time social layer — online status, friends, blocks, DMs, game invites, tournament signals.

**Stack:** Fastify + **Socket.IO** on the same HTTP server; separate SQLite for messages, relationships, and invites.

**Socket authentication (`authenticateSocket`):**

- JWT from `handshake.auth.token` or `appToken` cookie.
- Verified with `JWT_SECRET`; requires `twofaPassed === true`.

**Connection registry (`socketRegistry`):**

- Multiple tabs per user — multiple `socket.id` values per `userId`.
- Connect/disconnect broadcasts `users:online`.

**Event handlers (`handlers/`):**

| Area | Events (examples) | Behavior |
|------|-------------------|----------|
| User list | `users:list` | Local DB snapshot + friendship status + pending game invite + `online` |
| Friends | `friend:*` | Request / accept / decline (bidirectional `relationships`) |
| Blocks | `block:*` | Blocks prevent messaging and can hide history |
| Messages | `messages:load`, `message:send` | 1:1 history in SQLite, deliver to all recipient sockets, 1000 char limit |
| Game | `game:invite`, `game:invite:accept`, … | Persist invite; on accept → `game:start` to both players |
| Tournament signal | `tournament:nextMatch` | Notify participants about the next pairing |

**Auth sync:** every 5s `syncUsersFromAuth()`; new users trigger `user:new`.

**Metrics:** WS connect/disconnect and message counters on `GET /chat/metrics`.

> **Note:** Pong physics are **not** simulated on chat. Chat coordinates *who plays whom* and delivers events; the match runs in the browser (see webapp).

---

### `tournament` service (port 3003, prefix `/tournament`)

**Purpose:** tournament lifecycle, brackets, tournament invitations, **persistent match history** (casual and tournament games).

**Storage:** SQLite (volume `tournament_data`), `TournamentManager` + `TournamentRepository`.

**Tournament lifecycle:**

1. **Create** — `POST /tournament/` (cookie JWT required); organizer joins as a participant.
2. **Recruiting** — `WAITING_FOR_PLAYERS`, invitations via manager API (`sendInvitation` / `respondToInvitation`), up to **8** players in logic.
3. **Start** — with ≥2 participants, `startTournament` runs `generateBracket`, persists matches as `SCHEDULED`.
4. **Play** — frontend (`useTournament`) refreshes state, opens `GameArea` for pair A vs B; on win, bracket APIs advance scores and rounds.
5. **Finish** — tournament `completed`; history retained.

**Match history (REST):**

- `GET /tournament/match-history` — matches for the current user.
- `GET /tournament/match-history/stats?userId=` — wins/losses.
- `POST /tournament/match-history/normal/complete` — after casual play (vs AI or invited opponent); requires `sourceMatchId` for idempotency.
- `POST /tournament/match-history/tournament/complete` — after a bracket match linked to `tournamentId` and `matchId`.

**Security:** most mutating routes use `preHandler: authenticate` — JWT from cookie only, same as auth.

---

### `webapp` frontend

**Purpose:** React 19 + Vite SPA; routes in `App.tsx`: login, register, 2FA, home (`/home`).

**Home page (`homePage.tsx`) — application hub:**

1. On load — `GET /auth/session`; redirect to `/` if unauthenticated.
2. `connectSocket()` — long-lived WebSocket to chat.
3. Layout: **GameBox** (cards: vs AI, random/opponent, tournament), **ChatBox**, **TournamentList**, settings and history modals.

**Hooks:**

- `useTournament` — tournament REST + socket events (`game:start`, `tournament:nextMatch`), bracket and active match state.
- `useGameInvites` — game invite lifecycle from chat.
- `useMatchHistory` — history from tournament API.
- `LanguageContext` — translation keys (`fr` / `en` / `es`), language from user profile.

**Game UI (`GameArea` → `startPong`):**

- Mounts `<canvas>`, runs requestAnimationFrame loop.
- Pauses on tab blur, settings, or next-match tournament notification.
- `onGameEnd` posts results to `tournament/match-history/.../complete`.

---

### Pong engine (`webapp/src/components/pong/`)

**Purpose:** client-side arcade Pong simulation.

**Pieces:**

- `GameField`, `Player`, `Ball` — geometry and rendering.
- `GameEngine` — physics with ~120 Hz substeps, wall/paddle collisions, win at **3** points (`WIN_SCORE`).
- `AIController` — vs AI mode (right paddle).

**Modes (`GameCardType`):**

| Mode | Controls | Description |
|------|----------|-------------|
| `AI` | W/S vs AI | Single player vs bot |
| `Invite` | W/S and arrows | Local pair simulation (after invite accept both clients get `game:start` and run locally) |
| `Random` | same as Invite | Hook for random opponent |

On victory the UI shows **ELO** recomputation (`main.ts`, ranks Noob/Mid/Pro). Persistence of rating depends on your branch (ELO helpers also exist under `server/services/matches`).

---

### Monitoring (Prometheus + Grafana)

**Prometheus** scrapes:

- itself (`/prometheus/metrics`),
- **node-exporter** (host),
- **Traefik** (`/metrics` on the dashboard port),
- **auth** and **chat** (`/auth/metrics`, `/chat/metrics`).

Data lives in `monitoring/data/prometheus` (30d retention). **Grafana** is provisioned from `monitoring/grafana/` (Auth, Chat, SQLite dashboards, etc.), served under `/grafana`.

---

### ELK logging stack

**Log pipeline:**

1. **auth**, **chat**, and **webapp** containers use Docker **GELF** logging → UDP `127.0.0.1:12201`.
2. **Logstash** ingests GELF, parses JSON from `message`, adds `project` and `env` tags.
3. **Elasticsearch** indexes into `ft-transcendance-logs-YYYY.MM.dd` (ILM ~7 days in `ELK/policies/`).
4. **Kibana** search/UI at `https://localhost:8443/kibana` (Basic Auth via Traefik).

`make elk-import` / `make elk-export` move saved Kibana objects (dashboards, index patterns) between environments.

---

### Game invite interaction

```mermaid
sequenceDiagram
    participant A as Player A (browser)
    participant C as chat (Socket.IO)
    participant B as Player B (browser)
    participant Tr as tournament

    A->>C: game:invite { targetId: B }
    C->>B: game:invite
    B->>C: game:invite:accept { inviteId }
    C->>A: game:start
    C->>B: game:start
    Note over A,B: GameArea / startPong locally
    A->>Tr: POST match-history/normal/complete
    B->>Tr: POST match-history/normal/complete (same sourceMatchId)
```

The client creates `sourceMatchId` when the session starts so duplicate reports do not corrupt stats (server-side checks).

---

### `server/services/matches` directory

Contains **matchmaking** and **ELO** utilities (`elo.ts`, `matchmaking.ts`). The current `docker-compose.yml` does not run a separate matches container: some logic lives on the client, and match persistence goes through **tournament**. You can extract this into its own microservice later.

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) and Docker Compose v2
- **GNU Make** and **bash** (`Makefile` targets assume Linux / WSL / Git Bash)
- Root **`.env`** file (secrets and URLs are not committed)
- **`reverse-proxy/certs`** with TLS certificates for `localhost`
- **`reverse-proxy/auth`** (including `kibana.htpasswd` for Kibana Basic Auth)
- **`DOCKER_SOCK`** in `.env` (Docker socket path, e.g. `/var/run/docker.sock`)

### 42 OAuth

In your [Intra OAuth application](https://profile.intra.42.fr/oauth/applications), set the redirect URI to match `REDIRECT_URI` in `.env` (typically `https://localhost:8443/auth/callback`).

### Environment variables

The full set depends on your `.env`. You will need at least:

- `CLIENT_ID`, `CLIENT_SECRET`, `REDIRECT_URI` — 42 OAuth
- `JWT_SECRET`, `COOKIE_SECRET` — sessions and tokens
- `FRONTEND_URL` — frontend base URL (e.g. `https://localhost:8443`)
- `DOCKER_SOCK` — Docker socket for Traefik
- `GF_ADMIN_USER`, `GF_ADMIN_PASSWORD` — Grafana
- `ELASTIC_PASSWORD`, `KIBANA_SYSTEM_PASSWORD`, `KIBANA_URL`, `KIBANA_USER`, `KIBANA_PASS`, `KIBANA_EXPORT_FILE` — ELK / Kibana

## Quick start

### Install dependencies (local dev without rebuilding all images)

```bash
make install
```

Installs npm packages in `webapp` and in `auth`, `chat`, and `tournament` services.

### Run the full stack

```bash
# Full workflow: install, .env/certs (see your Makefile), build, up, Kibana dashboard import
make all
```

Or manually:

```bash
docker compose -p ft_transcendance -f docker-compose.yml up --build -d
make wait-kibana
make elk-import
```

### Stop and clean up

```bash
make down          # stop containers
make vclean        # down + remove volumes
make fclean        # stop and prune unused containers/images
```

Logs: `make logs`, status: `make ps`.

## URLs after startup

| Service | URL |
|---------|-----|
| App (HTTPS) | https://localhost:8443 |
| HTTP (redirects to HTTPS) | http://localhost:8082 |
| Traefik dashboard | http://localhost:8081 |
| Vite dev (direct container port) | http://localhost:5173 |
| Grafana | https://localhost:8443/grafana |
| Prometheus | https://localhost:8443/prometheus |
| Kibana | https://localhost:8443/kibana |

APIs are routed via Traefik under `/auth`, `/chat`, and `/tournament`.

## Repository layout

```text
ft_transcendence/
├── webapp/                 # React application
├── server/services/
│   ├── auth/               # Authentication service
│   ├── chat/               # Chat and real-time
│   └── tournament/         # Tournaments
├── reverse-proxy/          # TLS, Traefik dynamic config
├── monitoring/             # Prometheus, Grafana
├── ELK/                    # Logstash, index policies, Kibana scripts
├── docker-compose.yml
└── Makefile
```

Matchmaking and ELO-related code may live under `server/services/matches` (check your branch for compose integration).

## Development

- The frontend container runs `npm run dev` with hot reload (`src` and `vite.config.ts` are mounted).
- Build frontend: `cd webapp && npm run build`.
- Lint: `cd webapp && npm run lint`.

Kibana saved objects:

```bash
make elk-export
make elk-import
```

## Security

- Do not commit `.env`, OAuth secrets, or files under `reverse-proxy/auth` to public repos.
- Use self-signed certificates for local dev; trust `localhost` in your browser when prompted.

## Documentation languages

- English (this file)
- [Русский](README.ru.md)

## License

Educational project; usage terms follow your 42 campus policy.