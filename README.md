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

Es una web estática: sirve la carpeta tal cual, por ejemplo con GitHub Pages. Las funciones online están apagadas hasta desplegar y configurar su API.

### Cuenta, guardado en nube y leaderboard

La cuenta usa una llave privada aleatoria, no correo. La llave da acceso a la partida: guárdala en un lugar privado; si la pierdes, no se puede recuperar. El cliente guarda la llave separada del progreso local, pero el almacenamiento del navegador no es un almacén seguro contra extensiones o malware. El guardado sincronizado es una copia **no clasificada**; los leaderboards solo aceptan replays verificados por el Worker.

La API está en `worker/` y usa Cloudflare Workers + D1. Para configurarla:

1. Crea una base D1 con Wrangler y copia el ID devuelto en `worker/wrangler.toml`:
   `npx wrangler d1 create el-pozo`
2. Aplica las migraciones, primero en local y luego en remoto:
   `npx wrangler d1 migrations apply DB --local --config worker/wrangler.toml`
   `npx wrangler d1 migrations apply DB --remote --config worker/wrangler.toml`
3. Configura `ALLOWED_ORIGINS` con el origen exacto del sitio (sin ruta; por ejemplo `https://esalmeronrv.github.io`) en `worker/wrangler.toml`. Define además el secreto `IP_HASH_SECRET` con al menos 32 bytes mediante `npx wrangler secret put IP_HASH_SECRET --config worker/wrangler.toml`; créalo en un gestor de secretos o localmente y no lo subas al repositorio.
4. Despliega con `npx wrangler deploy --config worker/wrangler.toml`. Copia el origen `workers.dev` que indique Wrangler en `src/cloud-config.js` como `API_URL` y vuelve a publicar el sitio estático.
5. Mantén `RANKED_ENABLED = "false"` hasta medir el coste CPU de la verificación de replay en el plan de Cloudflare que vayas a usar. Al habilitarlo, cambia el valor a `"true"` y vuelve a desplegar.

El leaderboard está apagado por defecto: la simulación local de un replay de 18.000 pasos rondó 45 ms en el entorno de desarrollo, lo que no predice el CPU de Workers ni confirma que el plan gratuito sea suficiente. No actives la clasificación para premios sin verificarlo en un Worker desplegado. Consulta [worker/README.md](worker/README.md) para el contrato, las migraciones y límites.

La tabla diaria y la de campaña usan UTC y permiten un intento por cuenta y día. Las partidas que ya existían pueden conservarse/sincronizarse como legado, pero no se clasifican; la campaña online autoritativa empieza desde cero para cada cuenta y nunca importa mejoras del guardado del navegador. Si dos copias locales/nube difieren, el menú pide elegir y descarga una copia local antes de restaurar la remota.
