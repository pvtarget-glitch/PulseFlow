# PulseFlow

[![CI](https://github.com/pvtarget-glitch/PulseFlow/actions/workflows/ci.yml/badge.svg)](https://github.com/pvtarget-glitch/PulseFlow/actions/workflows/ci.yml)

Самостоятельно разворачиваемый шлюз событий и файлов. Клиент входит через Keycloak, отправляет файл один раз с ключом идемпотентности и получает статус своей задачи через REST или WebSocket. Результат — закрытый gzip-архив JSON с метриками, контрольной суммой и содержимым файла в Base64.

```mermaid
flowchart LR
  Browser -->|PKCE| KC[Keycloak]
  Browser --> API[NestJS gateway]
  API --> PG[(PostgreSQL: tasks + outbox)]
  API --> S3[(MinIO / external S3)]
  PG --> Relay[Outbox relay]
  Relay --> Q[Redis / BullMQ]
  Q --> W[Bun / Elysia]
  W --> S3
  W --> PG
  W --> M[(MongoDB traces)]
  Relay -->|task.events| API
  API -->|WebSocket / Telegram| Browser
```

## Старт за три команды

Нужны Git, Docker Engine с Compose 2.24.4+, Make, Python 3 и OpenSSL. Порты: 3000, 3002, 4010, 8080, 9000 на loopback. Нужен доступ к реестрам образов при первой сборке.

```sh
git clone https://github.com/pvtarget-glitch/PulseFlow.git
cd PulseFlow
make up
```

**Панель оператора:** [localhost:3002/admin/](http://localhost:3002/admin/). Overview показывает здоровье сервисов и живую ленту. В Tasks & DLQ видны трассы и повторные попытки, в Users & quotas — лимиты, в Audit log — кто и когда их изменил. Вход через Keycloak; для панели нужна роль ADMIN.

Откройте [вход через SSO](http://localhost:3000/api/v1/auth/sso/login). Два тестовых аккаунта: `dev@pulseflow.io` и `admin@pulseflow.io`; пароли генерируются индивидуально в `.local/demo-accounts`. Не используйте эти аккаунты вне локального стенда. Callback возвращает JSON; токены не попадают в URL. В Swagger-совместимых инструментах используйте [контракт](contracts/openapi.yaml), для моков — [Prism](http://localhost:4010/health/live).

```bash
curl -fsS http://localhost:3000/health/ready
read -rsp 'Access token: ' TOKEN; echo
curl -fsS -H "Authorization: Bearer $TOKEN" http://localhost:3000/api/v1/users/me
curl -fsS -H "Authorization: Bearer $TOKEN" -H "Idempotency-Key: demo-001" \
  -F 'file=@README.md;type=text/plain' http://localhost:3000/api/v1/tasks
unset TOKEN
```

Тот же ключ у того же пользователя возвращает существующую задачу и не расходует квоту. Одинаковый ключ разных пользователей не связывает их данные. Ссылка результата действует 120 секунд: запросите карточку задачи повторно, если ссылка истекла.

## Дополнительные режимы

| Задача | Как запустить |
|---|---|
| Внешний S3 вместо встроенного MinIO | [Профиль провайдера](compose.external-s3.yml) и [обязательные переменные](docs/adr/006-external-s3-compatibility.md) |
| Проверка HTTPS от входа до скачивания | `make staging-verify`; отдельные тома, realm без демопользователей, локальный CA и порт 8443 |
| Согласованный backup / восстановление | `make backup` приостанавливает staging на время снимка; `make restore` требует точную пустую цель и доверенную SHA-256. [Порядок действий](docs/runbook.md) |
| Метрики и Grafana | `make observe` → [localhost:3003](http://localhost:3003); данные только для авторизованных |
| Нагрузка и отказ worker | [Методика, границы и результаты](docs/benchmarks.md). Только одноразовый стенд CI |

- [Что подтверждено и что не проверялось](docs/acceptance.md)
- [Архитектура и последовательности](docs/architecture.md) · [Модель угроз](docs/security.md)
- [Эксплуатация, восстановление, ротация ключей](docs/runbook.md) · [ADR](docs/adr/)
- [Контракты событий](contracts/asyncapi.yaml) · [CI и тесты](.github/workflows/ci.yml) · [Изменения](CHANGELOG.md)

`make down` останавливает стенд без удаления данных. Compose предназначен для локальной приёмки, а не для публикации открытого стенда. Обязательные действия для внешнего развёртывания перечислены в runbook.
