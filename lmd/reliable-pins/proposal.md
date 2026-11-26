# Pins fiables al navegar

## Why

Un pin de Calendar guardado en un día deja de coincidir con el día siguiente cuando se pierde la asociación de sesión; al abrirlo puede crearse otra pestaña.

## Diseño

La asociación de sesión por ID sigue siendo prioritaria. El background guarda separadamente la última URL observada por pin y la reconcilia con las pestañas actuales al perderse la sesión; la URL original de reapertura y el formato de backup permanecen intactos. Para pins existentes de Calendar se admite recuperar una ruta de otro día dentro del mismo selector de cuenta, solo cuando la candidata es única. Una ambigüedad se informa sin crear otra pestaña ni elegir una cuenta arbitraria.

## Non-goals

Cambiar la URL original del pin, mezclar cuentas o borrar datos y pestañas existentes. No adivinar una identidad cuando hay varias candidatas indistinguibles.

## Verify

Regresiones de sesión y reinicio, navegación, cuentas distintas, duplicados y concurrencia; UI y estado de pestañas en navegador real con fixture de Calendar; revisión del diff.
