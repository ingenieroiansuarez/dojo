# Modelo de dominio y propiedad
Global: Account, MartialIdentity (1:1 opcional), GuardianRelationship (N:M), Discipline, RankScheme, Credential, IssuerAuthority, LineageEdge, Technique, TechniqueVersion, Article, Source, PublicPassport. Tenant: Organization 1:N Academy 1:N Branch 1:N Room; AcademyAffiliation vincula identidad y academia N:M, una principal por identidad; RoleAssignment sujeto/tenant/sede; Membership distinta de afiliación. Tenant también posee Curriculum, Session, Attendance, Evaluation, Lead, Contract, Payment, LedgerEntry, InventoryMovement, Staff, Event, PrivateGroup. Journey privado pertenece al sujeto, compartición granular a instructores por consentimiento; no usar tenant como único criterio de acceso.

```mermaid
erDiagram
 ORGANIZATION ||--o{ ACADEMY : owns
 ACADEMY ||--o{ BRANCH : contains
 MARTIAL_IDENTITY ||--o{ AFFILIATION : joins
 ACADEMY ||--o{ AFFILIATION : enrolls
 AFFILIATION ||--o{ MEMBERSHIP : purchases
 MARTIAL_IDENTITY ||--o{ CREDENTIAL : holds
 ISSUER_AUTHORITY ||--o{ CREDENTIAL : issues
 BRANCH ||--o{ SESSION : hosts
 SESSION ||--o{ ATTENDANCE : records
 MARTIAL_IDENTITY ||--o{ ATTENDANCE : attends
 TECHNIQUE ||--o{ TECHNIQUE_VERSION : revises
 TECHNIQUE ||--o{ TECHNIQUE_EDGE : connects
 PAYMENT ||--o{ LEDGER_ENTRY : posts
 PRODUCT ||--o{ INVENTORY_MOVEMENT : moves
```
## Invariantes
UUID opacos; timestamps UTC ISO8601 y zona IANA para horario local; dinero integer minor units con moneda ISO; sin floats monetarios. Restricción única asistencia sesión/persona; principal una afiliación activa; integridad cruzada tenant mediante FK compuesta; estado de verificación independiente de origen. Linaje no asume relaciones no confirmadas, evita ciclos en relaciones de maestro emisor; testimonios no equivalen a ascensos oficiales. RankScheme versionado por disciplina, edad, federación, academia. No borrar historia de credencial al terminar plan.
## Catálogo de agregados
Identity: credencial, anclaje, aprobación, evidencia, permiso público. Journey: sesión, asistencia, sparring, diario, evaluación, objetivo, competencia. Knowledge: técnica, variante, posición, arista tipada, currículo, rúbrica, versión, fuente, licencia, revisión, asset. Community: post, comentario, relación, grupo, mensaje, reporte, apelación, historia, evento, inscripción, logro. ERP: lead, plan, suscripción, obligación, pago, aplicación de pago, asiento, caja, presupuesto, SKU, compra, movimiento, venta, contrato, trabajador, campaña. Todos con owner, estado, versión y auditoría según necesidad.
