# ADR-0005 · Puente con Apple Health (pulsera Helio Strap)

Estado: **propuesto y escrito; a la espera de su revisión del PR.** Fecha: 2026-12-15. Plan: `life-os/dashboard/cardio/00-propuesta-modo-cardio-y-puente-salud-v0.1.md` (aprobado por él el 15-dic: Atajo gratis primero).

## Contexto
La API oficial de Zepp es solo para empresas y los intermediarios (Terra y similares) son de pago y ven los datos de salud. Una PWA no puede leer Apple Health ni usar Bluetooth en Safari. Zepp ya escribe en Salud (sueño, pulso, HRV de la Helio Strap, entrenos). El esquema base ya tiene `raw.event`, `health.observation` y el rol de ingesta.

## Decisiones
- **D-46** Un Atajo de iOS (gratis) lee Salud y hace POST a una Edge Function propia; Health Auto Export (6,99 $/año) queda como alternativa con la misma función si el Atajo no es fiable.
- **D-47** Autenticación por token de solo inserción, de un solo uso en pantalla, guardado como hash (`core.ingest_config`). Lo crea y revoca solo el dueño; Claude no.
- **D-48** Capas: dato original en `raw.event` (con la serie de pulso), datos normalizados en `health.observation` (pulso en reposo, HRV), `health.sleep_session` y `health.workout`; calidad `measured`; versiones en vez de sobrescribir; lo calculado no se guarda.
- **D-49** Cada elemento se valida por separado (rangos, zona horaria obligatoria, futuro): uno inválido va a `ops.dead_letter` y no tumba el lote.
- **D-50** Estrés, readiness y PAI de Zepp no llegan a Salud: no se prometen.

## Consecuencias y riesgos
Sin verificar con el iPhone real: formato ISO con zona del Atajo, sueño por fases, entrenos con pulso y distancia, y Salud protegida con el móvil bloqueado. El pulso cada 2 min no sirve para analizar intervalos de 1 minuto. Reenviar un lote antiguo tras una corrección puede volver a una versión previa (queda en el historial).

## Fase 2 (15-dic): modo cardio y carrera
- **D-51** Temporizador guiado (`/cardio/:fecha/airbike` y `/cardio/:fecha/carrera`) con los protocolos aprobados en `entrenamiento/10` §18: airbike A (miércoles, 28 min) y B (sábado, 30 min) y carrera niveles 1-9 más alternativas A y B (5 min andar, bloque, 5 min andar). Datos en `_shared/cardio.ts`, no en el plan de la base de datos: cambiarlos exige un PR, como el resto de reglas.
- **D-52** El reloj cuenta contra la hora de inicio (sobrevive a bloquear el móvil); pantalla encendida y aviso sonoro en cada fase. En iOS no hay vibración desde una PWA.
- **D-53** El registro va a los formularios que ya existen (`cardio` y `carrera`), calidad `manual`, con cola sin conexión. Sin zonas de pulso por fórmula: criterio RPE y conversación.
- **D-54** La sugerencia de nivel (`suggestLevel`) aplica las reglas de `10` §5 y §6, pero **no puede comprobar** dos días sin molestia nueva ni pierna A igual o mejor: lo dice en pantalla y el nivel lo elige él.
- **D-55** El modo entreno no repite los minutos del airbike si ya se registró con el temporizador (marca en el teléfono).
- **D-56** (15-dic, decisión de martagon) El puente solo guarda desde el **4-ene-2027**, como el resto de LIFE OS: la función normaliza y rechaza con motivo todo lo anterior (medida por su instante, noche por el día en que termina, entreno por el día en que empieza). No hay importación de histórico ni datos de prueba guardados: la prueba del Atajo usa una fecha anterior y comprueba dirección y token con la respuesta `rejected_before_db`. Corte en `INGEST_FROM`; la base de datos no lo aplica por sí misma (solo la función la llama).
- **D-57** (15-dic) El sueño llega como tramos por fase (`sleep_stages`: fase, inicio, fin) y la función `ingest-health` los agrupa en noches y suma los minutos (lógica pura y probada en `_shared/ingest-health.ts`), en vez de calcularlo dentro del Atajo. Un tramo ilegible impide guardar la noche entera (evita minutos falsos). Con solo una fuente (Zepp) no se resuelven solapes entre fuentes. Sin migración: `sleep` y `sleep_session` no cambian.
- **D-58** (15-dic, aprobado por martagon: «pulso solo de las sesiones») El temporizador anota la hora real de cada sesión (`health.training_session`, calidad `manual`, fases planificadas y segundos en pausa) con `api.session_window_save` (solo dueño, cola sin conexión, idempotente). El puente pregunta qué sesiones esperan pulso (`want: pending_sessions`) y entrega el de cada franja (`session_hr`) en `health.session_hr` (calidad `measured`, un punto cada 5 s + media, máximo y mínimo, versionado). Los entrenos de Zepp no se leen: la categoría no existe en Atajos y el pulso por segundo sí está en Salud.
- **D-59** El token del puente ahora también **lee** una cosa: las horas de las sesiones pendientes (id, tipo, protocolo, inicio, fin; nada de salud). Sigue sin poder leer nada más. El corte del 4-ene se aplica también aquí (no se piden ni aceptan sesiones anteriores).
