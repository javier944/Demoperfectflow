# Prueba del seguimiento bancario

Desde la raíz de la entrega ejecuta `node pruebas/run.js browser`, después de instalar dependencias y generar los builds. Consulta `pruebas/README.md`.

`manual-session.js` abre Chromium, el frontend compilado y Express real de Client Demo. Un servidor local controla la respuesta de Perfect Flow. Verifica cambio de comercio/jugador, recarga, expiración, rechazo 403, apertura/cierre del popup y cancelación del polling. No consulta bancos ni utiliza las bases de `.env`.

Las pruebas de los portales actuales están en `pruebas/portals-browser.js`; ya no se mantienen copias antiguas de sus fuentes como fixtures.
