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

## Sesión 2026-11-25 · E02-02 parte 1: rúbricas, evaluaciones, objetivos y graduaciones (rama `claude/project-thread-h5wcmi`)
Cubre en backend D03-03, D03-04, D03-08 (sin IA), D03-17, D03-18 y la parte de aprobación de D01-06 (US02, US06). La interfaz web va en el PR siguiente; E02-02 sigue READY hasta entonces.

Decisión de Ian (tarjeta, 2026-11-25): un maestro emisor puede aprobar una graduación aunque él mismo la haya propuesto. Nadie propone ni decide su propia graduación.

Hecho:
- Migración `0010_evaluation_graduation.sql`:
  - `app.has_tenant_role()`: las políticas comprueban el rol docente (owner, instructor, master_issuer) en la base, no solo en la API, para ocultar datos privados incluso a recepción.
  - Catálogo global `rank_scheme`/`rank_level`: BJJ adultos (blanco a negro) y juvenil (blanco a verde-negro), solo estructura; los clientes traducen los códigos.
  - `rubric` y `rubric_criterion`: publicada al crearse e inmutable (los criterios solo se insertan en la misma transacción); nueva versión con `based_on`; archivar con versión. Cada criterio tiene dimensión (ejecución, comprensión, aplicación) y escala 2-10.
  - `evaluation` (`official` o `self`), `evaluation_score` y `evaluation_private`, las tres append-only. Un trigger diferido exige al confirmar que todos los criterios estén puntuados. La parte privada (recomendación y nota) solo la lee el staff docente del tenant; el alumno, el acudiente, recepción y otros tenants no la ven, ni siquiera por SQL directo. La auditoría no la incluye.
  - `goal`: personales (sin tenant, nunca visibles a la academia) y del maestro (visibles al alumno; solo el staff los cierra). Abierto → logrado o descartado, con versión.
  - `promotion`: propuesta por staff docente sobre una evaluación oficial del mismo alumno, decidida solo por un `master_issuer`. El trigger fija el grado anterior al aprobar y rechaza bajar o repetir grado (se permite pasar de juvenil a adulto). Los grados juveniles son solo para menores. Una propuesta pendiente por alumno y disciplina. Las graduaciones decididas no se borran (solo el reinicio demo).
  - Menores: sin consentimiento vigente del acudiente nadie del tenant ve ni escribe sus evaluaciones, objetivos o graduaciones (políticas RESTRICTIVE).
- API (OpenAPI 0.12.0):
  - `GET /v1/rank-schemes`; `GET/POST /v1/rubrics`, `GET /v1/rubrics/{id}`, `POST /v1/rubrics/{id}/archive`;
  - `GET/POST /v1/evaluations`, `GET /v1/evaluations/{id}` (con la parte privada, solo staff docente);
  - `GET/POST /v1/promotions`, `POST /v1/promotions/{id}/decision` (solo maestro emisor; emite `promotion.approved`, evento nuevo en el catálogo);
  - `POST /v1/goals`, `POST /v1/goals/{id}/close`;
  - `GET /v1/students/{id}/progress`: grado actual e indicadores privados (asistencias desde el último grado, días en el grado, última recomendación, porcentaje por dimensión). Son datos para que decida una persona; nada asciende a partir de ellos.
  - Lado del alumno: `GET /v1/me/progress` (grados, graduaciones aprobadas, evaluaciones sin parte privada y objetivos, también de menores a cargo), `GET /v1/me/rubrics`, `POST /v1/me/self-assessments` (solo adultos, privada salvo que la comparta), `POST /v1/me/goals` y `/close`. Los creates del alumno usan un id generado por el cliente, así reintentar devuelve lo mismo.
- Seed: persona nueva `demo-master` (instructor y maestro emisor), una rúbrica sintética por academia, y en el tenant A una evaluación oficial del alumno demo, su graduación aprobada a blanco con 2 franjas y un objetivo del maestro.

Evidencia:
- `progress.int-spec.ts` (7 pruebas): rúbricas (idempotencia, versión, archivo, aislamiento, criterios congelados por SQL); evaluaciones (puntajes incompletos o fuera de escala, parte privada visible al maestro y ausente para el alumno y la auditoría); RLS directa (parte privada invisible para el alumno incluso dentro del tenant, append-only, evaluación incompleta falla al confirmar, nadie evalúa en nombre de otro); autoevaluaciones (privada o compartida, acudiente 403, nunca respalda una graduación); graduaciones (mismo grado 409, franjas o esquema inválidos 422, una pendiente, el alumno no ve la propuesta, instructor y owner 403 al decidir, maestro aprueba y rechaza, evento outbox, nadie se gradúa a sí mismo, el trigger impide bajar, no se borra); objetivos; progreso con indicadores y menor sin consentimiento → 404, con consentimiento grado juvenil aprobado.
- `pnpm test:integration` → 108/108 dos veces, en la base actualizada desde 0009 sembrada y en una base nueva. `format:check`, `lint`, `typecheck`, `build`, `test` y simulador Python → OK.

Deuda:
- Interfaz web (siguiente PR) y móvil.
- Evidencia multimedia en evaluaciones; corregir o anular una evaluación (hoy es append-only sin anulación).
- Objetivos sugeridos por IA (E03, Sensei); compartir objetivos personales con el maestro.
- Esquemas de grado propios de cada academia o federación; el grado de otras academias no se ve desde el tenant (portabilidad verificada en E01-02).
- Firma de la graduación como credencial (E01-03) y revocación doble (E01-05).
