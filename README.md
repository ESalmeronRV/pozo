# El Pozo

Incremental minimalista de navegador. Un minero cae por un pozo una vez al día: pica vetas, esquiva o aplasta enemigos, mejora su equipo para llegar más hondo y desentierra las reliquias de quienes excavaron antes.

No hay monedas: las mejoras piden minerales concretos. Cuanto más hondo, mejores son (cobre, hierro, plata, oro, amatista, obsidiana y rubí infernal).

A partir de 700 m empieza The Void: vetas dobles, enemigos con coraza y un pozo sin paredes. A 1000 m espera un jefe, el Devorador; quien lo vence entra en el Horizonte, que no tiene fondo y esconde materia oscura, un comodín que vale por cualquier mineral.

El jetpack gasta el mismo aire con el que se respira. Las mejoras son pico, jetpack, linterna, traje, oxígeno, botas, casco y cesta. En cada zona hay tres reliquias, una como mucho por descenso; las encontradas se leen en el Diario del menú. Completar las tres de una zona da una ventaja permanente.

Reunirlas todas abre un último objetivo, una puerta en la sala del Devorador, y después la opción de empezar otra vuelta en un pozo más duro y con más mineral. Las mejoras tienen tope en cada vuelta: la primera llega hasta el nivel 16 de la tienda y cada vuelta nueva empieza 5 niveles más arriba y sube el tope otros 5.

Hay cinco dones permanentes: Segundo aliento, Rompecorazas, Ancla, Montacargas y Herencia. Al empezar otra vuelta se elige además uno, entre tres de los que faltan (o los que queden). El menú dice qué hace cada uno de los que tienes.

## Reto diario
Un descenso aparte, para competir por profundidad: cada día, el mismo pozo y el mismo equipo (nivel 10) para todos, un solo intento y sin jefe. No da nada ni gasta el descenso normal; se guardan la mejor marca de hoy y la de siempre.

## Jugar en local
`npm start` y abre http://localhost:8000. Desde un móvil en la misma red, usa la IP del ordenador. Necesita Python 3; no hay nada que instalar.

- Teclado: flechas o A/D para moverse; arriba, W o espacio para el jetpack.
- Táctil: el tercio izquierdo mueve a la izquierda, el central a la derecha y el derecho activa el jetpack.

Para repetir el descenso mientras desarrollas, borra la partida en la consola: `localStorage.removeItem('pozo')` y recarga.

## Desarrollo
`npm test` ejecuta los tests (Node 22 o posterior). El flujo con los agentes `developer`, `designer`, `sound`, `reviewer` y `tester` está en [AGENTS.md](AGENTS.md).

## Publicar
Es una web estática: sirve la carpeta tal cual, por ejemplo con GitHub Pages.
