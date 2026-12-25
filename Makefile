.PHONY: up down gen test lint check e2e
up:
	sh infra/scripts/bootstrap.sh
	docker compose up --build --wait --wait-timeout 420
down:
	docker compose down
gen:
	npm run codegen
test:
	npm test
lint:
	npm run lint
check:
	npm run check
e2e:
	npm run e2e

.PHONY: staging-up staging-verify staging-down
staging-up:
	sh scripts/staging-up.sh
staging-verify:
	sh scripts/verify-https-staging.sh
staging-down:
	sh scripts/staging-compose.sh down

.PHONY: backup restore
backup:
	sh scripts/backup.sh
restore:
	sh scripts/restore.sh "$(BACKUP)" --target "$(TARGET)" --sha256 "$(SHA256)"

.PHONY: observe
observe:
	sh infra/scripts/bootstrap.sh
	docker compose -f docker-compose.yml -f compose.observability.yml up -d --build --wait
