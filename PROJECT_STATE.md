# Estado del proyecto
- Entrevistas 8/8, 154 decisiones aprobadas. V0 Foundation: E00-01 a E00-04 mergeadas (PR #1, #4, #5) sin CI ejecutado; E00-05 (gate) cerrado con CI verde (PR #7, run 45563171122). V1 desbloqueado.
- Simulador Python y prototipo HTML siguen siendo de alcance limitado. No hay APK, testnet real ni deployment.
- Estado de tareas: ver `20_ROADMAP/backlog.csv`; evidencia por decisión en `20_ROADMAP/traceability.csv`.
- Bloqueos (no bloquean foundation local): permiso MAS y activos oficiales; hardware objetivo Android; proveedor auth y passkeys (ADR-010); spikes Matrix E2EE y GLB; benchmark modelos y redes; sandbox y claves; costos cloud dentro de USD 30; revisor experto de contenido técnico.

## Sesión 2026-11-25 · E00-01 + E00-02 (rama `foundation/e00`)
Entorno: contenedor cloud Linux (no Windows/WSL2), Node 22.23.5, pnpm 10.34.9, Docker 29.9 con `pgvector/pgvector:pg16`, Python 3.13. Foundry no instalable aquí (proxy); se ejecuta en CI. Costo: USD 0.

Hecho:
- Handoff importado a `main` tal cual. Scaffold de `22_REPOSITORY_BOOTSTRAP/` movido a la raíz (se conserva `BOOTSTRAP_NOTES.md`). Por eso `SHA256SUMS.txt` ya no valida esas rutas; la verificación original (83/86 OK) se hizo antes del movimiento.
- Recreados los 3 archivos ocultos que faltaban en la copia subida: `.gitignore`, `.env.example`, `.github/workflows/ci.yml` (contenido nuevo, no el original).
- ADR-013: versiones fijadas exactas y lockfile. Lint (ESLint 10), format (Prettier), typecheck, build y tests en todos los paquetes vía Turborepo.
- `apps/api/db/migrations/0001_foundation_tenancy.sql`: account, organization, martial_identity, academy, branch, affiliation, role_assignment; RLS FORCE; rol `mas_runtime` sin BYPASSRLS; runtime solo lectura en V0.
- Migrador con checksum (idempotente) que crea el login runtime no-owner; seed sintético con reset limitado a filas demo.
- Nest: login demo de personas sintéticas (HS256, solo `MAS_ENV` local/test/demo), guard global 401/403, contexto `X-Tenant-Id` validado contra `role_assignment`, `GET /v1/me/contexts`, `GET /v1/students` (instructor/owner/reception), errores RFC 9457.
- OpenAPI 0.2.0 con rutas `x-implementation: nest`; Problem.schema con `type`/`instance`.

Comandos ejecutados y resultados (local):
- `pnpm install` → OK. `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` → OK (4 paquetes; `next build` OK).
- `pnpm test` → api 11/11, contracts 2/2, web 2/2, mobile 2/2.
- `python -m unittest discover -s 18_TESTING` → 13/13.
- `pnpm db:migrate` ×2 (idempotente) y `pnpm db:seed` → OK. `pnpm test:integration` → 22/22 (12 RLS con rol no-owner, 10 API).
- Smoke HTTP real con `node dist/main.js`: health 200, login demo, contexts, students 200 en tenant A y 403 problem+json en tenant B.
- `pnpm audit --prod` → 1 moderado (minimatch vía `@expo/fingerprint`), aceptado en ADR-013.

Hallazgo corregido: `UNIQUE(academy_id, identity_id)` del borrador SQL revelaba afiliaciones de otro tenant mediante el error de unicidad (las restricciones únicas ignoran RLS). Ahora es `UNIQUE(tenant_id, academy_id, identity_id)` con prueba. Queda un canal residual documentado en el índice global de afiliación principal.

No verificado aquí (lo verifica el primer run de CI): gitleaks (Docker Hub 429), `forge test`, Redis en compose (Docker Hub 429; Postgres sí).

Deuda y criterios no cumplidos del gate Foundation:
- Auth real (ADR-010) y D07-08 bloqueados; el login demo no es auth de producción.
- E00-03 (outbox, audit, idempotencia, storage) y E00-04 (tokens, i18n, navegación) pendientes; E00-05 gate pendiente.
- Políticas por sujeto/consentimiento y guardian (E01-01); el roster es visible a cualquier rol staff del tenant por ABAC de API.
- Acciones de GitHub fijadas por tag mayor, no por SHA.
- Los Jest de integración usan la DB local compartida; aislar por esquema/DB efímera cuando crezca la suite.

Siguiente: merge de la PR con CI verde → E00-03 y E00-04.

## Sesión 2026-11-25 — contenido de conocimiento V1 (E03-01, parcial)
- Paquete `packages/knowledge-content` (@mas/knowledge-content): 87 técnicas con variantes y grafo (137 aristas), 25 artículos ES/EN/PT, 37 fuentes verificadas, catálogo candidato de 390 técnicas.
- Comandos: `node --test "test/**/*.test.mjs"` → 14/14; `node scripts/validate.mjs` → válido; 0 documentos elegibles para RAG (nada revisado).
- Bloqueo: revisión de instructor autorizado (muestra mínima en `packages/knowledge-content/docs/REVIEW_GUIDE.md`).
- Riesgo: reglas IBJJF cambian el 2027-01-01; tabla de técnicas ilegales extraída automáticamente, pendiente de cotejo.

## Sesión 2026-11-25 · E00-03 (rama `foundation/e00-03`)
PR #1 mergeada sin CI ejecutado (Actions bloqueado por facturación); E00-01/E00-02 pasan a DONE con esa salvedad.

Hecho:
- Migración `0002_outbox_audit_idempotency.sql`: `audit_log` y `outbox_replay` append-only (trigger para todo rol), `outbox`, `inbox` (PK consumer+event_id), `idempotency_key` (PK actor+scope+key, huella sha256), columnas de decisión en `affiliation` y trigger de máquina de estados con versión +1.
- Rol `mas_worker` (login `mas_outbox` desde `DATABASE_WORKER_URL`) solo para el relay; runtime solo INSERT en audit/outbox y sin lectura.
- Primera escritura gobernada `POST /v1/affiliations/{id}/decision` (owner/instructor): Idempotency-Key obligatoria, versión optimista, auditoría y evento `affiliation.approved` en la misma transacción.
- Catálogo de eventos en `@mas/contracts`, verificado contra `07_API_CONTRACTS/event_catalog.json`. OpenAPI 0.3.0.
- Relay con SKIP LOCKED, backoff exponencial, DLQ y replay auditado (ADR-014). Storage local con tokens HMAC por tenant.
- Access log JSON con `X-Request-Id` y tenant seudónimo; sin tokens, ids ni nombres.

Comandos y resultados (local):
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` → OK.
- `pnpm test` → api 22/22, contracts 4/4, web 2/2, mobile 2/2, knowledge-content 15/15. `python -m unittest discover -s 18_TESTING` → OK.
- `pnpm db:migrate` + `pnpm db:seed` → OK. `pnpm test:integration` → 48/48 (incluye clave de idempotencia reutilizada en otro tenant), estable en corridas repetidas.
- Smoke HTTP real: decisión 200, reintento con la misma clave 200 con `Idempotency-Replayed: true`, worker publicó el evento.

Hallazgo corregido: `INSERT ... RETURNING` en outbox exigía SELECT al runtime; el id ahora se genera en la app para mantener el outbox de solo escritura.

No verificado aquí: CI (facturación de Actions), gitleaks, Foundry.

Deuda: storage solo sistema de archivos (S3/MinIO pendiente); consumidores de eventos simulados; Redis/BullMQ diferido (ADR-014); la decisión de afiliación todavía no notifica al solicitante ni cubre guardian (E01-01).

Siguiente: E00-04 (tokens, i18n ES/EN/PT, navegación base, roles demo) y luego E00-05.

## Sesión 2026-11-25 · E00-04 (rama `foundation/e00-04`)
PR #4 (E00-03) mergeada sin CI ejecutado (facturación de Actions); E00-03 pasa a DONE con esa salvedad.

Hecho:
- Paquete `packages/design` (@mas/design), compartido por web y móvil:
  - tokens idénticos a `13_UX_UI/tokens.json` (verificado por test);
  - `resolveTheme` claro/oscuro/automático, y acento por academia que solo se aplica si cumple AA 4.5:1;
  - catálogos ES/EN/PT con paridad de claves y placeholders;
  - `negotiateLocale` para Accept-Language y la lista de locales del dispositivo;
  - `formatMoney` desde minor units con exponentes ISO 4217 explícitos (CLDR redondea COP a 0 decimales y rompía los centavos);
  - `formatDate` en America/Bogota;
  - modelos de navegación: 5 pestañas, comunidad restringida para menores, módulos de workspace por rol y vistas demo.
- Web: CSS variables por tema (prefers-color-scheme y data-theme), foco visible, reduced motion y objetivos táctiles de 44 px. Selector de vista demo, idioma y tema. Sidebar de workspace por rol. Aviso de que los permisos reales los valida la API.
- Móvil: Tabs de expo-router (`expo-router/js-tabs`, sin dependencias nuevas) con 5 rutas, PrefsProvider (idioma del dispositivo, tema del sistema) y Perfil con selectores accesibles (radiogroup).

Comandos y resultados (local):
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck` y `pnpm build` → OK. `pnpm test` → design 14/14, api 22/22, contracts 4/4, web 2/2, mobile 3/3, knowledge-content 15/15. `python -m unittest discover -s 18_TESTING` → OK. Integración API sin cambios (48/48 en E00-03).
- `npx expo export --platform android` → bundle Hermes generado (2.4 MB).
- `next start` + Playwright: 200 en ES/EN/PT, tema claro y oscuro, vista de menor con aviso de modo protegido. Parámetros inválidos (`view=<script>`, `lang=xx`, `theme=evil`) caen a los valores por defecto.

No verificado aquí: render en dispositivo Android real o emulador; CI.

Deuda: preferencias sin persistir (memoria en móvil, query string en web); tema por academia aún no viene de la API; las pestañas son placeholders hasta V1; contratos de componentes (Button, Belt, DataTable…) pendientes; `html lang` de la web fijo en `es` (el idioma va en el contenedor).

Siguiente: E00-05 (gate foundation: pruebas de aislamiento, CI verde y secrets scan; depende de la facturación de Actions).

## Sesión 2026-11-25 · E00-05 gate foundation (rama `foundation/e00-05`)
PR #5 (E00-04) mergeada sin CI; E00-04 pasa a DONE con esa salvedad.

Estado del gate (ACCEPTANCE_CRITERIA.md: "No avanzar si fallan"):

| Criterio | Estado | Evidencia |
|---|---|---|
| pnpm install reproducible | Cumple (local) | `pnpm install --frozen-lockfile` sin cambios |
| CI | Cumple (ver sesión siguiente) | Antes: los 3 jobs no arrancaban por facturación de Actions |
| Dos tenants | Cumple | seed con 2 tenants demo; pruebas de escape A→B en API y RLS |
| Backend real + RLS no-owner | Cumple | RLS FORCE en las 12 tablas (verificado de forma global por `gate.int-spec.ts`); runtime sin owner, superuser ni BYPASSRLS |
| Auth y role denial | Cumple para demo | 401, 403 y 400 en problem+json; el login demo no es auth de producción (ADR-010 bloqueado) |
| Migrations/seed | Cumple | migrador con checksum idempotente; seed solo local/test/demo |
| Docs | Cumple | DEVELOPMENT.md, ADR-013, ADR-014, OpenAPI 0.3.0 |
| Secrets scan | Cumple (local) | gitleaks v8.28.0 sobre el historial git: sin hallazgos |

Hecho en esta rama:
- Acciones de GitHub fijadas por SHA dentro de su major actual (checkout v4.4.0, pnpm/action-setup v4.4.0, setup-node v4.4.0, setup-python v5.6.0, foundry-toolchain v1.9.2). SHAs resueltos con `git ls-remote`.
- `apps/api/test/integration/gate.int-spec.ts` (6 pruebas):
  - RLS forzado en todas las tablas de aplicación, incluidas las futuras;
  - nada concedido a PUBLIC;
  - sin funciones SECURITY DEFINER;
  - el runtime no lee `schema_migration`, auditoría, outbox, inbox ni replay;
  - la auditoría rechaza UPDATE y DELETE incluso al owner.

Comandos y resultados (local):
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck` → OK. `pnpm test` → 8/8 tareas OK.
- `pnpm test:integration` → 54/54.
- gitleaks: "no leaks found". `pnpm audit --prod --audit-level high` → 1 moderado (aceptado en ADR-013), 0 altos.

No verificado: ejecución en GitHub Actions (facturación); Foundry; Redis en compose.

Para aprobar el gate: resolver la facturación de Actions y obtener CI verde en `main`. Hasta entonces no se avanza a V1 (E01-01, E02-01, E03-01 y E04-01 dependen de E00-05).

## Sesión 2026-11-25 · cierre del gate foundation (rama `fix/ci-turbo-env`, PR #7)
PR #6 (E00-05) mergeada. Facturación de Actions resuelta por Ian; primer run real de CI en `main` (45559986425): secret scan y Solidity verdes; job principal verde hasta la integración, donde `outbox.int-spec.ts` falló 8 veces con `DATABASE_WORKER_URL is required`.

Causa: Turbo en modo estricto solo pasa al task las variables listadas en `turbo.json`; `test:integration` no listaba `DATABASE_WORKER_URL`. Localmente el `.env` de la raíz lo ocultaba. Corrección: añadir `DATABASE_WORKER_URL` y `STORAGE_SIGNING_SECRET` al task.

Evidencia:
- Local, DB nueva, sin `.env` y variables solo por entorno (como CI): migrar ×2, seed ×1, `pnpm test:integration` → 5/5 suites, 54/54.
- CI del PR #7, run [45563171122](https://github.com/ingenieroiansuarez/dojo/actions/runs/45563171122): lint · typecheck · build · unit · RLS integration, secret scan (gitleaks) y solidity (forge) en verde; GitGuardian verde. Foundry y gitleaks ejecutados por primera vez.

Gate Foundation: **aprobado** con las deudas ya listadas (auth real ADR-010, storage solo FS, Redis diferido). E00-05 → DONE. Siguiente: E01-01 (rama `foundation/e01-01`).

## Sesión 2026-11-25 · E01-01 parte 1 (rama `foundation/e01-01`)
PR #7 mergeada: gate Foundation cerrado. E01-01 parte 1 mergeada como PR #8.

Hecho:
- Migración `0003_invitations_guardians.sql`:
  - `academy_invitation` (hash del token, usos, expiración ≤30 días, revocación);
  - `guardian_link` (pending → verified → revoked, trigger de transición, el acudiente no cambia tras verificar);
  - `app.secret_hash()` y `app.may_act_for(identity)` sin SECURITY DEFINER.
- Políticas:
  - una afiliación nueva solo puede ser `requested` y hecha por la propia identidad adulta o su acudiente verificado (política RESTRICTIVE); el staff ya no puede adjuntar identidades globales ajenas a su tenant;
  - lectura de invitaciones y códigos solo presentando el secreto;
  - el acudiente verificado ve al menor y sus afiliaciones;
  - auditoría fuera de tenant ligada al secreto o al vínculo.
- Endpoints:
  - `POST /v1/academies/{id}/invitations`;
  - `POST /v1/invitations/redeem` (idempotente, 404 uniforme);
  - `GET /v1/me/affiliations`;
  - `POST /v1/guardian-links`, `/claim` y `/{id}/revoke`.
- OpenAPI 0.4.0. Seed con vínculo verificado acudiente demo → menor demo A.
- Se ajustaron 3 pruebas RLS de V0 que asumían que el runtime no podía insertar afiliaciones.

Comandos y resultados (local):
- `pnpm test:integration` → 68/68 (3 corridas seguidas, sin reseed entre ellas). Identity suite 14/14.
- Revisión Codex en PR #8 (2 hallazgos, corregidos): (1) una cuenta con identidad menor podía reclamar el código de otro menor; ahora la API responde 403 y la política `by_secret_claim` lo impide en RLS; (2) dos canjes concurrentes de un token de un uso podían dar 404 falso; ahora la invitación se bloquea con `FOR UPDATE`. Las 2 pruebas nuevas fallan sin el arreglo y pasan con él. Total: 70/70 (DB nueva, sin `.env`).
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` y `pnpm test` → OK.

Pendiente en E01-01: consentimientos versionados (pending → granted → revoked/expired), revocación de vínculo por staff, QR de invitación, elección de academia principal, onboarding por rol (D07-07) y UI web/móvil de estos flujos.

## Sesión 2026-11-25 · E01-01 parte 2 (rama `foundation/e01-01-consents`)
Decisión del dueño (2026-11-25, tarjeta de decisión): los consentimientos de menores registran y **bloquean**: sin consentimiento vigente del acudiente, la academia no ve ni aprueba al menor.

Hecho:
- Revocación de vínculos por el staff del tenant que los emitió:
  - `GET /v1/guardian-links?minor_identity_id=`;
  - `POST /v1/guardian-links/{id}/staff-revoke` con motivo de lista cerrada (sin texto libre en la auditoría).
- Migración `0004_consents.sql`:
  - `consent_document` versionado y append-only (trigger), con hash del texto y marca `is_synthetic`;
  - `consent` granted → revoked (trigger), un activo por tenant/sujeto/ámbito; ámbito, fecha y expiración los fija la base desde el documento; `expired` se deriva de `expires_at`;
  - `app.has_consent()` sin SECURITY DEFINER.
- Bloqueo en RLS:
  - `identity_read`: el staff ve a un menor solo con consentimiento vigente para su tenant;
  - `affiliation_minor_approval` (RESTRICTIVE): no se aprueba la afiliación de un menor sin consentimiento;
  - `affiliation.subject_is_minor` (copiado por trigger y no escribible por el runtime): el staff sabe que la solicitud es de un menor y puede emitir el primer código de acudiente sin leer su perfil.
- Solo el lado del sujeto otorga y revoca, fuera de contexto de tenant: el adulto para sí mismo o el acudiente verificado del menor. El tenant nunca escribe consentimientos, tampoco en SQL.
- Endpoints: `GET /v1/consent-documents/current`, `POST /v1/consents` (201 nuevo / 200 ya vigente / 409 versión desactualizada; una versión nueva reemplaza la anterior como `superseded`), `POST /v1/consents/{id}/revoke` (auditoría + evento `consent.revoked`), `GET /v1/me/consents`. La decisión de afiliación responde 409 "Guardian consent required".
- Seed: documento v1 ficticio y consentimiento del acudiente demo para el menor demo A.
- OpenAPI 0.6.0.

Comandos y resultados (local, DB nueva, sin `.env`):
- migrar ×2 y seed ×2;
- `pnpm test:integration` → 7/7 suites, 77/77 (dos corridas seguidas). Nuevas: 3 de revocación por staff y 4 de consentimientos;
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` y `pnpm test` → OK.

No hecho y deuda:
- Estado `pending` del consentimiento (solicitud iniciada por la academia), aún no implementado.
- La expiración no tiene prueba con reloj simulado.
- Qué pasa con los consentimientos vigentes al publicar una versión nueva sigue abierto (hoy siguen valiendo hasta vencer o revocarse): definirlo con revisión legal.
- Textos legales reales, menores sin acudiente registrados por staff (importación US17), QR, academia principal, onboarding por rol y UI.

## Sesión 2026-11-25 · arreglo P1: consentimientos huérfanos (rama `fix/consent-guardian-authority`)
PR #9 se mergeó antes de que terminara la revisión de Codex; el CI de `main` (merge de #9) quedó verde. Codex encontró después un P1 real: al revocar el vínculo del acudiente (por él mismo o por el staff), los consentimientos que había dado seguían autorizando al tenant hasta vencer, y nadie podía retirarlos.

Hecho (migración `0005_consent_guardian_authority.sql`):
- `consent.guardian_link_id`: el vínculo verificado del acudiente que otorga. Lo fija la base de datos, es inmutable y la política exige que lo tenga si el sujeto es menor. Los consentimientos existentes se completan; los que no tienen vínculo vivo se terminan (`guardian_removed`).
- `app.has_consent()` exige que ese vínculo siga verificado. El estado se lee de `guardian_link_status`, una tabla de solo ids y un booleano que se mantiene por trigger. La alternativa, una política sobre `guardian_link` que leyera `consent`, recursa a través de `app.may_act_for`. La política de esa tabla solo acepta escrituras que coinciden con el vínculo tal como lo ve quien escribe.
- Cuando el acudiente se retira, sus consentimientos se terminan en la misma transacción, con auditoría y evento `consent.revoked`. Cuando lo revoca el staff, el consentimiento deja de contar en el acto.
- Volver a otorgar solo es idempotente si es el mismo otorgante, la misma versión y sigue vigente. Si no, reemplaza al anterior, por ejemplo cuando lo dio otro acudiente que luego pierde el vínculo.

Evidencia:
- Las 3 pruebas nuevas fallan sin el arreglo (3 de 7 en `consents.int-spec.ts`).
- Con el arreglo, en DB nueva y sin `.env`, migrando y sembrando dos veces: `pnpm test:integration` → 80/80, dos corridas seguidas.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` y `pnpm test` → OK.

Deuda: cuando el staff revoca el vínculo, no se emite `consent.revoked` para los tenants receptores, porque el staff no puede ver esos consentimientos. Aún no hay caches que purgar.
- Revisión Codex del PR #10 (P1, corregido). En una base ya sembrada, el backfill de `guardian_link_id` disparaba el trigger de transición de 0004 (`granted -> granted`) y la migración 0005 se revertía entera. Ahora el trigger se desactiva solo durante el backfill, dentro de la transacción de la migración.
  - Reproducido migrando hasta 0004, sembrando con el seed de `main` y luego aplicando 0005.
  - Tras el arreglo, la base actualizada y una base nueva pasan 80/80.
  - Deuda: el CI solo prueba migraciones sobre una base vacía; falta un paso de actualización desde `main` con datos.


## Sesión 2026-11-25 · E01-01 parte 3: academia principal (rama `foundation/e01-01-primary`)
Hecho (migración `0006_primary_academy.sql`, D02-08):
- `POST /v1/me/affiliations/{id}/primary`: el titular, o el acudiente verificado de un menor, elige una academia principal entre sus afiliaciones aprobadas. La anterior se limpia en la misma transacción, repetir no cambia nada y queda auditado (`affiliation.primary_set`). `GET /v1/me/affiliations` ahora incluye `tenant_id`.
- Reparto de campos por trigger: el staff (contexto de tenant) decide el estado pero nunca la marca de principal; el lado del sujeto (sin tenant) solo cambia la marca. Si la afiliación deja de estar aprobada, pierde la marca.
- La política restrictiva de aprobación de menores (0004) ahora aplica solo en contexto de tenant, para que el acudiente pueda mover la marca aunque el consentimiento de otra academia haya terminado.
- OpenAPI 0.7.0.

Evidencia:
- `primary.int-spec.ts` (4 pruebas). En DB nueva y sin `.env`, migrando y sembrando dos veces: `pnpm test:integration` → 84/84, dos corridas seguidas.
- Ruta de actualización: base migrada y sembrada con `main`, luego 0006 y seed → 84/84.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` y `pnpm mas:test` → OK.

Pendiente en E01-01: QR de la invitación (D01-04, va en su propio PR con la UI), onboarding por rol (D07-07) y la UI de estos flujos.

## Sesión 2026-11-25 · E01-01: QR de invitación y primeras pantallas web (rama `foundation/e01-01-invite-qr`)
Decisiones de Ian (tarjetas): primero en la web con sesión demo segura, y usar la librería `qrcode` 1.5.4 fijada.

Hecho:
- ADR-015: la web guarda el token en la cookie httpOnly `mas_session` y llama a la API solo desde el servidor de Next. El navegador nunca ve el token.
- Pantallas: `/entrar` (persona ficticia), `/academia/invitaciones` (el staff elige academia, usos y vencimiento, y ve el QR y el enlace una sola vez) y `/unirse` (el invitado envía la solicitud; queda `requested` hasta que el staff la apruebe). Textos en es, en y pt.
- El secreto va en el fragmento del enlace (`/unirse#t=…`), así no llega a logs ni a cabeceras Referer. La página lo quita de la barra de direcciones. El destino después del login solo acepta rutas del mismo sitio.
- API: `GET /v1/academies` lista las academias del tenant activo (staff). OpenAPI 0.8.0.

Evidencia:
- `apps/web/test/join-link.test.mjs` y `qr.test.mjs` (6 pruebas) y `academies.int-spec.ts`.
- Recorrido en Chromium (Playwright, local, sin commitear): el staff de B entra, crea la invitación y ve el QR; la cookie es httpOnly y `document.cookie` no la ve; el alumno abre el enlace, inicia sesión, vuelve a `/unirse` y la solicitud queda enviada a la Academia demo B.

Deuda: el QR no se verificó con un lector (no hay decodificador en el entorno); falta la prueba E2E web en CI; falta escanear desde la app móvil.

## Sesión 2026-11-25 · E01-01: onboarding por rol, disciplina y experiencia (rama `foundation/e01-01-onboarding`)
Decisión de Ian (tarjeta): guía por rol más disciplina y experiencia autodeclarada.

Hecho:
- Migración `0007_identity_disciplines.sql`. Crea el catálogo global `discipline` (solo `bjj` por ahora) e `identity_discipline`, con experiencia en rangos (`none`, `lt_1y`, `y1_3`, `y3_5`, `gt_5y`).
  - `source` solo admite `self_declared`: la experiencia nunca es un grado ni asciende a nadie.
  - Escriben solo el titular o el acudiente verificado, siempre fuera de tenant. El staff la lee solo donde ya ve la identidad (hereda `identity_read`, consentimiento incluido para menores).
  - Los cambios quedan auditados sin tenant, con la política `audit_identity_profile`.
- API: `GET /v1/disciplines`, `GET /v1/me/disciplines`, `PUT` y `DELETE /v1/me/disciplines/{code}`. OpenAPI 0.9.0. `AuditService` acepta `tenantId: null` para datos globales.
- Web `/empezar` (nuevo destino tras el login):
  - El staff va a invitar.
  - El alumno ve su membresía, su academia principal y sus solicitudes pendientes.
  - Quien no tiene academia recibe la indicación de pedir una invitación.
  - El acudiente ve a sus menores y puede verificar el código de acudiente.
  - Perfil de disciplinas para la persona y para cada menor que acompaña. Textos en es, en y pt.

Evidencia:
- `disciplines.int-spec.ts` (5 pruebas): catálogo, alta, cambio y baja auditados; el staff del tenant propio lee y el ajeno no; 404 para identidades ajenas y para el menor sin vínculo; el staff no puede escribir (RLS); el acudiente escribe para el menor.
- `apps/web/test/onboarding.test.mjs` (4 pruebas).
- Recorrido en Chromium: owner, alumno (guarda BJJ de 1 a 3 años) y acudiente (ve al menor; un código inválido muestra error).
- En DB nueva y sin `.env`, migrando y sembrando dos veces: `pnpm test:integration` → 90/90, dos corridas. Ruta de actualización (base sembrada con `main`, luego 0007) → 90/90. `format:check`, `lint`, `typecheck`, `build`, `test` y `mas:test` → OK.

Pendiente: catálogo con más disciplinas (cuando se decidan), perfil en la app móvil y prueba E2E web en CI.

## Sesión 2026-11-25 · cierre de E01-01 (rama `roadmap/close-e01-01`)
Ian eligió cerrar E01-01 y seguir con E02-01 (tarjeta de decisión). E01-01 pasa a DONE porque su criterio de aceptación (aprobación y privacidad del menor) está probado en integración: `identity.int-spec.ts`, `consents.int-spec.ts`, `primary.int-spec.ts`, `academies.int-spec.ts` y `disciplines.int-spec.ts`, con CI verde en los PR #8 a #13. Sus dependientes E01-02 y E02-01 pasan a READY.

Deuda que queda de E01-01:
- Pantallas en la app móvil: invitación, unirse, onboarding y perfil.
- Textos legales reales del consentimiento (hoy son ficticios, pendientes de revisión legal).
- Prueba E2E web en CI.
- Estado `pending` del consentimiento y prueba de vencimiento con reloj simulado.
- Evento `consent.revoked` hacia los tenants receptores cuando el staff revoca un vínculo.
- Prueba de actualización de migraciones sobre datos en CI.
- Verificar el QR con un lector real.
- Ampliar el catálogo de disciplinas.

## Sesión 2026-11-25 · E02-01 parte 1: sesiones de clase y check-in QR (rama `claude/project-thread-gkb12x`)
E02-01 pasa a IN_PROGRESS. Este PR cubre el criterio "check-in dinámico, replay y manual" (US04, D03-01, D06-08, amenaza "QR replay"). El currículo (D03-02, D03-13) va en el siguiente PR.

Hecho:
- Migración `0008_class_sessions_attendance.sql`:
  - `class_session`: academia, sede, disciplina, horario (máximo 8 horas), cupo y ventana de check-in (abre hasta 120 minutos antes y cierra al terminar). `seats_taken` lo mantiene un trigger; el bloqueo de la fila serializa el último cupo.
  - `class_session_code`: códigos rotatorios de 32 bytes aleatorios. Se guarda solo el sha256, valen 45 segundos (la base no deja más de 60) y nunca después del final. Solo se emiten con el check-in abierto (trigger).
  - `attendance`: `confirmed` al registrar, `corrected` con motivo; una sola asistencia activa por sesión y alumno. Transiciones y campos inmutables por trigger.
  - `attendance_history`, append-only: una fila por versión.
- RLS:
  - El alumno, o el acudiente verificado de un menor, registra asistencia fuera de contexto de tenant solo si presenta un código vivo de esa sesión (`app.secret_hash()`, el mismo patrón de las invitaciones).
  - Toda asistencia nueva es `confirmed`, versión 1, registrada por quien llama y para una afiliación aprobada.
  - Sin consentimiento vigente del acudiente, nadie lee ni escribe la asistencia de un menor (política RESTRICTIVE).
  - El staff trabaja solo dentro de su tenant; auditoría y outbox del check-in QR quedan atados al tenant del código.
- API:
  - `GET/POST /v1/sessions` y `GET /v1/sessions/{id}`;
  - `POST /v1/sessions/{id}/checkin-codes` (pantalla del salón);
  - `POST /v1/check-ins` (repetir el código devuelve la misma asistencia, 200);
  - `POST /v1/sessions/{id}/attendance` (manual, con motivo de lista cerrada, hasta 7 días después);
  - `POST /v1/attendance/{id}/correct` (owner o instructor, versión optimista);
  - `GET /v1/me/attendance` y `GET /v1/branches`.
  - Escrituras de staff con Idempotency-Key, auditoría y eventos `attendance.confirmed` y `attendance.corrected` (este último es nuevo en el catálogo). OpenAPI 0.10.0.
- Web:
  - `/academia/clases`: lista y programación de clases. La hora se escribe en la zona de la sede.
  - `/academia/clases/[id]`: QR que rota cada 15 segundos y se detiene si la pestaña no está visible, lista de asistencia, registro manual y corrección.
  - `/asistencia`: el alumno abre el QR, inicia sesión si hace falta y registra su asistencia o la del menor. Muestra el historial. El código va en el fragmento de la URL.
  - Textos en es, en y pt.
- Seed: tres clases por tenant relativas al momento del seed (una abierta, una mañana y una ayer con asistencia).

Evidencia:
- `sessions.int-spec.ts` (7 pruebas):
  - crear y listar con idempotencia, aislamiento entre tenants y 403 a alumnos;
  - check-in QR, replay del mismo código y de uno nuevo sin duplicar, con historial, evento y auditoría;
  - códigos vencidos, inválidos y de otro tenant; alumno no aprobado; clase de mañana sin código, ni siquiera por SQL;
  - dos alumnos compitiendo por el último cupo: uno 201 y otro 409;
  - registro manual, replay, duplicado, corrección con versión, historial v1→v2 y liberación del cupo;
  - acudiente que registra al menor; al revocar el consentimiento el staff deja de verlo y el acudiente recibe 409;
  - RLS directa: sin código no hay inserción, nadie edita `seats_taken`, el tenant B no ve nada de A y el historial rechaza DELETE incluso con permiso.
- `pnpm test:integration` → 97/97 en dos corridas seguidas; la prueba de sesiones, 3 corridas más. Ruta de actualización (base migrada y sembrada con `main`, luego 0008 y seed) → 97/97.
- `apps/web/test/checkin.test.mjs` (3) y `design.test.js` (fecha y hora por zona). `format:check`, `lint`, `typecheck`, `build` y `test` → OK.
- Recorrido en Chromium (Playwright, local, sin commitear): el instructor abre la clase y el QR cambia a los 15 segundos; el alumno abre el enlace en un viewport de teléfono, inicia sesión y queda registrado; el acudiente registra al menor; el instructor ve a ambos, registra a otro manualmente y corrige ese registro (v2, el cupo vuelve a 2).

Decisión de Ian (tarjeta, 2026-11-25): un QR válido confirma la asistencia al instante, sin paso adicional del maestro. La "validación del maestro" de D03-01 queda cubierta por el registro manual y la corrección. El estado `pending` (solicitud del alumno que el maestro confirma o rechaza) existe en la base pero ningún flujo lo usa todavía.

Deuda:
- Escaneo desde la app móvil (hoy el QR se abre con la cámara del teléfono hacia la web).
- Membresía y reservas en el acceso (E05-01/E05-02); cancelar o editar una sesión; permisos por sede (`role_assignment.branch_id`).
- El historial del alumno muestra la hora en la zona de Bogotá, no en la de la sede.
- La emisión de códigos no se audita (sería una fila cada 15 segundos).
- E2E web en CI.
- Revisión Codex del PR #15 (2 hallazgos P2, corregidos): (1) repetir un registro manual o una corrección con la misma Idempotency-Key devolvía la respuesta guardada sin pasar por RLS, y podía nombrar a un menor después de revocado el consentimiento; ahora la repetición responde 404 si la asistencia ya no es visible, con una prueba que falla sin el arreglo; (2) una pantalla de clase abierta antes de la apertura del check-in se refresca sola a esa hora.

## Sesión 2026-11-25 · E02-01 parte 2: currículo y plan de la clase (rama `claude/e02-01-curriculum`)
Cubre D03-02 (currículo universal y propio de academia) y la parte de currículo de D03-13 (planificador). Ian eligió cerrar E02-01 con este PR (tarjeta de decisión, 2026-11-25).

Hecho:
- Migración `0009_curriculum.sql`:
  - `curriculum`: sin tenant es universal (global); con tenant pertenece a una academia. Estados `draft` → `published` → `archived`, versión, `based_on` y `is_synthetic`. Un trigger fija la propiedad, prohíbe editar título o descripción después de publicar y exige al menos una unidad para publicar.
  - `curriculum_unit`: posición, título, objetivos y hasta 30 técnicas por id de `@mas/knowledge-content` (forma `T001`, revisada por CHECK). Un trigger copia el tenant del currículo y solo deja agregar o quitar unidades mientras es borrador.
  - `class_session.curriculum_unit_id`: FK compuesta con el tenant y un trigger que exige una unidad de un currículo publicado del mismo tenant.
- RLS: el staff lee y escribe los currículos de su tenant; los universales publicados se leen desde cualquier contexto y nadie los escribe con el rol runtime. Las unidades se ven donde se ve su currículo.
- API:
  - `GET/POST /v1/curricula` (crear vacío o copiando un currículo publicado, universal o propio) y `GET /v1/curricula/{id}`;
  - `POST /v1/curricula/{id}/units` y `DELETE /v1/curricula/{id}/units/{unitId}` (solo borradores);
  - `POST /v1/curricula/{id}/publish` y `/archive` con `expected_version`;
  - `PUT /v1/sessions/{id}/plan` (owner o instructor; misma academia; `null` quita el plan). Las sesiones devuelven `plan`.
  - Escrituras auditadas (`curriculum.*`, `class_session.planned`); creación y unidades con Idempotency-Key. OpenAPI 0.11.0.
- Web:
  - `/academia/curriculos`: universales (con aviso de contenido sintético sin revisión) y de la academia; crear un borrador vacío o copiado.
  - `/academia/curriculos/[id]`: unidades con títulos de técnicas en el idioma del lector; en borrador agregar unidades eligiendo técnicas por familia y quitarlas; publicar, archivar y copiar.
  - `/academia/clases/[id]`: plan de la clase (unidad, objetivos y técnicas) y selector de unidad para owner e instructor.
  - `@mas/web` depende de `@mas/knowledge-content` (enlace del workspace, sin dependencias de terceros); `next.config.mjs` lo deja fuera del bundle porque lee sus JSON del disco.
- Seed: un currículo universal sintético "Fundamentos BJJ (sintético)" con 4 unidades, una copia publicada en cada academia demo y la clase abierta planificada en su unidad 1.

Evidencia:
- `curricula.int-spec.ts` (4 pruebas):
  - lista de universales y propios, 404 al currículo de otro tenant, 403 a alumnos, llaves del contrato;
  - copiar, replay idempotente, validación de técnicas, agregar y quitar unidades, versión optimista, publicar, no editar publicado, no publicar vacío, no tocar universales, no copiar borradores ni currículos de otro tenant, archivar y auditoría completa;
  - plan de la clase con unidad propia publicada; 404 a unidad universal o de otro tenant, 409 a borrador, 403 a alumno; quitar el plan;
  - RLS y triggers directos: el tenant B no ve unidades de A, sin tenant solo se ven universales, no se insertan universales, no se tocan unidades publicadas, CHECK de técnicas, transiciones y planes inválidos rechazados por SQL.
- `pnpm test:integration` → 101/101. Ruta de actualización: base migrada y sembrada en 0008, luego 0009 y seed (dos veces) → OK.
- `lint`, `typecheck`, `build` y `test` → OK.
- Recorrido en Chromium (Playwright, local, sin commitear): el instructor copia el universal, agrega una unidad con dos técnicas, publica y planifica la clase abierta con esa unidad; el detalle de la clase muestra el plan.

Deuda:
- Edición de currículos universales por el rol editor con revisión humana (E03).
- Materiales y evaluaciones del planificador (E02-02).
- Reordenar o editar unidades de un borrador (hoy se quitan y se agregan).
- Mostrar el plan al alumno en su historial.

Cierre de E02-01: pasa a DONE porque su criterio de aceptación (check-in dinámico, replay y manual) está probado en integración (`sessions.int-spec.ts`, `curricula.int-spec.ts`, CI verde en los PR #15 a #17). Sus dependientes directos E02-02 y E02-03 pasan a READY. D03-01, D03-02 y D03-13 siguen PARTIAL en la trazabilidad con lo que falta. Deuda que queda de E02-01: escaneo desde la app móvil, flujo `pending` con validación del maestro, cancelar o editar sesiones, permisos por sede y la deuda de currículo listada arriba.

## Sesión 2026-11-25 · E02-02 parte 1: rúbricas, evaluaciones y autoevaluación (rama `claude/e02-02`)
Cubre D03-03 (autoevaluación y oficial diferenciadas), D03-04 (evaluación formal y aprobación del maestro), D03-17 (rúbricas por dimensión) y D03-18 (indicadores privados), y suma evaluaciones a D03-13. Objetivos (D03-08) y graduación quedan para las partes 2 y 3 de E02-02. Ninguna evaluación cambia un grado.

Hecho:
- Migración `0010_rubrics_evaluations.sql`:
  - `rubric` y `rubric_criterion`: rúbrica por academia, escala 2-10, borrador editable → publicada fija → archivada, `based_on` y versión; criterios con dimensión `execution`/`comprehension`/`application` y hasta 10 técnicas. Triggers: criterios solo en borrador, publicar exige al menos un criterio, nada se edita después de publicar.
  - `evaluation`: `official` (`submitted` → `approved`/`returned`) o `self` (`self_recorded`). CHECK: el que decide no es el autor; solo las autoevaluaciones se comparten. Trigger: solo owner o `master_issuer` decide, y el contenido no cambia.
  - `evaluation_score`: append-only; un puntaje por criterio dentro de la escala.
  - `evaluation_private`: recomendación e indicadores visibles solo para owner, instructor y `master_issuer` (función `app.has_tenant_role`). No tiene política del lado del sujeto.
  - RLS del lado del sujeto: el alumno o su acudiente verificado ven sus oficiales aprobadas y sus autoevaluaciones. Un menor requiere consentimiento vigente.
- API:
  - `/v1/rubrics`: listar, ver, crear o copiar, agregar o quitar criterios, publicar y archivar.
  - `/v1/evaluations`: listar, ver con indicadores, crear, `POST {id}/decision` y `PUT {id}/private`.
  - `/v1/me/rubrics`, `/v1/me/evaluations`, `POST /v1/me/self-assessments` y `PUT /v1/me/self-assessments/{id}/share`.
  - Escrituras auditadas (`rubric.*`, `evaluation.*`, `self_assessment.*`). Los indicadores se auditan sin su contenido. OpenAPI 0.12.0.
- Web:
  - `/academia/rubricas` y `/academia/rubricas/[id]`: crear, agregar criterios por dimensión con técnicas, publicar, archivar y copiar. El selector de técnicas pasó a `components/technique-picker.tsx`.
  - `/academia/evaluaciones`: pendientes primero; nueva evaluación en dos pasos (alumno y rúbrica, luego puntajes, comentario, evidencia e indicadores privados).
  - `/academia/evaluaciones/[id]`: puntajes, decisión (aprobar o devolver) para owner o `master_issuer` que no la escribió, e indicadores privados.
  - `/mis-evaluaciones`: oficiales aprobadas y autoevaluaciones. Autoevaluarse (o al menor, si es acudiente), compartir y dejar de compartir.
  - Enlaces desde `/empezar`. i18n es/en/pt.
- Seed: una rúbrica sintética publicada por academia demo y una evaluación pendiente del instructor demo al alumno demo, con indicador privado.

Evidencia:
- `evaluations.int-spec.ts` (4 pruebas):
  - ciclo de la rúbrica: borrador, publicada fija y copia;
  - evaluación oficial: el autor no decide, el owner aprueba, el alumno solo la ve aprobada y nunca ve los indicadores;
  - autoevaluación: privada hasta compartirla y nunca aprobable;
  - RLS y triggers directos por SQL.
- `pnpm test:integration` → 105/105. `lint`, `typecheck`, `build` y `test` → OK.
- Recorrido en Chromium (Playwright, local, sin commitear):
  - el instructor crea y publica una rúbrica, evalúa al alumno y ve que no puede aprobarla;
  - el owner la aprueba con nota;
  - el alumno la ve sin indicadores privados, se autoevalúa compartiendo y deja de compartir;
  - la página del acudiente carga.

Deuda:
- Ningún persona demo tiene el rol `master_issuer`, así que hoy aprueba el owner.
- No se puede editar una evaluación devuelta (se crea otra).
- La lista de alumnos no filtra por la academia de la rúbrica: si no coinciden, la API responde 409.
- Materiales del planificador (D03-13).

## Sesión 2026-11-25 · E02-02 parte 2: objetivos y graduaciones (rama `claude/project-thread-h5wcmi`)
Cierra E02-02. Cubre D03-08 (objetivos personales y del maestro, sin los sugeridos por IA) y la aprobación de graduaciones de D01-06 (US02). Se monta sobre el modelo de evaluaciones de la parte 1. Nada asciende solo: no hay camino de asistencia, XP, IA o indicadores a un grado aprobado sin la decisión explícita de un maestro emisor.

Decisión de Ian (2026-11-25): un `master_issuer` puede aprobar una graduación aunque él mismo la haya propuesto. Nadie propone ni decide su propia graduación.

Decisión de Ian (2026-11-25): una academia ve el cinturón que el alumno obtuvo en otra, solo el cinturón (grado, franjas y fecha), nunca evaluaciones, indicadores ni qué academia lo otorgó. Así ninguna academia aprueba un grado menor al que el alumno ya tiene.

Hecho:
- Migración `0011_goals_graduation.sql`:
  - `rank_scheme` y `rank_level`: catálogo global BJJ adultos (blanco a negro; negro hasta 6 grados) y juvenil (13 cinturones). Solo estructura; los clientes traducen los códigos.
  - `goal`: personal (sin tenant; política `personal_own`, la academia no lo ve ni por SQL) o del maestro (por afiliación aprobada; el alumno lo lee). Solo cambia de `open` a `achieved`/`dropped`, con versión. Menores: consentimiento vigente.
  - `promotion`: `proposed` → `approved`/`rejected` (motivo de una lista cerrada). `promotion_guard` exige una evaluación oficial aprobada del mismo alumno, impide proponer o decidir la propia, limita los grados juveniles a menores, exige un grado superior al vigente al aprobar (o el paso de juvenil a adulto) y fija el grado anterior. Una sola propuesta abierta por alumno y disciplina. Las decididas no se borran (`promotion_no_delete`, salvo el reinicio demo con `app.demo_reset`). Solo `master_issuer` actualiza (RLS `master_decides`); el alumno solo ve las aprobadas.
  - `rank_record`: el grado que deja cada aprobación (trigger `promotion_record_rank`), sin evaluación, autor ni academia. Lo leen el equipo docente de cualquier academia donde el alumno está aprobado (menores: con consentimiento para esa academia) y el propio alumno o su acudiente. `tenant_id` y `promotion_id` no se pueden leer (grants por columna). Append-only; nadie lo escribe a mano.
  - `app.current_rank(identity, discipline)`: el grado más alto en `rank_record` (no el más reciente), sin SECURITY DEFINER.
- API (OpenAPI 0.13.0):
  - `/v1/rank-schemes`;
  - `/v1/promotions` (lista, proponer con Idempotency-Key) y `POST {id}/decision` (`@Roles('master_issuer')`, emite `promotion.approved` con ids solamente);
  - `/v1/goals` y `{id}/close`;
  - `/v1/students/{id}/progress`: grado, indicadores privados (asistencia desde el grado, días en el grado, evaluaciones aprobadas, última recomendación y porcentaje por dimensión de la última aprobada), objetivos y graduaciones;
  - lado del sujeto: `/v1/me/progress`, `/v1/me/goals` (ids generados por el cliente) y `{id}/close`.
  - Todo auditado (`promotion.*`, `goal.*`).
- Web:
  - `/academia/alumnos` y `/academia/alumnos/[id]`: indicadores, proponer (solo grados superiores al vigente), decidir si se es maestro emisor, objetivos del maestro.
  - `/academia/graduaciones`: propuestas pendientes con aprobar o rechazar.
  - `/progreso`: grado, graduaciones aprobadas y objetivos personales, también para menores a cargo.
  - Persona demo `demo-master` (instructor y `master_issuer`). Enlaces desde `/empezar`. i18n es/en/pt.
- Seed: una evaluación anterior aprobada por `demo-master`, la graduación blanco 2 franjas que se apoya en ella y un objetivo del maestro.

Evidencia:
- `graduation.int-spec.ts` (3 pruebas): graduaciones (solo sobre evaluación aprobada, solo el maestro decide, nunca baja, nadie la suya, RLS y trigger por SQL, sin fuga a otro tenant; otra academia ve el cinturón pero no `tenant_id` ni `promotion_id`; nadie escribe un grado a mano; el replay de un objetivo respeta el consentimiento revocado), objetivos (personales invisibles para la academia incluso por SQL directo) y progreso del alumno (menores sin consentimiento → 404; grados juveniles con consentimiento).
- `pnpm test:integration` → 108/108 sobre base nueva. `lint`, `typecheck`, `test`, `build` y `format:check` → OK.
- Recorrido en Chromium (Playwright, local, sin commitear): el instructor propone cinturón azul y no puede decidir; `demo-master` la aprueba desde graduaciones por decidir; el alumno ve el grado nuevo, crea y cierra un objetivo personal; el acudiente puede crear objetivos para su menor.

Deuda:
- Objetivos sugeridos por IA (Sensei, E03).
- Credencial firmada de la graduación (E01-03) y revocación con dos aprobadores (E01-05).
- Grados propios por academia; hoy solo el catálogo BJJ global.
- De la parte 1: no se edita una evaluación devuelta y la lista de alumnos no filtra por la academia de la rúbrica.
- Al cerrar E02-02, E02-04 sigue BLOCKED hasta que cierre E02-03.

## Sesión 2026-11-25 · E02-03 parte 1: diario y sparring privados (rama `claude/project-thread-h5wcmi`)
Cubre D03-06 y parte de D03-05, D03-07, D03-16 y D01-08 (US05: privado; compartir granular y revocable; distingue auto/validado). E02-03 sigue abierto: faltan historial y métricas (parte 2) y medios del diario (parte 3).

Decisiones de diseño (dentro de lo aprobado, sin decisión nueva de producto):
- La entrada es del sujeto, no de la academia: sin tenant, como los objetivos personales.
- El compañero de sparring es un texto libre que escribe el alumno; nunca se enlaza a la cuenta del compañero, así que no hay datos de un tercero en otra cuenta ni notificaciones.
- Compartir es por entrada y por afiliación. Validar es del equipo docente de la academia con la que se compartió, y nombra la versión que vio: si el alumno edita la entrada, vuelve a "registrado por ti".

Hecho:
- Migración `0012_training_journal.sql`:
  - `journal_entry` (diario o sparring; modalidad `gi`/`nogi`; fecha no futura; etiquetas, técnicas, objetivo propio opcional; `source = 'self'`; versión).
  - `sparring_round` (1–30 rondas; minutos; compañero como texto; resultado opcional de lista cerrada; posiciones `pos-*` del catálogo).
  - `journal_share` (activo o revocado; solo con una afiliación aprobada del mismo sujeto; menores con consentimiento vigente; después solo se revoca).
  - `journal_validation` (por tenant y versión; nunca el sujeto ni quien actúa por él; inmutable).
  - Ninguna política de `journal_share` o `journal_validation` lee `journal_entry`: lo que necesita las dos tablas va en triggers, así no hay recursión de RLS. Sin SECURITY DEFINER.
  - Borrar una entrada borra sus rondas, shares y validaciones (cascada). La auditoría guarda ids, nunca las notas.
- API (OpenAPI 0.14.0): `/v1/me/journal` (listar, crear con id del cliente, `PUT` con versión, `DELETE`), `/v1/me/journal/{id}/shares` y `DELETE …/shares/{affiliationId}`; equipo docente: `GET /v1/students/{id}/journal` y `POST /v1/journal/{id}/validation`.
- Web: `/diario` (entradas propias y de menores a cargo, nuevo diario, nuevo sparring con hasta 5 rondas, compartir, dejar de compartir y borrar) y sección "Diario compartido" en `/academia/alumnos/[id]` con "Validar sparring". Enlaces desde `/empezar` y `/progreso`. i18n es/en/pt.
- Seed: una entrada de diario y dos de sparring del alumno demo; una compartida con la academia A y validada por el instructor.

Evidencia:
- `journal.int-spec.ts` (3 pruebas): privado por defecto (API y SQL), compartir solo con afiliación propia, el equipo docente ve solo lo compartido y recepción/exalumno no, otro tenant no ve nada ni por SQL, el staff no edita ni comparte, revocación inmediata, el share no se reactiva ni se borra, la auditoría no contiene las notas; validación solo de sparring compartido, por versión, nunca la propia, otra academia no puede, editar vuelve a "registrado por ti", la validación no se falsifica ni se edita por SQL, borrar arrastra todo; menores: lo lleva el acudiente, sin consentimiento la academia deja de verlo y no se comparte nada nuevo.
- `pnpm test:integration` → 111/111. `lint`, `typecheck`, `test` (más `journal.test.mjs`), `build` y `format:check` → OK.
- Recorrido en Chromium (Playwright, local, sin commitear): el alumno registra un sparring No-Gi de 2 rondas y lo comparte; el instructor lo ve en la ficha y lo valida; el alumno lo ve validado, deja de compartirlo (el instructor deja de verlo) y lo borra.

Deuda:
- Historial y métricas por modalidad (parte 2); fotos, video y voz (parte 3, necesita storage por sujeto: hoy las llaves son por tenant).
- La web aún no edita entradas (la API sí) ni enlaza un objetivo.
- El `POST /v1/sparring` del simulador Python sigue en el contrato como `x-implementation: demo`.

## Sesión 2026-11-25 · E02-03 parte 2: historial y métricas Gi/No-Gi (rama `claude/project-thread-h5wcmi`)
Cierra D03-16 y avanza D01-08 y D03-09. E02-03 sigue abierto: falta la parte 3 (fotos, video y voz del diario).

Decisiones de diseño (dentro de lo aprobado, sin decisión nueva de producto):
- La modalidad de una clase es una columna de la sesión (`gi` por defecto, así las clases anteriores siguen siendo Gi). La elige quien crea la clase.
- Historial y métricas son del lado del sujeto (sin tenant): solo los ve el titular o el acudiente verificado de un menor, con lo que RLS ya les deja ver. El equipo docente no tiene vista de métricas todavía (deuda).
- Solo cuentan clases con asistencia confirmada, graduaciones aprobadas y metas logradas. Las rondas y sus resultados son autorregistrados; el sparring validado se cuenta aparte. Nada de esto asciende a nadie.
- Las fechas del historial se muestran en `America/Bogota` (la región del demo); las sedes tienen su propia zona, pero no son legibles fuera del tenant.

Hecho:
- Migración `0013_modality_history.sql`: `class_session.modality` (`gi`/`nogi`, por defecto `gi`) e índice `journal_entry (identity_id, modality, occurred_on)`.
- API (OpenAPI 0.15.0): `modality` en `ClassSession` y en `POST /v1/sessions` (entra en la huella de idempotencia). `GET /v1/me/history?identity_id` (línea de tiempo de clases, graduaciones, metas y diario, 300 máx.) y `GET /v1/me/metrics?identity_id&discipline_code&days=30|90|365` (por modalidad: clases, entradas de diario, sesiones de sparring, sparring validado, rondas, minutos y resultados; y las 10 posiciones más trabajadas). Identidad que no se puede representar → 404.
- Web: selector de modalidad al crear una clase y modalidad visible en la lista y la ficha; página `/historial` con tabla por modalidad, filtro de periodo, selector de menor a cargo y línea de tiempo. Enlaces desde `/empezar`, `/progreso` y `/diario`. i18n es/en/pt. Estilo `.mas-table`.
- Seed: el open mat demo (con la asistencia del alumno) es No-Gi.

Evidencia:
- `history.int-spec.ts` (3 pruebas): modalidad inválida → 422, sin modalidad → Gi, contrato `ClassSession`; una asistencia No-Gi confirmada suma solo en No-Gi; diario y sparring suman en su modalidad con rondas, minutos, resultados y posiciones; el sparring propio no cuenta como validado; el periodo excluye entradas viejas y "todo" las incluye; periodo o disciplina inválidos → 422; contrato `HistoryItem` y `MyMetrics`; el acudiente lee historial y métricas del menor y solo del menor; alumno, instructor, dueño y dueño de otro tenant → 404 para el menor; el instructor → 404 para el historial de su alumno por esta ruta; sin token → 401.
- `pnpm test:integration` → 114/114 (16 suites). `lint`, `typecheck`, `test` (más `history.test.mjs`), `build` y `format:check` → OK. Base recreada desde cero (`docker compose down -v`, migrate, seed).
- Recorrido en Chromium (Playwright, local, sin commitear): el alumno ve en `/historial` la tabla Gi/No-Gi (la clase No-Gi del seed cuenta en No-Gi), cambia el periodo y ve la línea de tiempo; el acudiente ve la del menor; el dueño crea una clase No-Gi y la ficha la muestra.

Deuda:
- Fotos, video y voz del diario (parte 3; necesita storage por sujeto).
- Métricas y perfil técnico para el equipo docente (D03-09), y dominio por técnica.
- Editar la modalidad de una clase existente (no hay edición de sesiones aún).

## Sesión 2026-11-25 · E02-03 parte 3: fotos, voz y video del diario (rama `claude/project-thread-h5wcmi`)
Cierra D03-07 y con eso E02-03 pasa a DONE; E02-04 pasa a READY (sus dependencias E02-02 y E02-03 están DONE).

Decisión de Ian (2026-11-25, tarjeta en el hilo): fotos, voz y video corto en V1, con fotos de hasta 5 MB, voz de hasta 10 MB y video de hasta 25 MB, verificando el tipo real y quitando los metadatos de las fotos; el antivirus queda como deuda detrás de un flag.

Decisiones de diseño (dentro de lo aprobado):
- Los medios son del sujeto, no de la academia: el storage pasa de "solo tenants" a dueños `tenants/<uuid>` o `subjects/<uuid>`, con las mismas llaves generadas por el servidor y tokens firmados por dueño, llave y operación.
- Un medio sigue las reglas de su entrada: lo sube el titular o el acudiente de un menor; el equipo docente solo lo lee mientras la entrada está compartida con su academia (y, si es menor, con consentimiento vigente). El staff no sube ni borra.
- Agregar o quitar un medio es editar la entrada: sube su versión, así una validación anterior deja de aplicar (igual que las rondas).
- Máximo 6 medios por entrada y 200 MB por persona, por el presupuesto de USD 30/mes. Ajustables.
- El navegador nunca tiene el token de la API (ADR-015): la web sirve los bytes por `/medios/[entrada]/[medio]`, que los pide a la API con la sesión y pasa sus cabeceras de seguridad.

Hecho:
- `StorageService`: dueños por tenant o por sujeto, `remove` del lado del servidor y límite por objeto de 25 MB (cada llamada pasa uno menor).
- Migración `0014_journal_media.sql`: `journal_media` (tipo de una lista cerrada, tamaño por tipo, sha256, llave dentro del espacio del dueño, RLS como `sparring_round`, trigger con dueño tomado de la entrada, máximo por entrada, cuota por persona y bloqueo mientras haya validación de la versión vigente).
- API (OpenAPI 0.16.0): `PUT/GET/DELETE /v1/me/journal/{id}/media/{mediaId}` (cuerpo binario; 201, 200 al reintentar el mismo archivo, 409 otro archivo con el mismo id, 413, 415, 422) y `GET /v1/journal/{id}/media/{mediaId}` para el equipo docente. `JournalEntry.media`. Respuestas con `nosniff`, CSP `sandbox` y `no-store`. Borrar la entrada borra los archivos. Flag `JOURNAL_MEDIA` (on por defecto en local/test/demo).
- `media.ts`: firma real (JPEG, PNG, WebP, MP4/QuickTime, WebM, Ogg, MP3) contra el Content-Type declarado; se quitan EXIF/XMP/comentarios de JPEG, texto/EXIF de PNG y EXIF/XMP de WebP.
- Web: adjuntar y quitar en `/diario` con nota de límites y privacidad; fotos, audio y video en `/diario` y en "Diario compartido" de la ficha del alumno; `bodySizeLimit` de server actions a 26 MB. i18n es/en/pt.

Evidencia:
- `media.int-spec.ts` (5 pruebas): la foto se guarda sin EXIF ni comentario y se sirve con sus cabeceras; reintento 200, otro archivo con el mismo id 409; PNG como JPEG, script como PNG, HTML, SVG, vacío y demasiado grande se rechazan; borrar el medio y la entrada borra los archivos; privado por defecto (otras personas, el instructor antes de compartir y el staff por SQL no ven nada); al compartir el instructor lo ve, otra academia no, exalumno y alumno como staff 403, revocar corta el acceso; agregar un medio vuelve la entrada a "registrado por ti"; por SQL no se agregan ni quitan medios de una versión validada, ni con llave de otra persona o de un tenant, ni como staff; máximo 6; menores: el acudiente los guarda en el espacio del menor y nadie más los ve; con el flag apagado la ruta no existe.
- `journal-media.spec.ts` y `storage.spec.ts` (unidad): limpieza de metadatos, firmas, límites y aislamiento de dueños. `journal.test.mjs` (web): tipos y tamaños.
- `pnpm test:integration` → 119/119 (17 suites). `lint`, `typecheck`, `test`, `build` y `format:check` → OK.
- Recorrido en Chromium (local, sin commitear): el alumno sube una foto JPEG generada por el navegador con un EXIF falso; la web la muestra y la API la sirve sin EXIF y más liviana; el instructor no la ve antes de compartir y sí después en la ficha; el alumno la quita y la fila y el archivo desaparecen.

Deuda:
- Antivirus (ClamAV u otro) antes de cualquier ambiente con personas reales; hasta entonces el flag `JOURNAL_MEDIA` permite apagarlo.
- Los audios y videos conservan los metadatos de su contenedor (pueden traer ubicación); quitarlos necesita un remuxer.
- Seed sin medios de demo; los archivos de entradas demo borradas por el reset del seed quedan huérfanos en el directorio local.
- Sin miniaturas ni transcodificación; el video se reproduce en el formato que se subió.

## Sesión 2026-11-25 · E02-04 parte 1: resultados de competencia verificados (rama `claude/project-thread-h5wcmi`)
Cubre D03-11. E02-04 sigue READY hasta la parte 2 (panel del acudiente, D03-14).

Decisiones de diseño (dentro de lo aprobado; la especificación solo nombra "competencias verificadas e integraciones viables"):
- Un resultado es una entrada del diario de tipo `competition`, con un detalle: evento, organizador, categoría, puesto (1 = oro; vacío = sin puesto), combates ganados y perdidos, y un enlace https opcional a los resultados publicados. Así hereda todo lo del diario: privado por defecto, se comparte por academia y se revoca, lo registra el titular o el acudiente de un menor, y admite fotos o video como evidencia (D03-07).
- "Verificado" es la validación del diario: el equipo docente de una academia con la que se compartió confirma la versión vigente; nunca el titular ni su acudiente. Editar el resultado o sus medios lo vuelve a "registrado por ti".
- Un resultado nunca gradúa a nadie ni cuenta para una graduación.
- El enlace de evidencia solo se muestra (con `rel="noopener noreferrer nofollow"`); la plataforma nunca lo descarga.
- Integraciones con plataformas de torneos: ninguna es viable en V1 (no hay proveedor aprobado dentro de los USD 30/mes y no se usan datos reales). Queda el enlace de evidencia como puente.

Hecho:
- Migración `0015_competitions.sql`: tipo `competition` en `journal_entry`; tabla `competition_result` (1 por entrada, RLS como `sparring_round`, trigger que toma el dueño de la entrada y bloquea cambios mientras haya validación de la versión vigente); trigger diferido que exige el detalle al confirmar; la validación acepta sparring y competencia, no diario.
- API (OpenAPI 0.17.0): `competition` en crear y editar entradas y en `JournalEntry` (`CompetitionResult`); `kind=competition` en la lista; `POST /v1/journal/{id}/validation` verifica resultados; `HistoryItem.placement`; métricas por modalidad con competencias, verificadas, podios y combates ganados/perdidos.
- Web: formulario "Registrar resultado de competencia" en `/diario`, vista del resultado en `/diario` y en la ficha del alumno con botón "Verificar resultado", línea en `/historial` y filas nuevas en la tabla de métricas. i18n es/en/pt.

Evidencia:
- `competition.int-spec.ts` (3 pruebas): privado hasta compartir; la academia lo ve y lo verifica, otra academia no ve ni el detalle; historial y métricas lo cuentan; el número de graduaciones no cambia; por SQL no se borra el detalle de una versión verificada y el staff no lo toca; editar lo vuelve a "registrado por ti"; cuerpos inválidos (sin detalle, puesto 0, 31 combates, `http://`, `javascript:`, campos extra, rondas en una competencia, detalle en diario o sparring) 422; una entrada de competencia sin detalle no se confirma; no hay detalle en un sparring ni en la entrada de otra persona, ni dos por entrada; menores: el acudiente lo registra y comparte, la academia lo verifica, el acudiente no puede y otro adulto no lo ve.
- `journal.test.mjs` (web): lectura del formulario y solo enlaces https.
- `pnpm test:integration` → 123/123 (18 suites). `lint`, `typecheck`, `test`, `build` y `format:check` → OK.
- Recorrido en Chromium (local, sin commitear): el alumno registra un resultado (puesto 2, 3-1, con enlace) y lo comparte; el instructor lo ve en la ficha y lo verifica; `/historial` lo muestra como "validado por una academia" y las métricas Gi cuentan 1 competencia verificada, 1 podio, 3 ganados y 1 perdido.

Deuda:
- Integraciones con plataformas de torneos (sin proveedor aprobado).
- Sin catálogo de eventos ni de categorías: el evento y la categoría son texto libre.

## Sesión 2026-11-25 · E02-04 parte 2: panel del acudiente (rama `claude/project-thread-h5wcmi`)
Cierra E02-04 ("evidencia y panel limitado"). D03-14 queda PARTIAL: falta la comunicación supervisada, que necesita el módulo de mensajería.

Decisiones de diseño (dentro de lo aprobado; D03-14 y US12 "vínculo confirmado, perfil menor no público, no DM adulto-menor"):
- Un solo resumen por menor, del lado del sujeto y sin tenant: el acudiente ve solo lo que ya podía leer uno por uno (afiliaciones, consentimientos, grado, asistencia, objetivos y el diario del menor). RLS decide qué menores aparecen; para cualquier otra persona la lista está vacía.
- El panel no copia datos ni crea vistas nuevas para las academias: es de solo lectura, salvo retirar o volver a dar el consentimiento, que ya existía en la API y no tenía pantalla.
- El perfil del menor sigue sin ser público y no hay mensajes directos; el panel lo dice.

Hecho:
- API (OpenAPI 0.18.0): `GET /v1/me/guardian` → `{ minors: GuardianMinor[] }` con academias (estado de la afiliación y último consentimiento: id, estado, vencimiento y si está vigente), grado por disciplina, clases confirmadas en 30 días y la última, objetivos abiertos y logrados, resultados de competencia y verificados, y entradas compartidas.
- Web: `/acudiente` (enlazado desde `/empezar` para acudientes) con una sección por menor, botones "Retirar consentimiento" (explica qué deja de ver la academia) y "Dar consentimiento con este documento" (muestra el documento vigente), y enlaces al historial, diario, progreso y asistencia. i18n es/en/pt.

Evidencia:
- `guardian-panel.int-spec.ts` (3 pruebas): sin sesión 401; el acudiente ve solo a su menor con la forma del contrato; alumno adulto, instructor y owner de otra academia ven una lista vacía; objetivos, resultados, compartir y verificar se reflejan en los contadores; retirar el consentimiento lo muestra como retirado y no vigente, y volver a darlo lo restablece.
- `guardian.test.mjs` (web): qué acción de consentimiento se ofrece según el estado.
- `pnpm test:integration` → 126/126 (19 suites). `lint`, `typecheck`, `test`, `build` y `format:check` → OK.
- Recorrido en Chromium (local, sin commitear): el acudiente entra desde `/empezar`, ve al menor con consentimiento vigente, lo retira y la página lo muestra retirado con el documento para darlo de nuevo; al darlo, la base guarda un consentimiento nuevo vigente.

Deuda:
- Comunicación supervisada acudiente–academia (D03-14), con el módulo de mensajería.
- El panel enlaza a las páginas generales (diario, progreso, asistencia), que muestran a todas las personas que el acudiente acompaña; solo el historial filtra por menor.

## Sesión 2026-12-15 · E01-02 parte 1: historial previo con niveles de confianza (rama `claude/project-thread-uxpjk2`)
E01-02 era la única tarea READY del backlog. Pasa a IN_PROGRESS: esta parte cubre D01-07 y D02-05; el linaje colaborativo (D02-07) va en la parte 2.

Decisiones de diseño (dentro de lo aprobado: máquina "Revisión histórica" self_declared → corroborated → verified → certified con guardas "evidencia; instructor; solo emisor competente certifica; sin promoción por votos", y domain.md "testimonios no equivalen a ascensos oficiales"):
- Un registro (claim) es del sujeto, sin tenant, como el diario: un grado previo (cinturón, franjas, fecha) o un periodo de entrenamiento (academia, desde-hasta), con academia, maestro y país escritos por la persona y nunca enlazados a cuentas. Lo escribe el titular o el acudiente verificado de un menor.
- Privado por defecto; se comparte por afiliación y se revoca (menores: con consentimiento vigente).
- Evidencia: enlaces https (nunca descargados) y documentos (foto o PDF del certificado, 5 MB, hasta 10 por registro y 50 MB por persona, por el presupuesto). Fotos sin EXIF/XMP; PDF con cabecera real y sin JavaScript, acciones de lanzamiento, archivos incrustados, rich media ni XFA (también con nombres escapados `#xx` y dentro de object streams comprimidos, que se descomprimen con límite; PDF cifrados o con object streams en otro filtro se rechazan). Los PDF se descargan como adjunto, nunca se abren en línea.
- Atestaciones del equipo docente de una academia con la que se compartió, sobre la versión vigente: testimonio (owner, instructor, master_issuer), verificación (instructor o master_issuer, exige evidencia) y certificación (master_issuer, solo grados ya verificados por esa misma academia). Nadie atesta su propia historia ni la de un menor que representa.
- El nivel de confianza se calcula, no se guarda: certificado > verificado > corroborado (un testimonio o cualquier evidencia) > autodeclarado. Cualquier número de testimonios se queda en corroborado. Editar el registro o quitar evidencia sube la versión y las atestaciones anteriores dejan de contar (se muestran como de una versión anterior).
- El staff calcula el nivel solo con las atestaciones de su academia, para no revelar en qué otras academias está la persona.
- Nada de esto escribe `rank_record` ni `promotion`: un grado previo, aun certificado, es historia y no cambia el grado vigente.
- "Emisor competente" = rol master_issuer en la academia. Comparar el grado del propio maestro con el certificado espera a IssuerAuthority/linaje.

Hecho:
- Migración `0016_history_claims.sql`: `history_claim`, `history_evidence`, `history_share`, `history_attestation` (inmutable); triggers de fechas y catálogo de grados, dueño tomado del registro, cuota, bloqueo de borrar evidencia atestada en la versión vigente, reglas de cada atestación; RLS sujeto/staff compartido y rol por tipo de atestación; auditoría `history.*` sin notas.
- API (OpenAPI 0.19.0): `GET/POST /v1/me/history-claims`, `PUT/DELETE /v1/me/history-claims/{id}`, compartir y dejar de compartir, `POST .../evidence` (enlace), `PUT/GET/DELETE .../evidence/{evidenceId}` (documento binario), `GET /v1/students/{id}/history-claims`, `POST /v1/history-claims/{id}/attestations`, `GET /v1/history-claims/{id}/evidence/{evidenceId}`. Esquemas `HistoryClaim`, `HistoryEvidence`, `HistoryAttestation`, `HistoryClaimList`. Flag `HISTORY_EVIDENCE` (on por defecto) solo para documentos.
- Seed: tres registros sintéticos del alumno demo (un periodo verificado, un grado con testimonio y uno solo declarado), con enlaces ficticios.
- Web: `/historial-previo` (registrar, evidencia, compartir, borrar, insignia de nivel), proxy `/evidencia/[claim]/[evidence]` y sección "Historial previo compartido" en la ficha del alumno con los botones que el rol permite. Enlaces desde `/empezar`. i18n es/en/pt.

Evidencia:
- `history-claims.int-spec.ts` (7 pruebas): privado por defecto; compartir y revocar; otra academia 404; testimonios suben solo a corroborado; verificar sin evidencia 422; owner no verifica ni certifica, instructor no certifica, maestro certifica solo tras verificar; certificar no cambia `rank_record`; editar y quitar evidencia vuelven obsoletas las atestaciones; nadie atesta lo suyo; los periodos no se certifican; validaciones de catálogo, fechas, país, enlaces y campos extra; documentos (EXIF quitado, PDF con JavaScript escapado o no, HTML como PDF, SVG, tipo cambiado, >5 MB) y acceso del staff solo mientras está compartido; borrar el registro borra los archivos; flag apagado; menores con acudiente; RLS directa por SQL.
- `history-evidence.spec.ts` (unidad, 4) y `prior-history.test.mjs` (web, 4).
- `pnpm test:integration` → 133/133 (20 suites). `format:check`, `lint`, `typecheck`, `test` y `build` → OK.
- Recorrido en Chromium (local, sin commitear): el alumno registra un azul previo, agrega enlace y PDF y lo comparte; el maestro emisor lo ve en la ficha, lo verifica y lo certifica; el PDF se descarga como adjunto; el alumno lo ve "Certificado".

Pregunta abierta para Ian: ¿un grado previo certificado debe contar como grado vigente (por ejemplo, para que la academia no proponga uno menor)? Hoy no cuenta.

Deuda:
- Antivirus para documentos (igual que los medios del diario); los PDF conservan sus metadatos.
- Linaje colaborativo y explorable (D02-07): hecho en la parte 2 (abajo).
- Sin pantalla móvil todavía.

## Sesión 2026-12-15 · E01-02 parte 2: linaje colaborativo (rama `claude/project-thread-uxpjk2`)
Cierra E01-02 (D02-07). E01-03 (VC signer) pasa a READY.

Decisiones de diseño (dentro de lo aprobado: D02-07 "colaborativo, explorable, con fuentes y validación" y domain.md "no asume relaciones no confirmadas, evita ciclos, testimonios no equivalen a ascensos"):
- Participar es opcional: un adulto publica un perfil de linaje con el nombre que quiere mostrar y si es visible. Los menores nunca tienen perfil (sin perfil público), así que nunca aparecen.
- Una relación es "maestro → alumno" en una disciplina: entrenó con (periodo) o recibió un grado de (cinturón y fecha opcional). La propone cualquiera de los dos y queda confirmada solo cuando el otro confirma. Nadie más confirma: ni academias, ni terceros, ni votos. Cualquiera de los dos puede retirarla después.
- Lo pendiente, rechazado o retirado solo lo ven sus dos personas. Lo confirmado entre perfiles visibles lo ve cualquiera con sesión, y se explora hacia arriba (maestros, hasta 6 niveles) y hacia abajo (alumnos, hasta 3).
- Fuentes: enlaces https (nunca descargados) o citas (libro, acta, archivo), añadidas por cualquiera de los dos, máximo 10, con quién las añadió. Confianza calculada: sin confirmar, confirmada, confirmada con fuentes.
- Sin ciclos: confirmar falla si el alumno ya es, por relaciones confirmadas, maestro del maestro. Para que el trigger vea todo el grafo sin SECURITY DEFINER, un perfil no se puede ocultar mientras tenga relaciones confirmadas y solo se confirman relaciones entre perfiles visibles. Un lock por disciplina serializa las confirmaciones.
- Una relación no se edita: se retira y se propone otra. Nada escribe `rank_record` ni `promotion`.
- Por ahora los nodos son solo personas con identidad en la plataforma. Maestros históricos sin cuenta (por ejemplo, fundadores) quedan como deuda.

Hecho:
- Migración `0017_lineage.sql`: `lineage_profile`, `lineage_edge`, `lineage_source` (inmutable), triggers de forma, transiciones y ciclo; RLS por extremo y lectura de lo confirmado; auditoría `lineage.*`.
- API (OpenAPI 0.20.0): `GET /v1/me/lineage`, `PUT /v1/me/lineage/profile`, `POST /v1/me/lineage/edges`, `POST .../edges/{id}/confirm|reject|withdraw`, `POST/DELETE .../edges/{id}/sources[/{sourceId}]`, `GET /v1/lineage/profiles?q=`, `GET /v1/lineage/{identityId}`. Esquemas `LineageProfile`, `LineagePerson`, `LineageEdge`, `LineageSource`, `MyLineage`, `LineageGraph`.
- Seed: perfiles del maestro, instructor, alumno, exalumno y alumno B; tres relaciones confirmadas (dos con fuentes) y una pendiente para el maestro.
- Web: `/linaje` (perfil, por responder, mis relaciones con fuentes, buscar y proponer) y `/linaje/[id]` (maestros y alumnos por nivel). Enlace desde `/empezar`. i18n es/en/pt.

Evidencia:
- `lineage.int-spec.ts` (8 pruebas): perfil opcional y solo adultos (acudiente de menor 422, sin identidad 403); búsqueda con comodines literales; perfil oculto fuera de búsqueda y grafo; propuesta privada hasta confirmar; quien propone no confirma ni rechaza; reintento idempotente y conflicto; rechazar y retirar; no se oculta con relaciones confirmadas; ciclo rechazado; catálogo de grados y fechas; fuentes solo de los dos extremos y borrables solo por quien las añadió; RLS directa por SQL (lectura de pendientes, proponer a nombre de otro, confirmar el otro lado, editar, contexto de tenant); `rank_record` sin cambios; ocultar un perfil y confirmar una de sus relaciones a la vez se serializan (lock por persona) y la segunda falla; `/v1/me/lineage` lista todas las relaciones vivas y solo las 50 cerradas más recientes.
- `lineage.test.mjs` (web, 5).
- `pnpm test:integration` → 141/141 (21 suites). `format:check`, `lint`, `typecheck`, `test` y `build` → OK.
- Recorrido en Chromium (local, sin commitear): el maestro confirma la propuesta pendiente; el alumno busca al maestro y propone "recibió azul"; el maestro confirma; el alumno B explora el linaje del maestro y ve sus cuatro alumnos con fuentes.

Deuda:
- Maestros históricos sin cuenta en la plataforma (nodos externos con fuentes) y un pasaporte público completo (D02-04).
- Si una identidad pasa a menor después de publicar su perfil, el perfil no se oculta solo.
- En el explorador cada persona aparece una vez, en el nivel más cercano.
- Sin pantalla móvil todavía.

## Sesión 2026-12-15 · E01-03: credenciales verificables (rama `claude/project-thread-uxpjk2`)
Cierra E01-03. E01-04 (anclaje en testnet) pasa a READY. Formato elegido por Ian en tarjeta de decisión: ADR-016 (W3C VC 2.0 + Data Integrity `eddsa-jcs-2022`).

Decisiones de diseño (dentro de `08_BLOCKCHAIN/design.md`, D02-14, D08-07 y D08-08):
- Una credencial solo existe para una graduación aprobada y la emite explícitamente un maestro emisor del tenant (nunca el alumno, nunca automática). Es inmutable: una por graduación, un segundo clic devuelve la misma.
- El titular aparece con un seudónimo aleatorio por credencial; el documento firmado solo lleva el grado, la fecha y el nombre de la academia. La base rechaza cualquier otro campo (lista permitida en el trigger).
- Emisor `did:key` Ed25519 con llave en `ISSUER_SIGNING_KEY` (vacía: emitir queda apagado con 503). El seed publica la mitad pública; una llave nueva retira la anterior, que se conserva para seguir verificando lo que firmó. CI genera una llave efímera por corrida.
- El verificador responde VERIFIED, INVALID o UNKNOWN: alterar la firma es INVALID aunque falte la lista de llaves; sin lista, con llave desconocida o con `credentialStatus` sin servicio, es UNKNOWN.
- Exportar (D02-14): paquete con la credencial, el historial de llaves e instrucciones. La credencial de un menor la exporta su acudiente verificado.

Hecho:
- `packages/vc` (nuevo, sin dependencias de terceros, WebCrypto): JCS (RFC 8785), base58btc, Multikey/did:key, `createProof`/`verifyProof` eddsa-jcs-2022, `verifyCredential`, CLI `mas-vc-verify` y `keygen`.
- Migración `0018_credentials.sql`: `credential_issuer_key` (solo se retira, una activa) y `credential` (append-only, trigger que compara el documento con la graduación, RLS por staff, maestro emisor y titular/acudiente, consentimiento de menores, auditoría `credential.*`).
- API (OpenAPI 0.21.0): `POST /v1/promotions/{id}/credential`, `GET /v1/me/credentials`, `GET /v1/me/credentials/{id}/export`, `GET /v1/credential-issuer/keys` (público). `Promotion.credential_id`. Evento `credential.signed` para el anclaje.
- Web: botón "Emitir credencial verificable" en la ficha del alumno; `/credenciales` (lista y descarga); `/verificar` público que verifica en el navegador contra las llaves publicadas (las del paquete se ignoran y se avisa si difieren). i18n es/en/pt.

Evidencia:
- `packages/vc`: 18 pruebas, incluidos los vectores del apéndice B de vc-di-eddsa (hashes byte a byte y la prueba oficial verifica; la llave secreta del ejemplo no se versiona), manipulación, ventanas de llave, rotación y el CLI.
- `credentials.int-spec.ts` (5): solo el maestro emisor del tenant emite; idempotencia; documento sin identidad ni nombre; verificación con las llaves públicas y manipulación INVALID; auditoría y outbox; lista y export del titular, nadie más; acudiente exporta la del menor; 503 sin llave; trigger (append-only, lista permitida, documento distinto a la graduación, emitir la propia, llave retirada) y llaves solo retirables.
- `credentials.test.mjs` (web, 3); `config.spec.ts` (llave inválida falla al arrancar).
- `pnpm test:integration` → 146/146. `format:check`, `lint`, `typecheck`, `test` y `build` → OK.
- Recorrido en Chromium (local): el maestro emite; el alumno descarga; `/verificar` sin sesión → "Verificada"; con el grado cambiado a negro → "No válida". `mas-vc-verify` con `--keys-url` → VERIFIED.

Deuda:
- MFA del maestro emisor (pendiente de ADR-010) y KMS/HSM para producción.
- Contexto JSON-LD propio publicado (hoy los términos caen en el `@vocab` de VC 2.0).
- Estado/revocación (E01-05), anclaje (E01-04), PDF/QR (E01-05) y pantalla móvil.

## Sesión 2026-12-16 · E01-04 parte 1: anclaje en lotes Merkle contra cadena local (rama `claude/project-thread-uxpjk2`)
E01-04 sigue READY: esta parte deja listo todo lo que no necesita red pública. Falta la transacción real en Base Sepolia y el benchmark contra Polygon Amoy, que esperan la decisión de Ian (librería de firma o `cast` desde Actions) y una billetera nueva con fondos de faucet oficial. Nada aquí se presenta como blockchain pública: la cadena es Anvil local y la interfaz lo dice.

Decisiones de diseño (dentro de `08_BLOCKCHAIN/design.md` y D08-07):
- Hoja = SHA-256(0x00 ‖ nonce aleatorio de 256 bits ‖ digest JCS de la credencial firmada); nodo = SHA-256(0x01 ‖ izq ‖ der); un nodo impar sube sin cambios. Esquema `mas-merkle-sha256/1`.
- Lotes sin tenant (mezclan academias, más multitud por raíz), orden barajado y batch id aleatorio. En cadena solo selector, batch id y raíz (verificado leyendo el input de la transacción).
- Registros (`anchor_registry`) con historial como las llaves del emisor: el verificador solo acepta los contratos que el emisor publica; un contrato ajeno con la misma raíz es INVALID. La base rechaza chain ids que no sean Anvil (31337) o testnets conocidas (Base Sepolia, Amoy, Sepolia).
- Estados del lote: pending → submitted → anchored; transacción caída o revertida, raíz desaparecida (reorg, reinicio de testnet) o registro rotado → vuelve a pending con el mismo batch id, así la prueba del titular sigue valiendo. Antes de enviar se busca el evento por batch id para no anclar dos veces tras una caída.
- Lecturas por JSON-RPC con `fetch` y sin dependencias (`packages/vc/src/rpc.ts`), así verifican el navegador y el CLI. Envío solo a Anvil con su cuenta de desarrollo desbloqueada: no existe llave privada en ningún lado. Firmar para testnet necesita secp256k1 + keccak: no se escribe a mano (design.md) y una librería requiere aprobación.

Hecho:
- `packages/vc`: `anchor.ts` (árbol, pruebas, `checkAnchor`, `credentialDigest`), `rpc.ts` (`readAnchoredRoot`, selectores), `verifyCredential` con anclaje (anchored/pending/not_anchored; manipulación o registro ajeno INVALID; cadena o lista caída UNKNOWN), CLI `mas-vc-verify --rpc`.
- Contrato: 8 pruebas Foundry, incluida una que fija por llamada cruda los selectores y el topic que usan la API y los verificadores.
- Migración `0019_credential_anchoring.sql`: `anchor_registry`, `anchor_batch` (raíz fija, transiciones válidas en trigger), `credential_anchor` (append-only). RLS: runtime solo lee (la prueba la ve quien puede leer la credencial); `mas_worker` lee solo `id, digest, issued_at` de credenciales.
- Worker: `CREDENTIAL_ANCHORING=off|local` (por defecto off), lotes por tamaño o espera, confirmaciones, backoff, reconciliación. `pnpm --filter @mas/api anchor:local` despliega y publica el registro en Anvil.
- API (OpenAPI 0.22.0): el export trae `anchor` y `anchorRegistries`; `GET /v1/credential-issuer/keys` trae `anchorRegistries`; `Credential.anchor_status`.
- Web: `/credenciales` muestra el estado del anclaje; `/verificar` consulta la raíz desde el navegador (solo sale el batch id) y rotula "cadena local de simulación". i18n es/en/pt.
- CI: el job de integración instala Foundry, compila el contrato y corre las pruebas con Anvil (en CI fallan si falta Anvil; localmente se saltan con aviso).

Evidencia:
- `packages/vc`: 36 pruebas (antes 18), con implementación de referencia independiente en `node:crypto` y RPC simulado.
- `anchoring.int-spec.ts` (5, Anvil real): lote de 2 credenciales (alumno y menor vía acudiente), confirmaciones, input on-chain mínimo, VERIFIED anclada; nonce alterado, contrato ajeno, RPC caído; rotación de registro (la prueba vieja sigue verificando) y reorg simulado con `evm_snapshot/evm_revert` (INVALID mientras falta la raíz, se reancla con el mismo batch id y vuelve a VERIFIED); guardas de la base y permisos del worker.
- `pnpm test:integration` → 151/151. `forge test` → 8/8 (Foundry 1.5.1 y solc 0.8.24 bajados de GitHub). `format:check`, `lint`, `typecheck`, `test`, `build` → OK.
- Recorrido en Chromium con Anvil, API, worker y web: el maestro emite, el worker ancla, `/credenciales` dice "Anclada", `/verificar` → "Verificada" con "cadena local de simulación" y el hash de la transacción; con el nonce alterado → "No válida" (`anchor_path_invalid`). `mas-vc-verify` → VERIFIED, con RPC caído → UNKNOWN (exit 2).
- Arreglo de paso: `history.int-spec.ts` comparaba con la fecha UTC y fallaba entre las 19:00 y las 24:00 de Bogotá; ahora usa la zona de la demo.

- Revisión de Codex (3 hallazgos, corregidos): el CLI ya no confía en los registros que trae el paquete cuando las llaves vienen de `--keys`/`--keys-url` (un titular podía emparejar una prueba inventada con su propio RPC); el worker relee el registro activo en cada vuelta (`AnchorRuntime`), así sigue una rotación sin reiniciarse; `anchor:local` tolera redesplegar en la misma dirección tras reiniciar Anvil (si es la activa la conserva, si es una retirada vuelve a desplegar). Prueba nueva con `anvil_reset` y el mismo worker.

Deuda:
- Base Sepolia real y benchmark (gate de testnet: tx en explorador). Necesita decisión de Ian, billetera de faucet y acceso de red (este entorno bloquea los RPC públicos).
- Evento `credential.anchored` del catálogo: no se emite aún (el worker no escribe al outbox y no hay consumidor).

## Sesión 2026-12-17 · E01-04 parte 2: firma para testnet con viem y benchmark (rama `claude/project-thread-uxpjk2`)
PR 30 (parte 1) mergeado el 2026-12-17. Ian eligió en tarjeta de decisión agregar `viem` a la API para firmar (frente a `cast` en Actions). E01-04 sigue READY: falta la transacción real en Base Sepolia y el benchmark en las dos redes, que necesitan una billetera nueva con fondos de faucet oficial y su llave como secreto `ANCHOR_SIGNER_KEY` (entorno `testnet` de GitHub). Este entorno bloquea los RPC públicos.

Hecho:
- `viem` 2.58.13 fijado en `apps/api` (`pnpm audit --prod --audit-level high` sin hallazgos nuevos). `ox` se iza y se mapea en `tsconfig` a sus tipos compilados (con resolución node10 TypeScript revisaba sus fuentes `.ts`).
- `src/anchoring/signer.ts`: redes permitidas Anvil, Base Sepolia, Polygon Amoy y Sepolia; cualquier otra (mainnet incluida) lanza error. `JsonRpcAnchorChain.signed` exige que la llave sea el emisor del contrato (`signer_not_registry_issuer`) y que el RPC sirva la red del registro.
- Worker: `CREDENTIAL_ANCHORING=testnet` exige `ANCHOR_SIGNER_KEY` válida y un registro activo de tipo `testnet`; la llave no se registra en logs ni errores.
- `pnpm --filter @mas/api anchor:testnet`: despliega el registro firmado, verifica que `ANCHOR_PUBLIC_RPC_URL` sirva la misma red y lo publica; imprime el enlace al explorador.
- `pnpm --filter @mas/api anchor:benchmark` y workflow manual `anchor benchmark (testnet)`: lotes sintéticos (hojas aleatorias, sin base ni personas), registro dedicado, reporte JSON `mas-anchor-benchmark/1` con gas, comisión por credencial, latencias, fallas RPC y estimación de mainnet solo si se dan supuestos de precio. El workflow sube el reporte como artefacto y lo resume en el job.

Evidencia:
- `anchoring-signed.int-spec.ts` (3, Anvil real con llave aleatoria): guardas de configuración y de mainnet, `parsePlan`, despliegue firmado, firmante equivocado y red equivocada rechazados, benchmark 1x2 + 8x1 con 2 confirmaciones, `from` de la transacción = firmante, input = selector + batch id + raíz, raíz leída igual.
- Benchmark contra Anvil (plan 1x3,10x1,100x1): 0 fallas, ~46.6k gas por lote sin importar el tamaño; con supuestos 1 gwei y 3000 USD/ETH, 0.1398, 0.0140 y 0.0014 USD por credencial (estimación, no medida en mainnet).

Deuda:
- Correr el workflow en Base Sepolia y Amoy con la billetera de faucet, enlazar las transacciones del explorador y comparar (D08-06, D02-12).
