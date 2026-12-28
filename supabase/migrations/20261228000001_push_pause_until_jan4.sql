-- Él decide el 28-dic-2026 registrar y seguir todo desde el lunes 4-ene-2027: la pausa de los avisos
-- (que acababa el 1-ene) se alarga hasta el 4. Solo si sigue la de entonces: si él la cambió en
-- Ajustes › Avisos, se respeta lo suyo.
update core.push_config set paused_until = date '2027-01-04'
where singleton and paused_until = date '2027-01-01';
