# ADR-001: contract-first-openapi

Статус: принято.

HTTP задаётся OpenAPI 3.1, фоновые сообщения — AsyncAPI. JSON-синтаксис допустим в YAML 1.2. TypeScript строится openapi-typescript, а CI сравнивает артефакт с Git. Prism отвечает только на 4010 и не заменяет тест на работающих сервисах.
