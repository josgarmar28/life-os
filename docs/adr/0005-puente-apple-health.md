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
