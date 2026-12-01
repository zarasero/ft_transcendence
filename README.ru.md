# ft_transcendence

Веб-платформа для игры в Pong в реальном времени, общения и турниров. Проект разработан в рамках учебной программы **42** и развёрнут как набор микросервисов в Docker за reverse-proxy **Traefik**.

## Возможности

| Область | Описание |
|--------|----------|
| **Аутентификация** | Вход через OAuth **42 Intra**, локальная регистрация, сессии на JWT и cookies, **2FA** (TOTP) |
| **Игра** | Классический **Pong** в браузере (Canvas), приглашения на матч, локальный и сетевой режим |
| **Турниры** | Создание турниров, приглашение игроков, сетка и управление матчами |
| **Социальное** | Чат в реальном времени (**Socket.IO**), друзья, блокировки, уведомления |
| **Профиль** | Аватар, отображаемое имя, история матчей, предпочитаемый язык интерфейса |
| **Локализация** | Интерфейс: французский, английский, испанский |
| **Наблюдаемость** | **Prometheus** + **Grafana**, централизованные логи **ELK** (Elasticsearch, Logstash, Kibana) |

## Архитектура

```text
Клиент (React + Vite)
        │
        ▼
   Traefik (TLS, маршрутизация)
        │
        ├── webapp        — фронтенд
        ├── auth          — пользователи, 42 OAuth, 2FA
        ├── chat          — WebSocket, чат, игровые приглашения
        ├── tournament    — API турниров
        ├── prometheus / grafana
        └── elk           — elasticsearch, logstash, kibana
```

Стек:

- **Фронтенд:** React 19, TypeScript, Vite, React Router, Socket.IO client, Ionic UI
- **Бэкенд:** Node.js, Fastify, SQLite (better-sqlite3), Socket.IO
- **Инфраструктура:** Docker Compose, Traefik v3, TLS (локальные сертификаты)

## Как устроен проект

Ниже — как части системы связаны между собой и что делает каждый слой в типичном сценарии: вход → главная страница → чат/игра/турнир.

### Сквозной поток данных

```mermaid
sequenceDiagram
    participant B as Браузер (webapp)
    participant T as Traefik
    participant A as auth
    participant C as chat
    participant Tr as tournament

    B->>T: HTTPS /auth/session (cookie appToken)
    T->>A: проксирование /auth/*
    A-->>B: профиль, флаги 2FA

    B->>T: WSS /chat/socket.io
    T->>C: upgrade WebSocket
    C-->>B: users:online, сообщения, game:start

    B->>T: REST /tournament/*
    T->>Tr: JWT из cookie
    Tr-->>B: сетка, история матчей
```

Браузер всегда обращается к одному origin (`https://localhost:8443`). Traefik по префиксу пути направляет трафик в нужный контейнер и терминирует TLS. Cookie `appToken` (JWT) читается и HTTP-сервисами, и Socket.IO middleware.

---

### Traefik (reverse-proxy)

**Роль:** единая точка входа, HTTPS, маршрутизация по `Host` и `PathPrefix`.

**Как работает:**

- Контейнеры **auth**, **chat**, **tournament**, **webapp**, **grafana**, **prometheus**, **kibana** регистрируются через Docker labels (`traefik.enable=true`, правила `PathPrefix`).
- TLS задаётся файлом `reverse-proxy/dynamics/tls.yml` (сертификаты из `reverse-proxy/certs/`).
- HTTP на порту 8082 принудительно редиректится на HTTPS (8443 снаружи).
- Включены access log, встроенные метрики Prometheus с роутерами, опциональный Basic Auth для чувствительных путей (например Kibana через `reverse-proxy/auth/kibana.htpasswd`).

**Практический смысл:** фронтенд может вызывать `fetch('https://localhost:8443/auth/...')` и `io('https://localhost:8443', { path: '/chat/socket.io' })` без CORS между разными портами — для браузера это один сайт.

---

### Сервис `auth` (порт 3001, префикс `/auth`)

**Роль:** учётные записи, сессии, OAuth 42, 2FA, профиль, внутренняя выдача списка пользователей для chat.

**Хранение:** SQLite (`auth.db` в volume `auth-data`), схема в `server/services/auth/db/schema.sql`.

**Вход через 42 Intra:**

1. `GET /auth/42/login` генерирует `state`, сохраняет его в памяти (TTL ~5 мин) и редиректит на `api.intra.42.fr/oauth/authorize`.
2. `GET /auth/callback` проверяет `state`, обменивает `code` на токен, запрашивает `/v2/me`, создаёт или обновляет пользователя (`createIntraUser`).
3. В cookie выставляется JWT `appToken` (`httpOnly`, `secure`, `sameSite: lax`). В payload: `id`, `login`, `displayName`, **`twofaPassed`** — `false`, если включена 2FA и пользователь ещё не прошёл проверку.

**Локальная регистрация / логин:** отдельные маршруты с хешированием пароля (bcrypt), без привязки к Intra id.

**Сессия:**

- `GET /auth/session` — читает cookie, возвращает публичные поля пользователя и статус 2FA.
- `POST /auth/logout` — очищает cookie.

**2FA (TOTP):**

- `POST /auth/2fa/setup` — секрет + QR (otplib, qrcode).
- `POST /auth/2fa/verify` — подтверждение кода, включение 2FA, обновление JWT с `twofaPassed: true`.
- Пока `twofaPassed === false`, chat **отклоняет** WebSocket-подключение (см. middleware в chat).

**Профиль:** загрузка аватара (multipart), смена `displayName`, язык (`PATCH /auth/language`: `fr` | `en` | `es`). Статические аватары отдаются с префикса `/auth/avatars/`.

**Интеграция с chat:** периодически chat вызывает внутренний `GET /auth/internal/users` (заголовок `x-internal: chat`) и синхронизирует снимок пользователей в свою БД (`authSync.ts`), чтобы список в чате не требовал постоянных запросов к auth.

**Метрики:** `GET /auth/metrics` (Prometheus), опрос размера файла БД.

---

### Сервис `chat` (порт 3002, WebSocket `/chat/socket.io`)

**Роль:** real-time социальный слой — онлайн-статусы, друзья, блокировки, личные сообщения, приглашения в игру, сигналы турнира.

**Стек:** Fastify + **Socket.IO** на том же HTTP-сервере; отдельный SQLite для сообщений, связей, инвайтов.

**Аутентификация сокета (`authenticateSocket`):**

- JWT из `handshake.auth.token` или cookie `appToken`.
- Проверка подписи `JWT_SECRET`, обязательно `twofaPassed === true`.

**Реестр подключений (`socketRegistry`):**

- Один пользователь может иметь несколько вкладок — хранится набор `socket.id` на `userId`.
- При connect/disconnect рассылается `users:online`.

**Обработчики событий (см. `handlers/`):**

| Область | События (примеры) | Поведение |
|--------|-------------------|-----------|
| Список пользователей | `users:list` | Снимок из локальной БД + статус дружбы + pending game invite + `online` |
| Друзья | `friend:*` | Запрос / принятие / отклонение (двусторонние записи в `relationships`) |
| Блокировки | `block:*` | Блок запрещает сообщения и может скрывать историю |
| Сообщения | `messages:load`, `message:send` | История 1:1 в SQLite, доставка на все сокеты получателя, лимит 1000 символов |
| Игра | `game:invite`, `game:invite:accept`, … | Инвайт в БД; при accept — `game:start` обоим игрокам |
| Турнир (сигнал) | `tournament:nextMatch` | Уведомление участников о следующей паре |

**Синхронизация с auth:** каждые 5 с `syncUsersFromAuth()`; при появлении новых пользователей — broadcast `user:new`.

**Метрики:** счётчики WS connect/disconnect и сообщений на `GET /chat/metrics`.

> **Важно:** физика Pong **не** считается на сервере chat. Chat координирует *кто с кем играет* и доставляет события; сам матч выполняется в браузере (см. webapp).

---

### Сервис `tournament` (порт 3003, префикс `/tournament`)

**Роль:** жизненный цикл турниров, сетка, приглашения в турнир, **постоянная история матчей** (и обычных игр, и турнирных).

**Хранение:** SQLite (volume `tournament_data`), менеджер `TournamentManager` + `TournamentRepository`.

**Жизненный цикл турнира:**

1. **Создание** — `POST /tournament/` (нужна cookie JWT), организатор становится участником.
2. **Набор игроков** — статус `WAITING_FOR_PLAYERS`, приглашения через API менеджера (`sendInvitation` / `respondToInvitation`), лимит участников в логике — до **8** игроков.
3. **Старт** — при ≥2 участниках `startTournament`: `generateBracket` строит сетку, матчи пишутся в БД со статусом `SCHEDULED`.
4. **Проведение** — фронтенд (`useTournament`) опрашивает и обновляет состояние, запускает `GameArea` для пары A vs B; при победе вызывается API продвижения по сетке (менеджер обновляет счёт и следующий раунд).
5. **Завершение** — статус турнира `completed`, история сохраняется.

**История матчей (REST):**

- `GET /tournament/match-history` — список матчей текущего пользователя.
- `GET /tournament/match-history/stats?userId=` — wins/losses.
- `POST /tournament/match-history/normal/complete` — после обычной игры (vs AI или приглашённый соперник); требует `sourceMatchId` (идемпотентность).
- `POST /tournament/match-history/tournament/complete` — после турнирного матча с привязкой к `tournamentId` и `matchId`.

**Безопасность:** большинство mutating-роутов с `preHandler: authenticate` — JWT только из cookie, как в auth.

---

### Фронтенд `webapp`

**Роль:** SPA на React 19 + Vite; маршруты в `App.tsx`: логин, регистрация, 2FA, главная (`/home`).

**Главная страница (`homePage.tsx`) — центр приложения:**

1. При загрузке — `GET /auth/session`; при отсутствии сессии редирект на `/`.
2. `connectSocket()` — единственное долгоживущее WebSocket-подключение к chat.
3. UI разделён на **GameBox** (карточки: vs AI, случайный/opponent, турнир), **ChatBox**, **TournamentList**, модалки настроек и истории.

**Хуки:**

- `useTournament` — REST к tournament + socket-события (`game:start`, `tournament:nextMatch`), состояние сетки и активного матча.
- `useGameInvites` — жизненный цикл приглашения в игру из чата.
- `useMatchHistory` — загрузка истории с tournament API.
- `LanguageContext` — переводы ключей (`fr` / `en` / `es`), язык из профиля пользователя.

**Игровой UI (`GameArea` → `startPong`):**

- Монтирует `<canvas>`, запускает игровой цикл requestAnimationFrame.
- Пауза при blur вкладки, настройках, уведомлении о следующем турнирном матче.
- По окончании матча `onGameEnd` шлёт результат на `tournament/match-history/.../complete`.

---

### Движок Pong (`webapp/src/components/pong/`)

**Роль:** клиентская симуляция аркадного Pong.

**Компоненты:**

- `GameField`, `Player`, `Ball` — геометрия и отрисовка.
- `GameEngine` — физика: субшаги ~120 Hz, столкновения со стенами и ракетками, победа при **3** очках (`WIN_SCORE`).
- `AIController` — режим vs AI (управление правой ракеткой).

**Режимы (`GameCardType`):**

| Режим | Управление | Описание |
|-------|------------|----------|
| `AI` | W/S vs AI | Один игрок против бота |
| `Invite` | W/S и стрелки | Локальная симуляция пары (после accept инвайта оба клиента получают `game:start` и играют у себя) |
| `Random` | как Invite | Заготовка под случайного соперника |

После победы на экране показывается пересчёт **ELO** (формула в `main.ts`, ранги Noob/Mid/Pro) — отображение для игрока; сохранение рейтинга зависит от вашей ветки (логика ELO также есть в `server/services/matches`).

---

### Мониторинг (Prometheus + Grafana)

**Prometheus** собирает:

- себя (`/prometheus/metrics`),
- **node-exporter** (хост),
- **Traefik** (`/metrics` на dashboard-порту),
- **auth** и **chat** (`/auth/metrics`, `/chat/metrics`).

Данные хранятся в volume `monitoring/data/prometheus` (retention 30d). **Grafana** провизионится из `monitoring/grafana/` (дашборды Auth, Chat, SQLite и др.), доступ с subpath `/grafana`.

---

### Стек логирования ELK

**Поток логов:**

1. Контейнеры **auth**, **chat**, **webapp** используют драйвер Docker **GELF** → UDP `127.0.0.1:12201`.
2. **Logstash** принимает GELF, парсит JSON из поля `message`, добавляет теги `project`, `env`.
3. **Elasticsearch** индексирует в `ft-transcendance-logs-YYYY.MM.dd` (политика ILM ~7 дней в `ELK/policies/`).
4. **Kibana** — поиск и визуализация на `https://localhost:8443/kibana` (Basic Auth через Traefik).

Скрипты `make elk-import` / `make elk-export` переносят сохранённые объекты Kibana (дашборды, index patterns) между средами.

---

### Взаимодействие: приглашение в игру

```mermaid
sequenceDiagram
    participant A as Игрок A (браузер)
    participant C as chat (Socket.IO)
    participant B as Игрок B (браузер)
    participant Tr as tournament

    A->>C: game:invite { targetId: B }
    C->>B: game:invite
    B->>C: game:invite:accept { inviteId }
    C->>A: game:start
    C->>B: game:start
    Note over A,B: GameArea / startPong локально
    A->>Tr: POST match-history/normal/complete
    B->>Tr: POST match-history/normal/complete (с тем же sourceMatchId)
```

`sourceMatchId` создаётся на клиенте при старте сессии, чтобы дублирующие отчёты не ломали статистику (проверка на сервере).

---

### Каталог `server/services/matches`

Содержит утилиты **matchmaking** и **ELO** (`elo.ts`, `matchmaking.ts`). В текущем `docker-compose.yml` отдельного контейнера matches нет: часть логики дублируется на клиенте, а персистентность матчей идёт через **tournament**. При расширении проекта этот сервис можно вынести в отдельный микросервис.

## Требования

- [Docker](https://docs.docker.com/get-docker/) и Docker Compose v2
- **GNU Make** и **bash** (цели `Makefile` рассчитаны на Linux / WSL / Git Bash)
- Файл **`.env`** в корне репозитория (секреты и URL не коммитятся)
- Каталог **`reverse-proxy/certs`** с TLS-сертификатами для `localhost`
- Каталог **`reverse-proxy/auth`** (в т.ч. `kibana.htpasswd` для Basic Auth Kibana)
- Переменная **`DOCKER_SOCK`** в `.env` (путь к сокету Docker, например `/var/run/docker.sock`)

### OAuth 42

В [настройках приложения Intra](https://profile.intra.42.fr/oauth/applications) укажите redirect URI, совпадающий с `REDIRECT_URI` в `.env` (типично `https://localhost:8443/auth/callback`).

### Пример переменных окружения

Точный список зависит от вашего `.env`. Минимально ожидаются, среди прочего:

- `CLIENT_ID`, `CLIENT_SECRET`, `REDIRECT_URI` — OAuth 42
- `JWT_SECRET`, `COOKIE_SECRET` — сессии и токены
- `FRONTEND_URL` — базовый URL фронтенда (например `https://localhost:8443`)
- `DOCKER_SOCK` — сокет Docker для Traefik
- `GF_ADMIN_USER`, `GF_ADMIN_PASSWORD` — Grafana
- `ELASTIC_PASSWORD`, `KIBANA_SYSTEM_PASSWORD`, `KIBANA_URL`, `KIBANA_USER`, `KIBANA_PASS`, `KIBANA_EXPORT_FILE` — ELK / Kibana

## Быстрый старт

### Установка зависимостей (локальная разработка без полной сборки образов)

```bash
make install
```

Устанавливает npm-зависимости в `webapp` и в сервисах `auth`, `chat`, `tournament`.

### Запуск всего стека

```bash
# Полный цикл: install, .env/сертификаты (см. ваш Makefile), build, up, импорт дашбордов Kibana
make all
```

Или вручную:

```bash
docker compose -p ft_transcendance -f docker-compose.yml up --build -d
make wait-kibana
make elk-import
```

### Остановка и очистка

```bash
make down          # остановить контейнеры
make vclean        # down + удалить volumes
make fclean        # остановка и очистка неиспользуемых контейнеров/образов
```

Просмотр логов: `make logs`, статус: `make ps`.

## Доступ после запуска

| Сервис | URL |
|--------|-----|
| Приложение (HTTPS) | https://localhost:8443 |
| HTTP (редирект на HTTPS) | http://localhost:8082 |
| Traefik dashboard | http://localhost:8081 |
| Vite dev (прямой порт контейнера) | http://localhost:5173 |
| Grafana | https://localhost:8443/grafana |
| Prometheus | https://localhost:8443/prometheus |
| Kibana | https://localhost:8443/kibana |

API маршрутизируются через Traefik с префиксами `/auth`, `/chat`, `/tournament`.

## Структура репозитория

```text
ft_transcendence/
├── webapp/                 # React-приложение
├── server/services/
│   ├── auth/               # Сервис аутентификации
│   ├── chat/               # Чат и real-time
│   └── tournament/         # Турниры
├── reverse-proxy/          # TLS, динамическая конфигурация Traefik
├── monitoring/             # Prometheus, Grafana
├── ELK/                    # Logstash, политики индексов, скрипты Kibana
├── docker-compose.yml
└── Makefile
```

Код, связанный с матчмейкингом и ELO, может находиться в `server/services/matches` (интеграция с основным compose уточняйте по вашей ветке).

## Разработка

- Фронтенд в Docker запускается с `npm run dev` и hot-reload (смонтированы `src`, `vite.config.ts`).
- Сборка фронтенда: `cd webapp && npm run build`.
- Линтинг: `cd webapp && npm run lint`.

Экспорт/импорт объектов Kibana:

```bash
make elk-export
make elk-import
```

## Безопасность

- Не публикуйте `.env`, ключи OAuth и файлы из `reverse-proxy/auth` в открытых репозиториях.
- Для локальной разработки используйтесь самоподписанными сертификатами; браузер потребует доверие к `localhost`.

## Языки документации

- [English](README.en.md)
- Русский (этот файл)

## Лицензия

Учебный проект; условия использования определяются политикой вашего кампуса 42.