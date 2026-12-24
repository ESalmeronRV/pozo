# El Pozo

Incremental minimalista de navegador. Un minero cae por un pozo hasta tres veces por día UTC: pica vetas, esquiva o aplasta enemigos, mejora su equipo para llegar más hondo y desentierra las reliquias de quienes excavaron antes.

No hay monedas: las mejoras piden minerales concretos. Cuanto más hondo, mejores son (cobre, hierro, plata, oro, amatista, obsidiana y rubí infernal).

A partir de 700 m empieza The Void: vetas dobles, enemigos con coraza y un pozo sin paredes. A 1000 m espera un jefe, el Devorador; quien lo vence entra en el Horizonte, que no tiene fondo y esconde materia oscura, un comodín que vale por cualquier mineral.

El jetpack gasta el mismo aire con el que se respira. Las mejoras son pico, jetpack, linterna, traje, oxígeno, botas, casco y cesta. En cada zona hay tres reliquias, una como mucho por descenso; las encontradas se leen en el Diario del menú. Completar las tres de una zona da una ventaja permanente.

Reunirlas todas abre un último objetivo, una puerta en la sala del Devorador, y después la opción de empezar otra vuelta en un pozo más duro y con más mineral. Las mejoras tienen tope en cada vuelta: la primera llega hasta el nivel 16 de la tienda y cada vuelta nueva empieza 5 niveles más arriba y sube el tope otros 5.

Hay cinco dones permanentes: Segundo aliento, Rompecorazas, Ancla, Montacargas y Herencia. Al empezar otra vuelta se elige además uno, entre tres de los que faltan (o los que queden). El menú dice qué hace cada uno de los que tienes.

## Reto diario
Se desbloquea al cruzar la puerta por primera vez. Es un descenso aparte para competir por profundidad: cada día UTC, el mismo pozo y el mismo equipo (nivel 10) para todos, un solo intento y sin jefe. No da nada ni gasta los intentos normales; se guardan la mejor marca de hoy y la de siempre.

## Jugar en local
`npm start` y abre http://localhost:8000. Desde un móvil en la misma red, usa la IP del ordenador. Necesita Python 3; no hay nada que instalar. En `localhost`, `127.0.0.1` y `[::1]` se usa el Worker local (`http://127.0.0.1:8787`); con otros nombres o IP se usa la API pública, sujeta a CORS.

- Teclado: flechas o A/D para moverse; arriba, W o espacio para el jetpack.
- Táctil: usa los botones inferiores para moverte y activar el jetpack.

El menú permite reiniciar la partida con confirmación. El reinicio borra el progreso y restablece los intentos de ambos modos; conserva la cuenta y las marcas ya publicadas, por lo que permite conseguir más intentos clasificados ese mismo día.

## Desarrollo
`npm test` ejecuta los tests (Node 22 o posterior). El flujo con los agentes `developer`, `designer`, `sound`, `reviewer` y `tester` está en [AGENTS.md](AGENTS.md).

## Publicar

Es una web estática: sirve la carpeta tal cual, por ejemplo con GitHub Pages. La web pública usa `https://el-pozo-api.el-pozo-api.workers.dev` y la clasificación está activada.

### Cuenta, guardado en nube y leaderboard

La cuenta usa una llave privada aleatoria, no correo. La llave da acceso a la partida: guárdala en un lugar privado; si la pierdes, no se puede recuperar. El cliente guarda la llave separada del progreso local, pero el almacenamiento del navegador no es un almacén seguro contra extensiones o malware. El guardado sincronizado es una copia **no clasificada**; los leaderboards solo aceptan replays verificados por el Worker.

La API está en `worker/` y usa Cloudflare Workers + D1. Para configurarla:

1. Crea una base D1 con Wrangler y copia el ID devuelto en `worker/wrangler.toml`:
   `npx wrangler d1 create el-pozo`
2. Aplica las migraciones, primero en local y luego en remoto:
   `npx wrangler d1 migrations apply DB --local --config worker/wrangler.toml`
   `npx wrangler d1 migrations apply DB --remote --config worker/wrangler.toml`
3. Configura `ALLOWED_ORIGINS` con el origen exacto del sitio (sin ruta; por ejemplo `https://esalmeronrv.github.io`) en `worker/wrangler.toml`. Define además el secreto `IP_HASH_SECRET` con al menos 32 bytes mediante `npx wrangler secret put IP_HASH_SECRET --config worker/wrangler.toml`; créalo en un gestor de secretos o localmente y no lo subas al repositorio.
4. Despliega con `npx wrangler deploy --config worker/wrangler.toml`. Si usas otro Worker, actualiza su origen público en `src/cloud-config.js` y vuelve a publicar el sitio estático.
5. La clasificación requiere `RANKED_ENABLED = "true"` y comprobaciones operativas en el Worker desplegado.

El candidato actual verifica hasta 125 fotogramas por petición. En pruebas reales de Cloudflare, con bloques de 100 se observaron 25 peticiones en unos 8,3 s para una campaña y 84 en unos 48,5 s para un reto; con 125, 22 en unos 6,6 s y 70 en unos 24,2 s, respectivamente. Las latencias varían. El CPU observado por bloque fue de unos 2–3 ms en muestras básicas: las mediciones reales siguen siendo limitadas y no garantizan que las partidas avanzadas cumplan el límite del plan Free. Consulta [worker/README.md](worker/README.md) para el contrato, las migraciones y los límites.

El cliente de campaña usa segmentos del protocolo 2: guarda cada entrada antes de avanzar y conserva el bloque enviado hasta guardar juntos el nuevo cursor, el punto de control y la cola restante. Si falla la red, sigue mientras haya espacio; si el navegador no puede guardar, pausa el descenso y permite volver al menú. Al recargar se exige confirmar la misma cuenta. El navegador debe admitir Web Locks para impedir descensos simultáneos en varias pestañas. Si otro dispositivo avanzó de forma incompatible, se pausa sin fusionar ni borrar las entradas y se puede guardar una copia local para resolverlo. El resultado solo se acepta tras confirmarlo con el servidor. Los tickets de protocolo anterior no se migran. No hay un límite global de fotogramas, pero el almacenamiento del navegador y D1 son finitos; perder los datos del dispositivo impide recuperar entradas no enviadas.

La tabla diaria y la de campaña usan UTC. La campaña permite tres intentos por cuenta y día y el reto, uno. Las partidas que ya existían pueden conservarse/sincronizarse como legado, pero no se clasifican; la campaña online autoritativa empieza desde cero para cada cuenta y nunca importa mejoras del guardado del navegador. Si dos copias locales/nube difieren, el menú pide elegir y descarga una copia local antes de restaurar la remota. La clasificación puede mostrar el país aproximado de conexión; se puede ocultar en los ajustes de cuenta.
