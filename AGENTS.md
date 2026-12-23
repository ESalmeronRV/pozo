# El Pozo

Incremental de navegador: un minero cae por un pozo, una vez al día. Textos del juego en español.

## Técnica
- JavaScript (módulos ES) + Canvas 2D. Sin dependencias ni build. Todo debe ser open source y gratuito.
- `src/game.js`: simulación pura y determinista (sin DOM, reloj ni `Math.random`).
- `src/save.js`: partida guardada, límite diario y compras.
- `src/main.js`: bucle de juego, entrada y menú.
- `src/art.js`: paleta y sprites. `src/scene.js`: dibujo de la partida y HUD.
- `src/audio.js`: música, ambiente y efectos, sintetizados con Web Audio.
- `src/font/`: fuente Tiny5 modificada, con licencia OFL.
- Estética: pixel art en todo el juego. Los criterios están en `.github/agents/designer.agent.md`.
- Sonido: los criterios están en `.github/agents/sound.agent.md`.
- `npm test` ejecuta los tests; `npm start` sirve el juego en http://localhost:8000.

## Reglas del juego que no se pueden romper
- Un solo descenso por día local. Se consume al empezar, y lo recogido se guarda al momento. Desactivado temporalmente para pruebas con `DAILY_LIMIT` en `src/main.js`.
- Reto diario (`createDaily` en `src/game.js`): aparte del descenso normal, con la misma semilla para todos cada día local (`dailySeed`), todo el equipo a `DAILY_LEVEL`, sin reliquias, ventajas, sello ni vuelta y sin jefe. Un intento al día, consumido al empezar (`DAILY_LIMIT` también lo desactiva). Solo guarda la mejor profundidad de hoy y la de siempre: ni minerales, récord, reliquias, victorias ni rayas. El pozo debe ser idéntico en cualquier pantalla. Todavía sin red.
- A los enemigos solo se les vence cayendo encima. No hay ataques.
- A más profundidad, más dificultad y más recompensa.
- No hay moneda: cada mineral (`MINERALS` en `src/game.js`) cuenta por separado y las mejoras piden minerales concretos por tiers.
- Equipo: pico, jetpack, linterna, traje (presión), oxígeno, botas (andar), casco (golpes) y cesta (veta doble).
- No hay combustible: el jetpack gasta aire del depósito, además del consumo normal.
- Ninguna mejora anula su coste: el jetpack siempre gasta, el casco no evita todo el daño y la cesta no llega al 100 %.
- Reliquias (`src/lore.js`, tres por zona y en orden): cada descenso esconde como mucho una por zona, la siguiente sin encontrar. No dan mineral y se guardan al momento. No se cambian sus textos ni su orden, porque la partida guarda sus índices.
- Ventajas (`PERKS` en `src/game.js`): las tres reliquias de una zona dan una permanente, desde el siguiente descenso. `glint` (Abismo) solo lo usa el dibujo.
- Sello: con las 15 reliquias se forja pagando los siete minerales (`SEAL_PRICE` en `src/save.js`), una vez por vuelta, y no se pierde al morir. Antes de las 15 no se revela nada.
- Puerta: solo con el sello, en la sala del Devorador (`DOOR` = `HORIZON`), sin cortar el pozo. Aparece al vencerlo (o ya está, si cayó antes en la vuelta) en medio piso; el otro medio queda abierto para seguir al Horizonte. Al vencerlo se abre el lado del minero; si ya estaba vencido, el del hueco del último piso. Se cruza quedándose quieto encima `DOOR_HOLD` s; sin aire estando encima también es victoria, no muerte. Se guarda en ese instante y una sola vez. Sin sello, el pozo sigue.
- Tope de mejora (`startLevel` y `levelCap` en `src/save.js`): la vuelta `n` (0 la primera) empieza a nivel `5n` con tope `15 + 5n`; la tienda numera desde 1. Lo que ya pasaba del tope se conserva hasta reiniciar, salvo la pieza de Herencia, que lo mantiene también después. El texto del tope no menciona el sello ni la puerta.
- Vuelta nueva: opcional y con confirmación. Deja los niveles en el inicial de la vuelta (salvo la pieza de Herencia) y borra los minerales; conserva dones, récord, reliquias, ventajas y límite diario. Cada vuelta da más mineral y es más dura (sin llegar al doble). El menú dice el tope, el nivel inicial y el mineral extra, y lo que se pierde. Un descenso de una vuelta anterior no guarda minerales ni victoria.
- Dones (`GIFTS` en `src/game.js`): al confirmar una vuelta nueva se elige uno permanente entre los que faltan (hasta tres, `giftOffer` en `src/save.js`, que solo depende de la vuelta y de los que se tienen: cancelar o recargar no los cambia). Sin elegir no se reinicia; con los cinco, se reinicia sin elegir. Don y reinicio se guardan juntos. La partida guarda sus claves. Antes de las 15 reliquias no se mencionan; no valen en el reto diario; las partidas antiguas empiezan sin ninguno.
  - Segundo aliento (`breath`): una vez por descenso, sin aire recupera un 20 % del depósito; sobre la puerta es victoria y no se gasta.
  - Rompecorazas (`breaker`): la coraza cae a la primera; el Devorador no cambia.
  - Ancla (`anchor`): los agujeros negros no arrastran, pero se entra en ellos y bajan 60 m en vez de 30; el Devorador sí atrae.
  - Montacargas (`lift`): opcional en cada descenso (se recuerda), empieza a `LIFT_DEPTH` (200 m) con el aire lleno.
  - Herencia (`heir`): en cada reinicio, también en el que se elige, una pieza a elegir conserva su nivel.
- The Void (`VOID` en `src/game.js`, 700 m; el nombre no se traduce): sin reliquias ni ventaja. Más vetas y dobles; enemigos más rápidos, que pegan el doble y llevan coraza (dos caídas: la primera los aturde). Sin paredes: se sale por el otro lado.
- El Devorador: jefe en su sala, encima de un piso entero a `HORIZON` m (1000). Solo le daña caerle encima, `BOSS_HITS` veces. Hay que vencerlo una vez por vuelta (`open` en la partida) para pasar; se guarda al momento. `slain` cuenta las victorias de siempre y pone su ojo en el casco. Antes de The Void no se menciona.
- El Horizonte (desde `HORIZON`): sin fondo. Vetas x3 y una más cada 250 m; agujeros negros que atraen y, si caes dentro, te sueltan 30 m más abajo (60 con Ancla). Conserva las reglas de The Void.
- Materia oscura (`WILD`, la última de `STOCK`): solo sale en el Horizonte y al vencer al jefe. Suple cualquier mineral que falte, también en el sello; se gasta primero el mineral propio. No está en `MINERALS`, que siguen siendo siete.
- Rayas del casco (`helmetMarks` en `src/save.js`): una por descenso, grabada antes de caer, y otra al sellar la puerta. La animación se puede saltar.
- Las zonas empiezan donde dice `ZONES` en `src/game.js`; el dibujo usa esa misma lista.
- Se juega entero con táctil y con teclado, en vertical desde 320 px de ancho.

## Flujo multiagente
1. `developer` implementa la lógica, `designer` la parte visual y `sound` el audio. Si coinciden en una tarea, van por turnos, porque todos tocan `src/main.js`. Todos dejan `npm test` en verde.
2. `reviewer` (solo lectura) y `tester` trabajan en paralelo sobre el resultado.
3. Los fallos vuelven a `developer`, a `designer` si son visuales o a `sound` si son de audio. Se repite hasta que ambos respondan `APROBADO`.

El agente principal coordina: pasa a cada uno el objetivo y los hallazgos pendientes.
