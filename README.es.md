# Tab Shelf

Extensión MV3 para Chromium/Helium: muestra las pestañas de todas las ventanas en una lista plana con
orden global por sesión.

## Uso

1. `chrome://extensions` → activar modo desarrollador → "Cargar descomprimida" → esta carpeta.
2. Clic en el ícono de la extensión para abrir el panel.

La URL de la pestaña activa aparece arriba y se puede copiar con el botón. La continuidad del panel sigue la pestaña activa solo en páginas `http(s)`.

**Panel de borde.** Además del side panel, al pasar el mouse por el borde izquierdo o derecho de cualquier página http(s) aparece el mismo panel encima de la página (se oculta al sacar el mouse, con `Esc` o al hacer clic afuera). Por defecto va a la izquierda; con las pestañas verticales de Helium a ese lado el borde de pantalla es esa barra y no la página, así que ahí conviene elegir derecha. Lado, ancho, opacidad, color de fondo del panel, tamaño de la zona, velocidad y activación se eligen en Ajustes (el botón de controles junto al buscador); también se puede desactivar por sitio, por ejemplo en juegos o apps web que usan el borde. Al instalar o recargar la extensión, el panel se inyecta en las pestañas ya abiertas; antes había que recargarlas. Límites: no aparece en `chrome://`, la nueva pestaña ni la tienda (ahí queda el side panel); la zona de disparo se detecta por posición del mouse, así que ningún elemento común de la página la tapa (un iframe de otro origen que llegue al borde sí, porque la página no ve el mouse sobre él); con el mouse apretado, en pantalla completa o con el puntero capturado no se dispara; en ventanas de incógnito no funciona; para reactivar un sitio desactivado, abrí el side panel sobre ese sitio y usá los ajustes; pide Chrome 123 o más nuevo; el script de contenido pide acceso a todas las páginas http(s) aunque solo dibuja el panel.

**Clic en una fila** trae esa pestaña real de otra ventana a la ventana actual y la activa. `Shift`+clic enfoca la ventana de origen, también para los pins. Las pestañas fijadas en el navegador nunca se mueven: el clic enfoca su ventana. Antes de trasladar una pestaña, Tab Shelf crea o reutiliza en la ventana de origen una pestaña auxiliar vacía y protegida; queda identificada y oculta de la lista compartida, y sobrevive a la recarga de la extensión y a la restauración de la sesión del navegador. Si la ventana de origen queda vacía, usá el side panel o abrí otra pestaña para acceder a Tab Shelf. Si navegás desde la auxiliar, pasa a ser una pestaña normal. Usá los controles explícitos para mover pestañas entre ventanas.

**Cerrar y silenciar.** Se cierra con el botón `x`, clic medio o `Supr`. Las pestañas con sonido muestran un botón de parlante para silenciarlas.

**Orden, duplicados y pins.** Arrastrá pestañas o usá `Alt+↑` / `Alt+↓` para reordenarlas globalmente, entre ventanas. El orden se reconstruye al reiniciar el navegador o recargar la extensión. Las pestañas con la misma dirección se atenúan y un botón cierra las sobrantes (conserva la activa y las asociadas a pins). Un pin sigue asociado a su pestaña mientras navega durante la sesión. Tras reiniciar el navegador o recargar la extensión, Tab Shelf intenta recuperar la asociación usando la última URL conocida; solo asigna una coincidencia única y deja sin asociar los casos ambiguos. Al abrir un pin sin asociación, usa la URL original guardada. Los pins y ajustes se conservan al reiniciar el navegador o recargar la extensión. El backup JSON exporta la URL original del pin, no la última URL de la pestaña. Los pins se muestran en cuadrícula y se reordenan arrastrando o, con un pin enfocado, usando `Alt+←` / `Alt+→`. En Ajustes hay densidad compacta y exportar/importar pins y ajustes en JSON.

El ID de la extensión es fijo (`key` del manifest), así que los pins sobreviven a mover la carpeta.

## Teclado

- `Alt+Shift+S` muestra u oculta el panel de borde y deja el foco en la búsqueda (donde no puede correr, abre el side panel). Se cambia en `chrome://extensions/shortcuts`.
- En la búsqueda, `Enter` abre el primer resultado y `↓` baja a la lista; `↑` y `↓` recorren las filas.
- `Alt+↑` / `Alt+↓` sobre una pestaña la reordena en la lista global, incluso entre ventanas.
- Los controles explícitos de cada fila mueven la pestaña a otra ventana.

## Tests

`npm test` (usa `node --test`, sin dependencias).

## Agregar un idioma

Copiar `_locales/en/messages.json` a `_locales/<código>/messages.json` y traducir los valores.
