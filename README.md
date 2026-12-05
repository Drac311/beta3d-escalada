# Beta3D · tu bloque de escalada en 3D, paso a paso

**Beta3D** convierte la foto de un bloque o una travesía de rocódromo en un **modelo 3D** con un **escalador virtual que te enseña el beta movimiento a movimiento**, adaptado a tu altura y envergadura.

👉 **Pruébalo:** https://drac311.github.io/beta3d-escalada/ (o pulsa *«Probar con un ejemplo»* dentro de la web).

![Beta paso a paso en 3D](docs/beta-3d.jpg)

## Cómo se usa

1. **Fotos.** Sube una foto frontal del bloque. Si no cabe entero o quieres más precisión, añade más fotos desde otros ángulos (parte alta, laterales…). Se alinean solas.
2. **Presas.** Elige el color del bloque en la paleta o toca una presa con el **cuentagotas**. Ajusta la tolerancia y, con un toque, marca la **salida**, el **top**, los **pies** o descarta presas que no sean del bloque. También puedes añadir presas que falten.
3. **Muro.** Indica la inclinación (placa, vertical, desplome, techo, o un muro con **dos tramos**), mide el ángulo en una foto lateral si la tienes, revisa la escala con la regla y la silueta de referencia, y pon tu **altura** e **índice de simio**. Opcional: **relieve con IA** (Depth Anything V2).
4. **Beta 3D.** Un escalador 3D resuelve el bloque. Reproduce, pausa, avanza paso a paso, gira la cámara (frontal, lateral, desde abajo) y pide **otra beta** distinta. Exporta el modelo a **.glb** o una captura **.png**, o copia el beta en texto.

| Elegir el bloque por color | Vista lateral del desplome | Móvil |
|---|---|---|
| ![Editor de presas](docs/presas.jpg) | ![Vista lateral](docs/beta-lateral.jpg) | ![Móvil](docs/movil.jpg) |

## Qué hay por dentro

Todo funciona **en el navegador** (las fotos no salen de tu dispositivo) y sin servidor: es una web estática lista para GitHub Pages.

- **Detección de presas por color** (`js/core/color.js`, `js/core/detect.js`): clasificación de píxeles en CIELAB/LCh (robusta a sombras y brillos), apertura y cierre morfológicos, componentes conexas, fusión de fragmentos y contorno convexo de cada presa. Herramienta de "varita mágica" para añadir presas.
- **Fusión de varias fotos** (`js/core/fusion.js`): puntos de referencia multicolor (presas de todos los colores), emparejamiento RANSAC afín + refinado por **homografía**, combinación de presas en un único sistema de coordenadas y **textura panorámica** compuesta.
- **Muro 3D** (`js/three/scene3d.js`): perfil con uno o dos tramos de inclinación, presas con volumen generadas a partir del contorno detectado y con la foto proyectada encima, colchoneta, sombras e iluminación de estudio.
- **Relieve con IA** (`js/depth-worker.js`): [Depth Anything V2 small](https://huggingface.co/onnx-community/depth-anything-v2-small) con [Transformers.js](https://github.com/huggingface/transformers.js) en un *web worker* (WebGPU si está disponible, si no WebAssembly). Se descarga bajo demanda (~27 MB) y queda en caché.
- **Planificador de beta** (`js/core/planner.js`): búsqueda **A\*** ponderada sobre estados (mano izquierda, mano derecha, pie izquierdo, pie derecho), moviendo una extremidad cada vez. Cada estado se valida con un **solver de postura** (`js/core/body.js`) que comprueba el alcance real con proporciones antropométricas, la distancia a la pared y el equilibrio. Penaliza posturas forzadas, cruces, movimientos largos y banderas innecesarias, y detecta movimientos **dinámicos**, **pies altos**, **cruces**, **junta manos** y **adherencias**.
- **Escalador y animación** (`js/three/climber.js`, `js/three/animator.js`): maniquí paramétrico, cinemática inversa de dos huesos para brazos y piernas, transferencia de peso antes de cada movimiento, trayectoria y anillo en la presa objetivo.

## Ejecutar en local

No hace falta instalar nada: sirve la carpeta con cualquier servidor estático.

```bash
python3 -m http.server 8000
# abre http://localhost:8000
```

Tests de lógica (Node 18+):

```bash
node tests/planner.test.mjs
```

## Consejos para una buena foto

- De frente y con todo el bloque visible (salida y top). Si no cabe, haz una foto de abajo y otra de arriba con solape.
- Luz uniforme, sin contraluz.
- Incluye el suelo para que la escala sea fiable.
- Para alinear varias fotos, deben compartir al menos 4-5 presas (de cualquier color).

## Limitaciones

El beta es una **propuesta orientativa** basada en geometría: Beta3D no sabe si una presa es una regleta, un romo o un bidedo, ni la fricción real. Úsalo como punto de partida y escala siempre con seguridad.

## Licencia

Código bajo licencia MIT. Incluye [three.js](https://threejs.org) (MIT) y la fuente [Inter](https://rsms.me/inter/) (OFL-1.1) en `vendor/`. [Transformers.js](https://github.com/huggingface/transformers.js) (Apache-2.0) se carga desde jsDelivr solo al activar el relieve con IA.
