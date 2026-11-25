# Arquitectura C4 y contratos de despliegue
```mermaid
flowchart LR
 M[Expo móvil/tablet] --> API[NestJS API]
 W[Next.js web] --> API
 API --> DB[(PostgreSQL + pgvector + RLS)]
 API --> O[Transactional outbox]
 O --> Q[Redis BullMQ worker]
 Q --> S[S3 compatible / media]
 Q --> B[VC signer + blockchain adapter]
 Q --> P[Payment adapter]
 API --> AI[AI gateway + retrieval]
 AI --> DB
 AI --> L[Ollama / cloud models]
 M -. spike .-> X[Matrix E2EE]
 API --> N[Push/email adapter]
```
Nest módulos: auth, organizations, identity, credentials, sports, knowledge, ai, community, messaging, events, gamification, academy, erp, media, notifications, audit. Dependencias: core/auth → organizations → domain services; cruzar dominios por interfaces y eventos, no acceder repositorios ajenos. HTTP REST /v1, OpenAPI versionada, cursor pagination, problem+json, correlation id. WebSocket topic por recurso autorizado; revalidar membresía/rol al suscribirse y tras revocación. Idempotency-Key para mutaciones críticas, unique (actor,scope,key), fingerprint request; respuesta guardada en transacción.
Outbox en misma transacción que agregado, worker at-least-once, consumer inbox único por event_id, exponential backoff, DLQ y replay auditado. Redis no es source of truth. En local simular proveedores; DB real para RLS. Prisma candidato: usar transacción interactiva y `set_config` local parametrizado; nunca contexto de conexión global con pooling; migración SQL RLS. Mantener rol no-owner sin BYPASSRLS. Autorización global y por recurso antes de la consulta y segunda defensa RLS. API y web no exponen service keys.
Offline: SQLite por cuenta/tenant, caché de contenido autorizado, borrar al salir/revocar; TTL para datos sensibles, no persistir datos financieros/menores en caché no cifrada. Outbox local con clientMutationId + expectedVersion; conflictos 409, merge solo campos seguros; servidor autoridad de pagos, graduaciones, reservas y asistencia. Check-in offline provisional sujeto a validación.
Observabilidad: request_id, tenant pseudónimo, métricas latencia, errores, jobs, costo IA, ledger invariant, anchor finality; no log de PII, tokens, prompts privados. SLO piloto por medir; backups y restore antes de real.
