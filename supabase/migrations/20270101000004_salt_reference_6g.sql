-- LIFE OS · Referencia de sal: 6 g/día (antes 5 g).
--
-- Nutrición (nutricion/17-agua-y-sal, 1-ene-2027) recomienda ≈ 6 g de sal total en días de pesas (rango
-- 5-7) y ≈ 5 g en cardio y domingo, media semanal ≈ 5,8 g; el aviso de «por encima» va en 7,5 g. El agua
-- se queda en 2,5 L (rango 2,0-2,8 según el día). Solo cambia el valor si sigue siendo el de partida (5):
-- si él lo ajustó en la tarjeta, se respeta. Es una referencia para la barra, no un límite médico.
update core.setting set value = '6'::jsonb, updated_at = now() where key = 'salt_ref_g' and value = '5'::jsonb;
