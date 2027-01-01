# ADR-0006 — Planes puntuales y calendario mensual

- **Fecha:** 2027-01-01
- **Estado:** escrito y probado en local (pruebas unitarias, SQL y de navegador); pendiente de fusión y despliegue (migración `20270101000005_events.sql`, función `mcp`, dashboard).
- **Complementa:** ADR-0004 (viajes) y ADR-0002 (horario y semana).

## Contexto
Lo que el usuario cuenta en el chat (comida o cena con gente, citas, compromisos) no tenía dónde guardarse: el horario es rutina, la semana solo guarda teletrabajo y días fuera, y los viajes a España tienen su propio modelo. Pidió verlos en un calendario mensual sin la rutina diaria, y que además salieran en la agenda y en Hoy.

## Decisiones
| ID | Decisión | Alternativa descartada | Motivo |
|---|---|---|---|
| D-46 | **Un plan puntual = una fila** (`core.event`): título, tipo (quedada, comida o cena, cita, trabajo, otro), fechas de inicio y fin, hora opcional (solo un día), lugar y nota. Se crea y edita con `api.save_event` (idempotente por `request_id`) y se cancela con `api.cancel_event`; nada se borra | Reutilizar el formulario «Día de comida» del área de nutrición | Un plan social no es un registro de nutrición, y necesita fechas futuras |
| D-47 | **Claude puede crear, corregir y cancelar** (nivel 2: reversible, solo cuando él lo pide en el chat) con `lifeos_set_event`, y leer con `lifeos_events`. Rechaza duplicados (mismo título y día) y avisa si cae dentro de un viaje | Proponer cada plan en Propuestas | Es reversible y de bajo impacto; pedir aprobación de cada cena lo haría inútil |
| D-48 | **Calendario mensual** (`/calendario`, pestaña Plan): solo planes, viajes (ya existentes) y teletrabajo que él eligió para esa semana; la rutina del horario no sale. Cálculo determinista en `_shared/events.ts` | Un calendario con todo el horario | Petición expresa: solo lo que él cuenta |
| D-49 | **Agenda y Hoy**: un plan con hora entra como bloque de la agenda (`agendaFor`); uno de todo el día o de varios días va arriba como aviso; Hoy tiene una tarjeta «Planes» (hoy y próximos 7 días) | Solo el calendario | Petición expresa: que salgan también donde ve lo que toca hacer |

## Consecuencias
- Un plan puntual **no** cambia por sí solo el menú, la despensa ni el entreno: si una comida es libre, sigue registrándose en nutrición (campos `comidas_libres`). Queda como mejora opcional enlazarlos.
- La carga es tolerante: si la migración aún no está aplicada, la agenda y el conector siguen funcionando sin planes.
