# Máquinas de estados (canónicas para implementar)
| Agregado | Transiciones | Guardas / efectos |
|---|---|---|
| Afiliación | requested → approved/rejected; approved → inactive/alumni; alumni → requested | aprobador autorizado; exalumno conserva identidad |
| Credencial | draft → approved → signed → anchor_pending → anchored; anchor_pending → failed → anchor_pending; anchored → revocation_pending → revoked | emisor y rúbrica; retry idempotente; doble autorización de revocación; reemisión ID nuevo |
| Revisión histórica | self_declared → corroborated → verified → certified | evidencia; instructor; solo emisor competente certifica; sin promoción por votos |
| Revocación | requested → reviewed → approved_1 → approved_2 → applied; reviewed/approved_1 → rejected | dos personas distintas no solicitante, permiso actual, motivo y audit; verificar revocación on/offchain |
| Asistencia | pending → confirmed/rejected; confirmed → corrected | QR válido o manual con razón; corrección versionada |
| Contenido | draft → submitted → expert_review → editorial_review → published → archived; review → changes_requested → draft | licencia, fuentes, revisión idioma y versión; draft IA marcado |
| Membresía | pending → active → grace → expired; active ↔ frozen; active/grace → cancelled; expired → active | regla del plan; renovación autorizada; reloj y zona; no impacto en identidad |
| Reserva | requested → confirmed/waitlisted; confirmed → attended/no_show/cancelled; waitlisted → confirmed/cancelled | transacción cupos, orden espera, política cancelación |
| Pago | created → pending → succeeded/failed/expired; succeeded → partially_refunded/refunded/chargeback | webhook firmado, idempotencia; asiento compensatorio; no edición de pago final |
| Orden POS | draft → reserved → paid → fulfilled; reserved → cancelled; fulfilled → returned | stock atómico, reversos |
| Reporte | received → triaged → investigating → resolved → appealed → closed | moderador, evidencia mínima, conflicto de intereses y audit |
| Consentimiento | pending → granted → revoked/expired | versión, ámbito, guardian; purgar caches y bloquear nuevas lecturas |
| Sync | queued → sending → accepted/conflict/rejected; sending → queued | client mutation UUID, versión, autorización revalidada, backoff |
