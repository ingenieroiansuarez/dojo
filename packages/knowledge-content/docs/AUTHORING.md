# Guía de autoría — contenido de conocimiento V1

Fuente canónica: `MAS_ENGINEERING_HANDOFF_V1` (09_KNOWLEDGE_ENGINE/ontology.md, 10_ARTIFICIAL_INTELLIGENCE/ai.md, 04_DOMAIN_MODELS/state_machines.md, decisiones D04-02, D04-03, D04-05, D04-07, D04-11, D08-15).

## Reglas no negociables

1. **Redacción original.** Nada se copia de libros, reglamentos, cursos, videos ni Wikipedia. Las fuentes se citan; el texto es propio.
2. **Solo fuentes del registro.** Toda cita usa un `id` de `data/sources.json`. Si una afirmación no está respaldada por una fuente registrada, se reformula como conocimiento técnico general (que revisará el instructor) o se elimina. Nunca inventar fuentes, páginas, fechas ni DOI.
3. **Borrador IA etiquetado.** Todo el contenido nace con `status: "draft"`, `ai_draft: true`, `review.reviewer: null`. Solo una persona autorizada (instructor/editor) puede pasar a `published`, y el validador lo exige con nombre, fecha y decisión registrados.
4. **Fuera del corpus RAG pedagógico hasta revisión.** `visibility: "editorial_only"` mientras no esté publicado. En el demo puede mostrarse con aviso de "pendiente de revisión"; Sensei debe abstenerse sobre borradores.
5. **Historia: evidencia vs. tradición oral.** Cada afirmación histórica se marca como `documented` (prensa de época, archivo, estudio académico) o `oral_tradition` (entrevistas, relatos familiares o de linaje). Si hay versiones distintas se presentan atribuidas (D04-11).
6. **Reglas fechadas.** Toda afirmación reglamentaria indica federación, documento y versión, y advierte que las reglas cambian (p. ej. cambios IBJJF vigentes desde 2027-01-01).
7. **Seguridad.** Sin instrucciones de riesgo para menores; estrangulaciones y llaves siempre con aviso de práctica supervisada y de soltar al primer golpe (tap). Nada de diagnóstico ni prescripción médica (ai.md).
8. **Sin datos ni marca reales de MAS Centro Deportivo.** El contenido es genérico de BJJ. El legado de una academia real requiere consentimiento (D04-17).
9. **Tres idiomas.** ES (origen), EN y PT. Las traducciones también son borrador y requieren revisión lingüística independiente.

## Formato

- Técnicas: `data/techniques/*.json` (arreglo por familia), esquema `schema/technique.schema.json`.
- Posiciones: `data/positions.json`. Aristas del grafo: `data/edges.json` (`variant_of`, `prerequisite`, `transitions_to`, `counters`, `related`; no todo es prerrequisito).
- Artículos: `data/articles/<ID>-<slug>/meta.json` + `es.md`, `en.md`, `pt.md`. Las citas en el cuerpo van como `[src-id]` al final de la frase que respaldan. Cada `.md` termina con una sección `## Fuentes` (`## Sources`, `## Fontes`) que lista los ids citados.
- Longitud de artículo: 250–450 palabras por idioma.

## Flujo editorial (state_machines.md)

draft → submitted → expert_review → editorial_review → published → archived; cualquier revisión puede devolver a changes_requested → draft. La checklist de revisión está en `docs/REVIEW_GUIDE.md`.
