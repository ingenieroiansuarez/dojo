# Threat model y controles mínimos
| Amenaza | Control | Prueba |
|---|---|---|
| IDOR / tenant escape | tenant desde sesión validada, ABAC y RLS; scopes en cache/socket/storage | A intenta leer/editar/exportar B; 403/404 |
| Escalada de rol | claims verificados, asignación servidor, MFA privilegiado | cambiar role en JSON no concede permiso |
| Exposición de menor | perfil privado, guardian, deny DM, búsqueda excluida | QR público y búsqueda no revelan menor |
| QR replay | nonce expiración, sesión, idempotencia, validación | replay no duplica asistencia |
| Robo clave emisor | KMS, rotación, doble aprobación, recovery | clave revocada no emite, audit |
| PII en cadena | raíz opaca, salt, batch, review schema | inspección calldata/eventos |
| Doble cobro / webhook | firma, dedup, ledger, conciliación | duplicado y desorden sin doble asiento |
| Prompt injection / exfil | ACL antes retrieval, output validate, read-only, abstención | fuentes maliciosas y cross-tenant |
| Adjuntos maliciosos | MIME real, tamaño, antivirus, URLs firmadas, EXIF | ejecutable y ruta ajena rechazados |
| Abuso social | bloqueo, reporte, apelación, moderación humana | reporte cifrado voluntario; no backdoor |
| Fuga local | secure storage, cache por identidad, wipe | logout/revocación sin cache ajena |
| Reset accidental | ambiente aislado + allowlist demo + audit | reset producción siempre rechazado |
Privacidad: inventario de datos y finalidad, consentimientos versionados, retención por tipo y jurisdicción, acceso/export/delete con revisión de obligaciones legales y backups. Menores requiere revisión legal colombiana y responsables antes piloto. No cargar información real, logos, fotos o voz de MAS sin autorización. ASVS/MASVS como referencias, no certificación. Incidente: contener, rotar, preservar audit mínimo, notificar según obligaciones, postmortem. Revisar dependencias, SBOM, secret scan y restauración backup.
