# @mas/knowledge-content

Contenido de MAS Knowledge y MAS Techniques para el V1 Showcase: técnicas de BJJ con variantes y grafo tipado, artículos y registro de fuentes reales, en ES/EN/PT. Implementa el modelo de `09_KNOWLEDGE_ENGINE/ontology.md` y la meta de D08-15 (50–100 técnicas y 20–40 artículos con revisión pendiente explícita). El catálogo amplio prepara D04-02 (más de 1000 técnicas por fases).

**Estado: borrador.** Nada está revisado por un instructor. Ver `docs/REVIEW_GUIDE.md`.

| Ruta | Contenido |
|---|---|
| `data/techniques/*.json` | 87 fichas completas (Technique + TechniqueVersion por idioma), por familia |
| `data/positions.json` | Posiciones del grafo |
| `data/edges.json` | Aristas tipadas: `variant_of`, `prerequisite`, `transitions_to`, `counters`, `related` |
| `data/articles/<ID>-<slug>/` | `meta.json` + `es.md`, `en.md`, `pt.md` con citas `[src-id]` |
| `data/sources.json` | Fuentes verificadas (reglamentos IBJJF, historia académica, ciencia del deporte) |
| `data/catalog/catalog.json` | Catálogo candidato amplio (solo nombres y estructura) |
| `schema/` | JSON Schemas de técnica, artículo, arista y fuente |
| `src/` | `loadContent()`, `validateContent()`, `ragEligible()` (sin dependencias) |

```bash
pnpm --filter @mas/knowledge-content test      # node:test
pnpm --filter @mas/knowledge-content validate  # resumen y errores
```

`ragEligible()` devuelve solo lo publicado con revisor humano y decisión aprobada; hoy devuelve 0 documentos, así que Sensei debe abstenerse o responder en modo simulado etiquetado (ai.md). No modifica `17_SYNTHETIC_DATA` del handoff: los ids T001–T060 y A001–A025 se conservan para trazabilidad.
