# Архитектура

## C4: контекст и контейнеры

```mermaid
flowchart TD
  U[Владелец файлов] -->|OIDC Authorization Code| KC[Keycloak]
  U -->|HTTPS / WebSocket| GW[API gateway: NestJS, Node 22]
  Source[Система-источник] -->|HMAC webhook| GW
  GW --> P[(PostgreSQL: пользователи, квоты, задачи, сессии, аудит, outbox)]
  GW --> M[(MongoDB: события с TTL и трассы)]
  GW --> S[(MinIO: закрытые raw / processed)]
  GW --> R[(Redis: состояния SSO, leases, replay, BullMQ, Pub/Sub)]
  R --> W[Media worker: Bun / Elysia]
  W --> P
  W --> M
  W --> S
  GW -->|JWT с отдельной аудиторией + HMAC| W
  GW -->|опционально| TG[Telegram]
```

## Приём и обработка

```mermaid
sequenceDiagram
 participant C as Client
 participant G as Gateway
 participant S as MinIO
 participant P as PostgreSQL
 participant R as Redis / BullMQ
 participant W as Worker
 participant M as MongoDB
 C->>G: JWT + multipart + Idempotency-Key
 G->>R: conditional expiring lock
 G->>P: register staging ID
 G->>S: bounded stream
 G->>P: lock owner; insert task, charge quota, audit, outbox atomically
 G-->>C: 201 (200 for replay)
 G->>R: relay durable job, stable job ID
 R->>W: process (up to 3 attempts)
 W->>S: read, hash, write gzip
 W->>M: upsert trace
 W->>P: final status + terminal event (and DLQ intent on permanent failure)
 G->>R: publish task.events
 R-->>G: notify local sockets
 G-->>C: task.event for own room; attach signed result URL
```

PostgreSQL — источник истины о задаче. Отказ после загрузки, но до коммита оставляет только staging-объект: после часового запаса его уберёт сборщик. Сбой после коммита оставляет outbox, который читается через `FOR UPDATE SKIP LOCKED`; внешний эффект может повториться. Задачи в очереди имеют устойчивый job ID, трассы обновляются по одному task ID, имена объектов детерминированы. Обработчик сверяет потерянные/исчерпанные задания с БД. WebSocket и бот дают уведомления, а не транзакционную гарантию доставки: после переподключения запросите список через API.

## SSO

```mermaid
sequenceDiagram
 participant B as Browser
 participant G as Gateway
 participant K as Keycloak
 B->>G: login
 G-->>B: binding cookie; redirect with PKCE S256, state, nonce
 B->>K: sign in
 K-->>B: redirect with authorization code
 B->>G: callback + binding cookie
 G->>K: exchange code + verifier, fetch JWKS
 G->>G: validate issuer/audience/nonce/signature and upsert account
 G-->>B: internal RS256 access + opaque rotating refresh
```
