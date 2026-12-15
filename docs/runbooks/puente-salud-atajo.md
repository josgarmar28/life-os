# Puente con Apple Health: Atajo del iPhone

Estado: **escrito y probado en local (base de datos y normalización); sin desplegar y sin probar con tu iPhone.** Todo lo marcado [?] hay que comprobarlo en el móvil: no está verificado.

## Cómo funciona
Zepp escribe en Apple Health (ya lo tienes activado). Un Atajo del iPhone lee de Salud y envía los datos por HTTPS a la función `ingest-health` de tu Supabase, con un token que solo permite **enviar**. Nada pasa por terceros. Si el puente falla, el dashboard sigue funcionando y se rellena a mano como antes.

## Puesta en marcha (después de desplegar)
1. Lanza el workflow `deploy` (es tu aprobación). Despliega la migración y la función.
2. En el dashboard: Ajustes › Puente con Salud › **Crear token**. Cópialo en ese momento: no se vuelve a mostrar. Para anularlo: Revocar.
3. Prueba con un Atajo mínimo. Acciones, en este orden:
   - **Obtener contenido de URL**: URL = la dirección que enseña esa tarjeta; Método = POST; Cabeceras: `Authorization` = `Bearer ` seguido del token, y `Content-Type` = `application/json`; Cuerpo de la solicitud = JSON con un campo `observations` (lista) que contenga un diccionario con `metric` = `resting_hr`, `value` = `52` (número) y `at` = una fecha ISO con zona **anterior al 4-ene-2027**, p. ej. `2026-12-08T06:00:00+01:00`. Es la prueba sin datos: la respuesta debe traer `rejected_before_db` con el motivo «anterior al 4-ene-2027» y no se guarda nada. Así se comprueba la dirección y el token sin ensuciar la base de datos.
   - **Mostrar resultado**.
   Respuesta correcta: `counts.new` = 0 y un elemento en `rejected_before_db`. 401 = token mal copiado o revocado. Desde el 4-ene, la misma acción con una fecha de ese día o posterior sí guarda (`counts.new` = 1; repetirla da `unchanged` = 1).

## Atajo diario (una petición por muestra: lo más sencillo y robusto)
Cada muestra se envía en su propia petición, así no hace falta construir listas en Atajos. Son ≈10 al día.
- **Pulso en reposo y HRV:** «Buscar muestras de Salud» (tipo «Frecuencia cardíaca en reposo» / «Variabilidad de la frecuencia cardíaca», fecha de inicio en los últimos 2 días). «Repetir con cada elemento»: **Obtener contenido de URL** con `observations` = [{`metric`: nombre del tipo (el servidor entiende los nombres de Salud en español e inglés), `value`: valor, `at`: fecha de inicio con «Formato de fecha» ISO 8601}]. [?] Que ISO 8601 incluya la zona horaria; si no la incluye, el servidor rechaza el dato (a propósito: sin zona se movería horas).
- **Sueño (por fases; el servidor suma los minutos):** «Buscar muestras de Salud» (Sueño, últimas 36 h; en francés «Trouver des échantillons Santé»). Verificado en el iPhone de martagon (15-dic): cada tramo trae **Valeur** (la fase), **Date de début**, **Date de fin** y **Durée**. «Répéter avec chaque élément»: dentro, un diccionario `{ stage: Valeur, start: Date de début (ISO 8601), end: Date de fin (ISO 8601) }` que se añade a una variable (lista) con «Ajouter à la variable». Después de la repetición, **un solo** «Obtenir le contenu de l'URL» con `sleep_stages` = esa lista. La función agrupa los tramos en noches (hueco de 2 h o más = otra noche), suma el sueño (Lent/Core, Profond/Deep, Sommeil paradoxal/REM) y el despierto (Réveillé/Éveil/Awake; «Au lit» solo ensancha el inicio y el fin), y calcula «en cama» de la primera a la última muestra. Una fase que no reconoce se rechaza con su texto y esa noche no se guarda. [?] Que ISO 8601 incluya la zona; la zona horaria de «Date de début» (Salud la muestra como «3 déc. 2026 à 22:50»: hay que pasarla por «Formater la date» en ISO 8601). Valeur verificado: Paradoxal, Lent, Profond, Réveillé, Au lit.
- **Entrenos:** «Buscar muestras de Salud» (Entrenos, últimos 2 días). Por cada uno: `start`, `end`, `sport` (tipo), `distance_m`, `active_kcal` si existen, y `avg_hr`/`max_hr` con «Buscar muestras de Salud» (Frecuencia cardíaca entre el inicio y el fin) y «Calcular estadísticas» (media y máximo). [?] Que tus entrenos de Zepp traigan duración, pulso y distancia.
- La serie de pulso completa de un entreno puede enviarse como `hr_series` en una futura versión; hoy solo se guardan el resumen y el envío original.

## Automatización
Atajos › Automatización › Hora del día › Cada día (p. ej. 06:30) › «Ejecutar inmediatamente». [?] **Salud suele estar protegida con el móvil bloqueado**: si a esa hora el iPhone está bloqueado, el Atajo puede no leer nada. Alternativa: lanzar el Atajo al abrir el dashboard, o a una hora en que lo uses. Si no es fiable tras dos semanas, se prueba Health Auto Export (de pago) con la misma función.

## Desde cuándo se guarda
Decisión de martagon (15-dic): todo LIFE OS empieza el **4-ene-2027** y el puente no guarda nada anterior. La función rechaza con el motivo «anterior al 4-ene-2027» cualquier medida, noche (cuenta el día en que termina) o entreno (cuenta el día en que empieza) previos; nada de eso llega a la base de datos. No hay importación de histórico. Cambiar el corte requiere un PR (`INGEST_FROM` en `supabase/functions/_shared/ingest-health.ts`).

## Qué se guarda y cómo se corrige
Calidad `measured`, fuente `apple_health_zepp`. Los datos originales quedan en `raw.event`. Si Salud cambia un valor, se añade una versión nueva que sustituye a la anterior; no se sobrescribe nada. Los elementos rechazados quedan en `ops.dead_letter` (sin tocar el resto del envío) y salen en la respuesta con el motivo.

## Seguridad
El token solo vale para esta función y solo para insertar: no lee nada. Se guarda únicamente su hash. Si lo pierdes o sospechas, «Crear otro token» (anula el anterior). No lo pegues en chats.
