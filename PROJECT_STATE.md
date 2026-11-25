# Estado inicial
- Entrevistas 8/8, 154 decisiones aprobadas. V0 Foundation pendiente.
- Handoff generado; prototipo y simulador local de alcance limitado. No hay APK, backend Nest completo, testnet real, RLS probado contra PostgreSQL ni deployment.
- Estado de tareas: ver backlog.csv. Primera tarea E00-01. Los tests Python son del simulador, no garantizan producción.
- Bloqueos: permiso MAS y activos oficiales; hardware objetivo Android; proveedor auth y passkeys; spikes Matrix E2EE y GLB; benchmark modelos y redes; sandbox y claves; disponibilidad/costos cloud dentro de USD 30. No bloquean foundation local.
- Actualizar por sesión: commit, tareas, comandos ejecutados y resultados, fallos, decisiones, costos, siguientes tareas.

## Sesión 2026-11-25 — contenido de conocimiento V1 (E03-01, parcial)
- Paquete `packages/knowledge-content` (@mas/knowledge-content): 87 técnicas con variantes y grafo (137 aristas), 25 artículos ES/EN/PT, 37 fuentes verificadas, catálogo candidato de 390 técnicas.
- Comandos: `node --test "test/**/*.test.mjs"` → 14/14; `node scripts/validate.mjs` → válido; 0 documentos elegibles para RAG (nada revisado).
- Bloqueo: revisión de instructor autorizado (muestra mínima en `packages/knowledge-content/docs/REVIEW_GUIDE.md`).
- Riesgo: reglas IBJJF cambian el 2027-01-01; tabla de técnicas ilegales extraída automáticamente, pendiente de cotejo.
