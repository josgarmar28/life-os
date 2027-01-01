# Puente con Apple Health: Atajo del iPhone

Estado: **escrito y probado en local (base de datos y normalización); sin desplegar y sin probar con tu iPhone.** Todo lo marcado [?] hay que comprobarlo en el móvil: no está verificado.

## Cómo funciona
Zepp escribe en Apple Health (ya lo tienes activado). Un Atajo del iPhone lee de Salud y envía los datos por HTTPS a la función `ingest-health` de tu Supabase, con un token que solo permite **enviar**. Nada pasa por terceros. Si el puente falla, el dashboard sigue funcionando y se rellena a mano como antes.

## Puesta en marcha (después de desplegar)
1. Lanza el workflow `deploy` (es tu aprobación). Despliega la migración y la función.
2. En el dashboard: Ajustes › Puente con Salud › **Crear token**. Cópialo en ese momento: no se vuelve a mostrar. Para anularlo: Revocar.
3. Prueba con un Atajo mínimo. Acciones, en este orden:
   - **Obtener contenido de URL**: URL = la dirección que enseña esa tarjeta; Método = POST; Cabeceras: `Authorization` = `Bearer ` seguido del token, y `Content-Type` = `application/json`; Cuerpo de la solicitud = JSON con un campo `observations` (lista) que contenga un diccionario con `metric` = `resting_hr`, `value` = `52` (número) y `at` = una fecha ISO con zona **anterior al 1-ene-2027**, p. ej. `2026-12-08T06:00:00+01:00`. Es la prueba sin datos: la respuesta debe traer `rejected_before_db` con el motivo «anterior al 1-ene-2027» y no se guarda nada. Así se comprueba la dirección y el token sin ensuciar la base de datos.
   - **Mostrar resultado**.
   Respuesta correcta: `counts.new` = 0 y un elemento en `rejected_before_db`. 401 = token mal copiado o revocado. Desde el 1-ene, la misma acción con una fecha de ese día o posterior sí guarda (`counts.new` = 1; repetirla da `unchanged` = 1).

## Atajo diario (una petición por muestra: lo más sencillo y robusto)
Cada muestra se envía en su propia petición, así no hace falta construir listas en Atajos. Son ≈10 al día.
- **Pulso en reposo y HRV:** «Buscar muestras de Salud» (tipo «Frecuencia cardíaca en reposo» / «Variabilidad de la frecuencia cardíaca», fecha de inicio en los últimos 2 días). «Repetir con cada elemento»: **Obtener contenido de URL** con `observations` = [{`metric`: nombre del tipo (el servidor entiende los nombres de Salud en español e inglés), `value`: valor, `at`: fecha de inicio con «Formato de fecha» ISO 8601}]. [?] Que ISO 8601 incluya la zona horaria; si no la incluye, el servidor rechaza el dato (a propósito: sin zona se movería horas).
- **Pasos del día** (`metric` = `steps`; Atajo «Life OS - Pasos»): «Trouver des échantillons Santé» (tipo Pas, Date de début est aujourd'hui; si Salud suma dos orígenes, filtra Source = Zepp para no contar dos veces) → «Calculer des statistiques» (Somme) → «Formater la date» de la fecha actual en ISO 8601 → un «Obtenir le contenu de l'URL» con `observations` = [{`metric`: steps, `value`: la suma (número), `at`: la fecha formateada}]. El servidor guarda **una cifra por día** (en el inicio del día local): reenviarlo durante el día la corrige con una versión nueva y la última vale. `value` debe ser un número o un texto solo de dígitos: «7 432» o «7.432» se rechazan en vez de leerse mal. [?] Que la suma de Salud coincida con la cifra de la app Salud (iPhone y Zepp pueden duplicar).
- **Sueño (por fases; el servidor suma los minutos):** «Buscar muestras de Salud» (Sueño, últimas 36 h; en francés «Trouver des échantillons Santé»). Verificado en el iPhone de martagon (15-dic): cada tramo trae **Valeur** (la fase), **Date de début**, **Date de fin** y **Durée**. «Répéter avec chaque élément»: dentro, un diccionario `{ stage: Valeur, start: Date de début (ISO 8601), end: Date de fin (ISO 8601) }` que se añade a una variable (lista) con «Ajouter à la variable». Después de la repetición, **un solo** «Obtenir le contenu de l'URL» con `sleep_stages` = esa lista. La función agrupa los tramos en noches (hueco de 2 h o más = otra noche), suma el sueño (Lent/Core, Profond/Deep, Sommeil paradoxal/REM) y el despierto (Réveillé/Éveil/Awake; «Au lit» solo ensancha el inicio y el fin), y calcula «en cama» de la primera a la última muestra. Una fase que no reconoce se rechaza con su texto y esa noche no se guarda. [?] Que ISO 8601 incluya la zona; la zona horaria de «Date de début» (Salud la muestra como «3 déc. 2026 à 22:50»: hay que pasarla por «Formater la date» en ISO 8601). Valeur verificado: Paradoxal, Lent, Profond, Réveillé, Au lit.
- **Entrenos:** «Buscar muestras de Salud» (Entrenos, últimos 2 días). Por cada uno: `start`, `end`, `sport` (tipo), `distance_m`, `active_kcal` si existen, y `avg_hr`/`max_hr` con «Buscar muestras de Salud» (Frecuencia cardíaca entre el inicio y el fin) y «Calcular estadísticas» (media y máximo). [?] Que tus entrenos de Zepp traigan duración, pulso y distancia.
- La serie de pulso completa de un entreno puede enviarse como `hr_series` en una futura versión; hoy solo se guardan el resumen y el envío original.

## Pulso de las sesiones de cardio (Atajo «Pulso sesiones»)
Para unir el pulso de Salud con cada sesión de airbike o carrera. Salud da el pulso casi segundo a segundo durante el ejercicio (≈1 lectura/s; verificado por martagon: ≈18.900 lecturas en un día con entreno) y una por minuto el resto del día. **No se envía el día entero:** solo las franjas de las sesiones que LIFE OS anotó con el temporizador. Los entrenos de Zepp no se pueden leer desde Atajos (la categoría «Entraînements» no existe).
1. **Obtenir le contenu de l'URL** (POST, mismas cabeceras) con cuerpo JSON `want` = `pending_sessions`. Responde `{"sessions":[{"id","kind","protocol","start","end"}]}` con inicio y fin en ISO 8601 UTC («…Z»). Solo salen sesiones ya terminadas, de los últimos 14 días, desde el 1-ene-2027 y sin pulso aún. Si no hay ninguna, `sessions` está vacío.
2. **Obtenir la valeur du dictionnaire** `sessions` y **Répéter avec chaque élément**. Dentro:
   - **Obtenir la date à partir de l'entrée** con `start` y con `end` (dos fechas).
   - **Trouver des échantillons Santé**: Type = **Fréquence cardiaque**, Date de début **est entre** (start) y (end) (se eligen las variables, igual que con Date ajustée).
   - **Répéter avec chaque élément** de esas lecturas: **Formater la date** (Date de début, ISO 8601 con la hora) → **Dictionnaire** `at` = fecha formateada, `bpm` = Valeur → **Ajouter à la variable** `Lecturas`.
   - **Obtenir le contenu de l'URL** (POST): cuerpo JSON con un campo **Tableau** `session_hr` que contiene un **Dictionnaire** con `session_id` = id de la sesión y `samples` (Tableau) = `Lecturas`. Después, **Définir la variable** `Lecturas` a una liste vacía para la siguiente sesión.
3. La función reduce las lecturas a un punto cada 5 s y guarda media, máximo y mínimo (`health.session_hr`, calidad `measured`). Máximo 8.000 lecturas por envío (≈2 h 15 min de pulso por segundo): una sesión por envío.
[?] Cuánto tarda el Atajo con ≈1.700 lecturas (28 min) y si «Répéter» las aguanta sin pasarse de tiempo; si fuera lento, se reduce en el propio Atajo (p. ej. «Grouper par» segundos). [?] Que las fechas de inicio y fin que devuelve la función se conviertan bien a fecha en Atajos.

## Automatización
Atajos › Automatización › Hora del día › Cada día (p. ej. 06:30) › «Ejecutar inmediatamente». [?] **Salud suele estar protegida con el móvil bloqueado**: si a esa hora el iPhone está bloqueado, el Atajo puede no leer nada. Alternativa: lanzar el Atajo al abrir el dashboard, o a una hora en que lo uses. Si no es fiable tras dos semanas, se prueba Health Auto Export (de pago) con la misma función.

## Desde cuándo se guarda
Decisión de martagon (15-dic): el puente guardaría desde el 4-ene-2027; **el 1-ene-2027 pidió mandar ya los pasos y el sueño** y el corte pasó al **1-ene-2027** (el registro manual del dashboard sigue empezando el 4-ene). La función rechaza con el motivo «anterior al 1-ene-2027» cualquier medida, noche (cuenta el día en que termina) o entreno (cuenta el día en que empieza) previos; nada de eso llega a la base de datos. No hay importación de histórico. Cambiar el corte requiere un PR (`INGEST_FROM` en `supabase/functions/_shared/ingest-health.ts`).

## Qué se guarda y cómo se corrige
Calidad `measured`, fuente `apple_health_zepp`. Los datos originales quedan en `raw.event`. Si Salud cambia un valor, se añade una versión nueva que sustituye a la anterior; no se sobrescribe nada. Los elementos rechazados quedan en `ops.dead_letter` (sin tocar el resto del envío) y salen en la respuesta con el motivo.

## Seguridad
El token solo vale para esta función y solo para insertar: no lee nada. Se guarda únicamente su hash. Si lo pierdes o sospechas, «Crear otro token» (anula el anterior). No lo pegues en chats.
