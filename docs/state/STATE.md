# LIFE OS — Estado del proyecto

Última actualización: 2026-12-15. Este archivo refleja el **estado real**; lo diseñado pero no construido consta como tal.

## Objetivos
Sistema personal integrado de salud (entrenamiento, nutrición, sueño), trabajo, calendario y finanzas; máxima automatización compatible con seguridad, bajo coste y control del usuario. Detalle en `docs/spec/`.

## Datos del usuario (declarados por él)
Reside en Pully (Suiza). Gimnasio: Elevate Gym. iPhone. Reloj Amazfit (Zepp). Báscula Xiaomi S200 (solo app Xiaomi Home). Plan de Claude: Pro. Google Calendar personal, lectura completa. Finanzas: datos entregados a mano, sin conexiones. Toda acción pasa por su aprobación. El resto (objetivos, medidas, lesiones, alergias, equipamiento) está **pendiente** en `docs/spec/plantilla-datos-de-partida.md`.

## Decisiones
- **Confirmadas:** Claude como plataforma de IA; automatización máxima con aprobación humana; servicios gestionados; coste mínimo; finanzas sin conexiones (D-09); creación del repositorio y del proyecto de Supabase autorizada.
- **Aprobadas por el usuario (2026-10-09):** D-01, D-02 (sustituida por D-15), D-03, D-05, D-06, D-07, D-08, D-10/D-11, D-12, D-13.
- **Pendientes por diseño:** D-04 (n8n, fase P3) y D-14 (avisos, se prueba en P2). Ver `docs/adr/0001-decisiones-iniciales.md`.
- **Aceptadas 18-oct (ADR-0002):** dashboard único con motor de áreas genérico, entrada de datos solo en el dashboard, conector MCP con OAuth de Supabase, plan gratuito con copia cifrada propia (sustituye D-02), arranque en enero sin histórico, "eliminar" = archivar.
- **19-oct (ADR-0002 D-18 revisada, D-23, D-24):** acceso con contraseña y enlace por correo la primera vez; claves nuevas de Supabase; propuestas de Claude por nombre corto y con campos dentro.
- **22-nov (ADR-0002 D-25 a D-28, fusionado y desplegado):** horario, rutina y menú como planes versionados; despensa estimada con el menú y lista de la compra; semana con teletrabajo y días fuera; modo entreno con sugerencia de progresión.
- **27-nov (ADR-0003 D-30 a D-36):** armario virtual con dos armarios, fotos privadas normalizadas, lavado y búsqueda (fase 1, a la espera de su aprobación del PR).
- **28-nov (ADR-0004 D-37 a D-42):** modo viaje a España (parte 1): un gesto prepara gimnasio de allí, días fuera, teletrabajo y noches; cancelar deshace solo lo añadido; conector `lifeos_trip`/`lifeos_set_trip`. A la espera de su aprobación del PR.
- **22-nov (ADR-0002 D-29, a la espera de su aprobación del PR):** rutina por gimnasio (La Zona en España, en mantenimiento) y periodos en otro gimnasio.

## Arquitectura vigente
Ver SPEC-002 §3. Resumen: app de Claude + conector MCP propio (interactivo) y routines/`pg_cron` (programado), ambos sobre el mismo backend en Supabase con permisos por rol.

## Estado de ejecución

| Elemento | Estado real |
|---|---|
| Repositorio `josgarmar28/life-os` | Creado por el usuario; PR #1 (P0), #2 y #3 (dashboard) fusionados en `main` con CI en verde |
| Esquema base (`raw`, `health`, `ops`) | **Escrito y probado en PostgreSQL 16 local** (3 archivos de prueba, con comprobación de mutaciones). **No aplicado a ningún Supabase** |
| CI (`.github/workflows/ci.yml`) | Ejecutada en GitHub en el PR #1: verde |
| Proyecto Supabase | Creado por el usuario (según su mensaje); **no verificado ni conectado**. Sin acceso desde esta sesión |
| Motor de áreas (`core`, migraciones 2026-10-18 y 2026-10-19) y áreas iniciales | **Escrito y probado en PostgreSQL 16 local** (pruebas 40, 50 y 60). **No aplicado** |
| Dashboard (`apps/dashboard`, PWA) | **Escrito y probado de principio a fin** en local con Supabase Auth real (Playwright, vista de iPhone: acceso, registros, gestión, sin cobertura, semana). **No desplegado** |
| Horario, modo entreno y compra (migración 2026-11-22) | **Escritos y probados** (prueba SQL 70, unitarias y de principio a fin). Sus planes reales están en su carpeta privada (`life-os/dashboard/planes/`), no en el repositorio. **No aplicado** |
| Armario virtual, fase 1 (migración 2026-11-27, `apps/dashboard/src/wardrobe`) | **Escrito y probado** (prueba SQL 95, unitarias y de principio a fin con un doble del Storage). **No aplicado**; el Storage real sin probar (ADR-0003) |
| Modo viaje, parte 1 (migración 2026-11-28, `apps/dashboard/src/pages/Trip.tsx`, `_shared/trip.ts`) | **Escrito y probado** (prueba SQL 96, unitarias, conector y de principio a fin). **No aplicado** (ADR-0004) |
| Modo viaje, parte 3: revisión semanal (`pages/Review.tsx`, `_shared/review.ts`, `lifeos_review`; sin migración) | **Escrito y probado** (unitarias, conector y de principio a fin). Se despliega con la web (ADR-0004 D-45) |
| Modo viaje, parte 2: maleta (migración 2026-11-29, `pages/TripPack.tsx`, `_shared/trip-pack.ts`) | **Escrito y probado** (prueba SQL 97, unitarias y de principio a fin). **No aplicado** (ADR-0004 D-43/D-44) |
| Conector MCP (`supabase/functions/mcp`) | **Escrito y probado de principio a fin**: registro dinámico, OAuth con consentimiento, `client_id` en el token, lectura, registro, revisión semanal y propuesta aprobada. **No desplegado** |
| Workflows `deploy`, `bootstrap`, `backup` | Escritos; manuales salvo la copia diaria. **Sin ejecutar** (faltan sus secretos) |
| Puente con Apple Health, fase 1 (migración 2026-12-15, `functions/ingest-health`, `_shared/ingest-health.ts`, tarjeta en Ajustes; ADR-0005) | **Escrito y probado** (prueba SQL 98, unitarias, `deno check`). **No desplegado y sin probar con su iPhone** (guía: `docs/runbooks/puente-salud-atajo.md`) |
| Modo cardio y carrera, fase 2 (`pages/Cardio.tsx`, `_shared/cardio.ts`; sin migración; ADR-0005 D-51 a D-55) | **Escrito y probado** (unitarias y e2e 09). **No desplegado y sin probar en la calle con el iPhone** (avisos sonoros) |
| Pulso por sesión, fase 3a (migración 2026-12-15 `training_session_hr`, `ingest-health` con `want: pending_sessions` y `session_hr`, `Cardio.tsx` anota la hora; ADR-0005 D-58 y D-59) | **Escrito y probado** (prueba SQL 99, unitarias, e2e 09). **No desplegado y sin probar con el iPhone**: falta el Atajo «Pulso sesiones» y medir cuánto tarda con ≈1.700 lecturas. El análisis en pantalla (media por fase, picos, recuperación) es la fase 3b, sin hacer |
| Avisos de cardio como pista de audio (`_shared/cues.ts`, `Cardio.tsx`; sin migración; ADR-0005 D-60) | **Escrito y probado** (unitarias y decodificación en Chromium). **No desplegado y sin probar con el iPhone bloqueado**: es justo lo que debe comprobar el usuario |
| Integraciones (Calendar) | **No existen** |
| Datos personales cargados | **Ninguno** |

## Tareas
- [x] Especificación v0.1 y adenda v0.2
- [x] Estructura del repositorio y reglas
- [x] Esquema base de seguridad, auditoría, propuestas/aprobaciones/ejecución, ingesta y observaciones
- [x] Revisión y fusión del PR de P0 por el usuario (PR #1)
- [x] Ejecución de CI en GitHub (verde)
- [ ] Verificación del esquema contra un Supabase real (ver runbook)
- [x] Dashboard, motor de áreas, conector y despliegue gratuito escritos (PR #3, fusionado 19-oct)
- [x] Acceso con contraseña, uso sin cobertura, vista Semana, revisión semanal de Claude y pruebas de principio a fin (PR del 19-oct)
- [x] Horario, modo entreno y compra (PR #5): fusionado y desplegado el 22-nov
- [ ] Segundo gimnasio y periodos (PR del 22-nov): revisión y aprobación del usuario
- [ ] Armario virtual fase 1 (PR del 27-nov): revisión y aprobación del usuario; fases 2 (conector) y 3 (conjuntos, maleta, huecos) pendientes
- [ ] Modo viaje parte 1 (PR del 28-nov): revisión y aprobación del usuario; partes 2 (maleta) y 3 (revisión semanal) fusionada la 2; la 3 en PR
- [ ] Puesta en marcha por el usuario: `docs/runbooks/dashboard-puesta-en-marcha.md`
- [ ] Arranque de uso en enero de 2027 (sistema vacío)
- [ ] Puente con Apple Health, fase 1 (PR del 15-dic): revisión y aprobación del usuario; después modo cardio y carrera (fase 2) y unión con sesiones (fase 3)
- [x] ~~Importación del CSV de Zepp a `health`~~: sustituida por el puente con Apple Health

## Riesgos y problemas conocidos
Ver SPEC-001 §11 y SPEC-002 §10.1. Específicos de P0: conexión de roles en Supabase sin verificar; `service_role` ignora RLS; la versión de PostgreSQL de Supabase puede diferir de la 16 probada.

## Próximos pasos
1. El usuario revisa y aprueba el PR del 19-oct.
2. Sigue el runbook `docs/runbooks/dashboard-puesta-en-marcha.md` (secretos, `deploy`, `bootstrap`, OAuth, iPhone, conector).
3. Se comprueba en su proyecto lo marcado "sin verificar" en ese runbook.
