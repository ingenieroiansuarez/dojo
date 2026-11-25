# Desarrollo local (V0 Foundation)

Requisitos: Node 22 (>=22.12), Corepack, Docker, Python 3.10+. En Windows usar WSL2 + Docker Desktop.

```bash
corepack enable                 # activa pnpm 10.34.9 (packageManager)
pnpm install --frozen-lockfile
cp .env.example .env            # y genera AUTH_DEMO_SECRET: openssl rand -base64 48
pnpm db:up                      # Postgres+pgvector y Redis en 127.0.0.1
pnpm db:migrate                 # idempotente; crea el rol runtime no-owner de DATABASE_URL
pnpm db:seed                    # datos ficticios; solo MAS_ENV local|test|demo
pnpm dev                        # api :3001, web :3000, expo
```

Verificación (lo mismo que CI):

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm build && pnpm test
python -m unittest discover -s 18_TESTING -v
pnpm test:integration           # requiere db:up + db:migrate + db:seed
```

Probar la API protegida:

```bash
T=$(curl -s -XPOST 127.0.0.1:3001/v1/auth/demo-login -H 'content-type: application/json' \
  -d '{"persona":"demo-owner"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).access_token')
curl -s 127.0.0.1:3001/v1/me/contexts -H "Authorization: Bearer $T"
curl -s 127.0.0.1:3001/v1/students -H "Authorization: Bearer $T" -H 'X-Tenant-Id: 0a000000-0000-4000-8000-000000000001'
```

Personas demo: `apps/api/src/demo/demo-data.json`. Todo es sintético; el login demo no es autenticación de producción (ADR-010).

Estructura: `apps/api` (NestJS), `apps/web` (Next.js), `apps/mobile` (Expo), `packages/contracts` (tipos compartidos), `contracts/` (Solidity, solo testnet), carpetas `00_`–`21_` = handoff canónico.
