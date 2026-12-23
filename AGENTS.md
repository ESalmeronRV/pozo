# POZO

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
- A los enemigos solo se les vence cayendo encima. No hay ataques.
- A más profundidad, más dificultad y más recompensa.
- No hay moneda: cada mineral (`MINERALS` en `src/game.js`) cuenta por separado y las mejoras piden minerales concretos por tiers.
- Equipo: pico, jetpack, linterna, traje (presión), oxígeno, botas (andar), casco (golpes) y cesta (veta doble).
- No hay combustible: el jetpack gasta aire del depósito, además del consumo normal.
- Ninguna mejora anula su coste: el jetpack siempre gasta, el casco no evita todo el daño y la cesta no llega al 100 %.
- Reliquias (`src/lore.js`, tres por zona y en orden): cada descenso esconde como mucho una por zona, la siguiente sin encontrar. No dan mineral y se guardan al momento. No se cambian sus textos ni su orden, porque la partida guarda sus índices.
- Ventajas (`PERKS` en `src/game.js`): las tres reliquias de una zona dan una permanente, desde el siguiente descenso. `glint` (Abismo) solo lo usa el dibujo.
- Sello: con las 15 reliquias se forja pagando los siete minerales (`SEAL_PRICE` en `src/save.js`), una vez por vuelta, y no se pierde al morir. Antes de las 15 no se revela nada.
- Puerta: solo con el sello, piso entero a `DOOR` m. Tocarla es victoria, no muerte, y gana a quedarse sin aire. Se guarda en ese instante y una sola vez. Sin sello, el pozo no tiene fondo.
- Vuelta nueva: opcional y con confirmación. Reinicia niveles y minerales; conserva récord, reliquias, ventajas y límite diario. Cada vuelta da más mineral y es más dura (sin llegar al doble). Un descenso de una vuelta anterior no guarda minerales ni victoria.
- Las zonas empiezan donde dice `ZONES` en `src/game.js`; el dibujo usa esa misma lista.
- Se juega entero con táctil y con teclado, en vertical desde 320 px de ancho.

## Flujo multiagente
1. `developer` implementa la lógica, `designer` la parte visual y `sound` el audio. Si coinciden en una tarea, van por turnos, porque todos tocan `src/main.js`. Todos dejan `npm test` en verde.
2. `reviewer` (solo lectura) y `tester` trabajan en paralelo sobre el resultado.
3. Los fallos vuelven a `developer`, a `designer` si son visuales o a `sound` si son de audio. Se repite hasta que ambos respondan `APROBADO`.

El agente principal coordina: pasa a cada uno el objetivo y los hallazgos pendientes.
