# Guía de revisión para instructores y editores

Todo el contenido de este paquete es **borrador asistido por IA** (`ai_draft: true`, `status: draft`). Sensei AI no lo usa como fuente pedagógica hasta que una persona autorizada lo revise (ai.md: solo fuentes revisadas, citar o abstenerse). El validador impide publicar sin revisor humano, fecha y decisión.

## Qué revisar en cada técnica
1. **Exactitud técnica**: descripción, puntos clave y errores comunes coinciden con cómo se enseña en la academia. Si hay varias escuelas, se pueden añadir interpretaciones atribuidas (D04-11).
2. **Seguridad**: avisos suficientes; restricciones por edad/cinturón coherentes con el reglamento vigente.
3. **Posiciones y grafo**: posición inicial/final y relaciones en `data/edges.json` (variante, prerrequisito, transición, contra, relacionada).
4. **Dificultad y cinturón sugerido**: son propuestas editoriales.
5. **Fuentes**: las referencias a libros no tienen página verificada; añadir capítulo o página (`locator`) o quitarlas.
6. **Traducciones**: EN y PT necesitan revisión lingüística independiente.

## Qué revisar en cada artículo
1. Hechos y fechas contra la fuente citada (`[src-id]`).
2. Historia: que lo documentado y la tradición oral estén distinguidos y atribuidos.
3. Reglas: versión del reglamento y fecha; cambios IBJJF vigentes desde 2027-01-01.
4. `review_flags` en `meta.json`: dudas concretas que dejó el redactor.

## Cómo registrar la aprobación
En el registro (técnica o `meta.json`):
```json
"status": "published",
"visibility": "demo_with_notice",
"review": {"reviewer": "Nombre del instructor", "reviewed_at": "2026-12-01", "decision": "approved", "required": []}
```
Para técnicas, además, en cada idioma aprobado: `"status": "published", "reviewer": "Nombre", "reviewed_at": "2026-12-01"`.
Para artículos, por idioma: `"review": {..., "languages": {"es": {"reviewer": "Nombre", "reviewed_at": "2026-12-01", "decision": "approved"}}}`. Sin `"decision": "approved"` ese idioma no entra al corpus de Sensei.
Si hay cambios: `"status": "changes_requested"`, `"decision": "changes_requested"` y una nota en `review_flags`.

Una IA nunca puede figurar como revisor, y el validador lo rechaza.

## Muestra mínima recomendada para el demo
El handoff pide al menos una muestra revisada si se consigue un experto. Propuesta: 10 técnicas (T003, T009, T033, T039, T040, T045, T046, T050, T053, T055) y 5 artículos (A001, A003, A014, A017, A023). Con eso Sensei puede responder con citas reales en el demo; para el resto debe abstenerse.
