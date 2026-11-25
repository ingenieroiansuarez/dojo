# Informe de investigación — contenido de conocimiento V1

Fecha: 2026-11-25. Alcance: lo que exige el handoff para MAS Knowledge y MAS Techniques en el V1 Showcase.

## 1. Qué pedía el handoff

| Requisito | Origen | Cómo se cubre |
|---|---|---|
| 50–100 técnicas y 20–40 artículos con revisión pendiente explícita | D08-15, ACCEPTANCE_CRITERIA (gate Showcase) | 87 fichas y 25 artículos, todo `draft` / `editorial_only` |
| Más de 1000 técnicas y variantes por fases | D04-02 | Catálogo candidato amplio en `data/catalog/` (decisión de ian del 2026-11-25) |
| ES, EN, PT extensibles | D04-03 | Las tres versiones en cada ficha y artículo; EN/PT marcadas como traducción de ES |
| Modelo Technique / TechniqueVersion / TechniqueEdge / Position | 09_KNOWLEDGE_ENGINE/ontology.md | `schema/` + `data/`; aristas con los 5 tipos de la ontología |
| Validación por expertos; la IA genera borradores y nunca marca reviewed | D04-05, D04-07, ontología | `validateContent()` rechaza publicar sin revisor humano, fecha y decisión, y rechaza una IA como revisor |
| Interpretaciones múltiples atribuidas y con fuentes | D04-11 | Historia con distinción `documented` / `oral_tradition`; versiones en conflicto atribuidas |
| Sensei: solo fuentes revisadas, citar o abstenerse, sin fuentes ficticias | 10_ARTIFICIAL_INTELLIGENCE/ai.md | `ragEligible()` hoy devuelve 0 documentos; citas `[src-id]` contra un registro verificado |
| Prototipo 3D de 1–3 clips | 14_3D_PIPELINE | `media.candidate_3d` en T003 (escape de cadera), T033 (raspado tijera), T045 (escape de montada) y T069 (armbar desde guardia) |
| Sin datos ni marca reales de MAS | CLAUDE.md, invariantes | Contenido genérico; A025 explica cómo documentar un legado con consentimiento, sin datos de ninguna academia |

## 2. Fuentes investigadas

El registro completo está en `data/sources.json` (38 fuentes), cada una con el método de verificación y lo que se leyó.

- **Reglas (primarias):** IBJJF Rules Book v6.2 (junio 2024), IBJJF Rule Changes 2027, IBJJF General System of Graduation (junio 2026), reglamentos ADCC y AJP.
- **Historia:** Cairus 2011 (Revista Tempo e Argumento) y su tesis doctoral de 2012 (York University); National Diet Library de Japón sobre Maeda; Universidad de Tsukuba e IJF sobre Kano y el judo; Japan Society sobre la era Meiji; ufc.com sobre UFC 1.
- **Ciencia del deporte (revisada por pares):** perfil fisiológico (Andreato 2017); lesiones (Scoggin 2014, McDonald 2017, Hinz 2021, Hunker 2023, Santos 2024, Spano 2019); estrangulaciones (Stellpflug 2020, 2022); piel e higiene (Zalewski 2022, Wilson 2013); aprendizaje motor (Guadagnoli y Lee 2004, Hodges y Lohse 2022); dinámica ecológica (Krabben 2019, Chow 2023); monitoreo (Halson 2014); menores (AAP, Demorest 2016); OMS 2020; deporte adaptado (Descamps 2024, Inoue 2025).
- **Libros de referencia:** Gracie et al. 2001; Ribeiro y Howell 2008. Solo se confirmó su existencia e ISBN, no páginas concretas.

## 3. Hallazgos que cambian contenido

1. **Desde el 2027-01-01 la IBJJF cambia reglas.** La llave recta de tobillo pasa a ser ilegal para cinturones blancos y juveniles de 16-17 años. Saltar a guardia cerrada pasa a falta grave con descalificación. El concepto de progresión de los raspados se aplica también a los pases. Las fichas T076, T009 y T083 y los artículos A013, A015 y A017 ya lo reflejan.
2. **La fundación de la IBJJF en 1994** solo aparece en fuentes secundarias, y varias atribuyen ese año a la CBJJ. Los artículos lo presentan como dato por confirmar.
3. **Maeda:** la NDL y Cairus coinciden en 1878, el Kodokan en 1897, la llegada a Brasil en 1914 y a Belém en 1915. Según Cairus, Carlos Gracie aprendió con Maeda y Jacyntho Ferro no más de tres años; esa conclusión se contrasta con la narrativa familiar.
4. **Ricardo De La Riva:** solo hay fuentes divulgativas. Como es una persona viva, se recomienda ofrecerle revisar su artículo.

## 4. Qué necesita revisión humana

- **Instructor:** las 87 fichas (técnica, seguridad, dificultad, posiciones, grafo) y los artículos de técnica y seguridad. Muestra mínima propuesta en `docs/REVIEW_GUIDE.md`.
- **Editor o historiador:** A002-A008 (historia), A016 (federaciones).
- **Profesional sanitario:** A011 (higiene y piel) y A023 (seguridad).
- **Asesoría legal:** A025 (legado, derechos de imagen, menores).
- **Revisión lingüística independiente:** todas las versiones EN y PT.
- **Contraste con los PDF originales de la IBJJF:** la tabla de técnicas ilegales por edad y cinturón y la edad mínima del cinturón negro (18 o 19) salieron de una extracción automática.

La lista completa de dudas, ficha por ficha, está en `docs/REVIEW_QUEUE.md`.

## 5. Límites conocidos

- La lista oficial del Kodokan no se pudo leer (error TLS o 404); los nombres japoneses usan Wikipedia como fuente secundaria.
- No se encontró una fuente académica fiable sobre las escuelas koryu de jujutsu (A002 va general y marcado).
- No se incluyen pesos exactos de las categorías porque no se leyeron del reglamento.
- El catálogo amplio es una taxonomía candidata: nombres y relaciones sin texto ni fuentes por entrada.
