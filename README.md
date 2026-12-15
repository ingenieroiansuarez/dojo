# MAS ENGINEERING HANDOFF V1.0 — 2026-11-24
Fuente de verdad para Claude Code. Producto provisional MAS, propietario del motor: creador del proyecto. Este ZIP NO es una APK ni una plataforma terminada.

## Inicio
1. Extraer todo en un directorio nuevo (o importar a un repositorio vacío). Leer CLAUDE.md, MASTER_SPECIFICATION.md, DECISION_LOG.md, PROJECT_STATE.md y FIRST_EXECUTION_PROMPT.md.
2. Ejecutar `python -m unittest discover -s 18_TESTING -v` desde la raíz (Python 3.10+). Ejecutar `python 16_SIMULATORS/demo_server.py` y abrir http://127.0.0.1:8765 para explorar el prototipo HTML local con roles y API de ejemplo. No usar datos reales.
3. Copiar o mover el contenido de `22_REPOSITORY_BOOTSTRAP/` a la raíz del futuro repo (incluidos archivos ocultos; conservar docs). No sobrescribir archivos sin revisar. Instalar Node LTS compatible, pnpm mediante Corepack, Docker Desktop/WSL2, Git y Android Studio. Ejecutar `pnpm install` y revisar el lockfile antes de arrancar; completar las dependencias faltantes de cada app según ADR. El bootstrap no ha sido compilado ni desplegado.
4. Dar a Claude FIRST_EXECUTION_PROMPT.md. Crear rama de foundation y completar E00 antes de pasar a dominios.

## Qué incluye
- 154 decisiones aprobadas, PRD, modelo de dominio, contratos y estados, ADRs, SQL inicial y backlog trazable.
- Inventario de 280 pantallas, prototipo web local (no APK), design tokens, plan 3D, semillas editoriales de 60 técnicas y 25 artículos (metadatos, no contenido publicado).
- Simulador Python y pruebas de contrato/reglas seleccionadas; scaffold TypeScript, Docker y CI inicial. Integraciones reales, auth, RLS desplegado y blockchain testnet siguen pendientes.

No se han obtenido permisos de MAS, marca oficial, datos ni claves de proveedores. Demo privada con datos ficticios exclusivamente. Presupuesto máximo USD 30/mes; sin compras ni despliegues automáticos sin aprobación.

## Licencia
Propietario, todos los derechos reservados. Ver [LICENSE](LICENSE). Que el repositorio sea público no concede ningún permiso de uso, copia ni redistribución.
