# PRD / historias de usuario
## Resultados medibles de Showcase (targets, no resultados)
Instalación APK sin Metro, 6 personas demo, 2 tenants aislados, 10 módulos visibles, 1 flujo persistente de éxito y error por módulo, verificación pública de VC de prueba, reinicio reproducible, 0 PII real. En móvil de referencia: navegación básica p95 <1 s con caché, API no IA p95 <500 ms en carga piloto de 20 usuarios concurrentes; medir, no prometer. IA respuesta con fuentes y abstención; meta 90% respuestas fundamentadas en conjunto revisado, cero accesos no autorizados.

| ID | Actor / necesidad | Aceptación |
|---|---|---|
| US01 | Adulto solicita pertenencia | Pendiente hasta aprobación; rechazo no crea permiso; invitación expira |
| US02 | Instructor emite ascenso | Autoridad verificada, evaluación y firma; prueba pendiente hasta confirmación; QR valida estado |
| US03 | Alumno deja academia | Acceso histórico y básico conservado; sin acceso a grupos activos privados |
| US04 | Recepción registra clase | QR rotatorio, cupo y ventana; no duplica asistencia; manual justificado |
| US05 | Alumno registra sparring | Privado; compartir granular y revocable; distingue auto/validado |
| US06 | Maestro evalúa | Rúbrica versionada, evidencia y comentario; recomendación solo visible al maestro |
| US07 | Editor publica técnica | Licencia, fuente, revisión y versión; borrador no accesible como material validado |
| US08 | Alumno construye juego | Nodos relacionados, notas privadas, edición y exportación; sin perder cambios offline |
| US09 | Sensei responde | Citas resolubles, datos permitidos, abstención; no herramientas de escritura |
| US10 | Adulto publica | Visibilidad explícita, bloqueo/reportes; eliminación y moderación auditadas |
| US11 | Adulto conversa | E2EE solo si spike cumple; reportes explícitos, sin lectura del servidor |
| US12 | Acudiente supervisa | Vínculo confirmado, perfil menor no público, no DM adulto-menor |
| US13 | Recepción vende plan | Precio congelado, recibo y acceso actualizado tras pago confirmado |
| US14 | Finanzas concilia | Webhook duplicado sin duplicar asiento; reverso compensatorio |
| US15 | Encargado POS | Stock decrementa atómicamente; devolución auditada |
| US16 | Dueño revisa BI | KPIs derivados de ledger y asistencia; filtros sede/moneda |
| US17 | Administrador importa | Vista previa, deduplicación, errores por fila, rollback y consentimiento |
| US18 | Usuario reserva evento | Último cupo atómico, lista de espera, cancelación/promoción, sandbox |
| US19 | Moderador tramita reporte | Cola, evidencia mínima, resolución, apelación y registro |
| US20 | Instructor cambia contexto | Solo roles asignados; tokens y cache segregados; 403 ante contexto ajeno |
| US21 | Operador demo reinicia | Solo tenant demo autorizado; vuelve a seeds; no toca prod/testnet histórico |
| US22 | Alumno usa 3D | Gira, pausa, velocidad, fallback; asset marcado como revisado o ilustrativo |
| US23 | Propietario administra marca | Cambia tokens y módulos sin recompilar backend; contraste validado |
| US24 | Exalumno exporta VC | JSON firmado, prueba, QR y documentación de verificación independiente |

## Métricas negocio
Activación: perfiles aprobados con primera asistencia / aprobados. Retención: activos al final que estaban activos al inicio / activos al inicio. Ocupación: asistentes / capacidad ofrecida. Cartera: saldo de obligaciones menos pagos aplicados. MRR: valor normalizado mensual de planes recurrentes activos, no efectivo cobrado. Margen: (ingresos operativos - gastos operativos)/ingresos; separar moneda, período, reversos, caja/devengo. Cohortes por mes de alta. Definir denominadores cero como N/A.
