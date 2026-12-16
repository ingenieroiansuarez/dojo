# Desarrollo local (V0 Foundation)

Requisitos: Node 22 (>=22.12), Corepack, Docker, Python 3.10+. En Windows usar WSL2 + Docker Desktop.

```bash
corepack enable                 # activa pnpm 10.34.9 (packageManager)
pnpm install --frozen-lockfile
cp .env.example .env            # y genera AUTH_DEMO_SECRET: openssl rand -base64 48
pnpm --filter @mas/vc build && pnpm --filter @mas/vc keygen >> .env   # llave demo del emisor de credenciales (E01-03)
pnpm db:up                      # Postgres+pgvector y Redis en 127.0.0.1
pnpm db:migrate                 # idempotente; crea el rol runtime no-owner de DATABASE_URL
pnpm db:seed                    # datos ficticios; solo MAS_ENV local|test|demo; publica la llave del emisor
pnpm dev                        # api :3001, web :3000, expo
```

Verificación (lo mismo que CI):

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm build && pnpm test
python -m unittest discover -s 18_TESTING -v
pnpm test:integration           # requiere db:up + db:migrate + db:seed
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:v8.28.0 detect --source /repo --redact --no-banner --config /repo/.gitleaks.toml
pnpm audit --prod --audit-level high
```

Probar la API protegida:

```bash
T=$(curl -s -XPOST 127.0.0.1:3001/v1/auth/demo-login -H 'content-type: application/json' \
  -d '{"persona":"demo-owner"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).access_token')
curl -s 127.0.0.1:3001/v1/me/contexts -H "Authorization: Bearer $T"
curl -s 127.0.0.1:3001/v1/students -H "Authorization: Bearer $T" -H 'X-Tenant-Id: 0a000000-0000-4000-8000-000000000001'
```

Decidir una afiliación (escritura gobernada: idempotencia, auditoría y outbox en una transacción):

```bash
curl -s -XPOST 127.0.0.1:3001/v1/affiliations/3a000000-0000-4000-8000-000000000007/decision \
  -H "Authorization: Bearer $T" -H 'X-Tenant-Id: 0a000000-0000-4000-8000-000000000001' \
  -H "Idempotency-Key: $(node -p 'crypto.randomUUID()')" -H 'content-type: application/json' \
  -d '{"decision":"approve","expected_version":1}'
```

Outbox (ADR-014): `pnpm --filter @mas/api worker` publica eventos pendientes con el rol `mas_worker` (login de `DATABASE_WORKER_URL`); los consumidores de V0 son simulados. Eventos muertos: `pnpm --filter @mas/api outbox:replay <event_id> <quien> "<motivo>"` (queda en `outbox_replay`). Storage local firmado en `STORAGE_DIR` (por defecto `.data/storage`, fuera de git) con `STORAGE_SIGNING_SECRET`.

Anclaje de credenciales (E01-04), simulación local: instalar Foundry (`anvil`, `forge`), luego `anvil &`, `(cd contracts && forge build)`, `pnpm --filter @mas/api anchor:local` (despliega el registro en Anvil con la cuenta de desarrollo desbloqueada y lo publica como registro activo) y `CREDENTIAL_ANCHORING=local pnpm --filter @mas/api worker`. Anvil no guarda nada al apagarse: tras reiniciarlo, repetir `anchor:local` y el worker vuelve a anclar los lotes con el mismo batch id. Las pruebas de integración de anclaje levantan su propio Anvil; sin `anvil` en el PATH se saltan localmente con aviso, y en CI fallan. Base Sepolia todavía no está disponible (falta aprobar la librería de firma y una billetera de faucet).

Personas demo: `apps/api/src/demo/demo-data.json`. Todo es sintético; el login demo no es autenticación de producción (ADR-010).

Estructura: `apps/api` (NestJS), `apps/web` (Next.js), `apps/mobile` (Expo), `packages/contracts` (tipos compartidos), `packages/design` (tokens, temas, i18n ES/EN/PT y modelos de navegación), `contracts/` (Solidity, solo testnet), carpetas `00_`–`21_` = handoff canónico.
