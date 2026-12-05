# Beta3D · tu bloque de escalada en 3D, paso a paso

**Beta3D** convierte la foto de un bloque o una travesía de rocódromo en un **modelo 3D** con un **escalador virtual que te enseña el beta movimiento a movimiento**. Con 4 fotos de tu cuerpo crea **tu propio avatar** (tus proporciones, volumen y colores) y el beta se calcula con tus medidas reales. Todo se procesa y se guarda **en tu dispositivo**.

👉 **Pruébalo:** https://drac311.github.io/beta3d-escalada/ (o pulsa *«Probar con un ejemplo»* dentro de la web).

![Beta paso a paso en 3D](docs/beta-3d.jpg)

## Cómo se usa

1. **Fotos.** Sube una foto frontal del bloque. Si no cabe entero o quieres más precisión, añade más fotos desde otros ángulos (parte alta, laterales…). Se alinean solas.
2. **Presas.** Elige el color del bloque en la paleta o toca una presa con el **cuentagotas**. Ajusta la tolerancia y, con un toque, marca la **salida**, el **top**, los **pies** o descarta presas que no sean del bloque. También puedes añadir presas que falten.
3. **Muro.** Indica la inclinación (placa, vertical, desplome, techo, o un muro con **dos tramos**), mide el ángulo en una foto lateral si la tienes, revisa la escala con la regla y la silueta de referencia, y pon tu **altura** e **índice de simio**. Opcional: **relieve con IA** (Depth Anything V2).
4. **Beta 3D.** Un escalador 3D resuelve el bloque desde la colchoneta hasta el top. Elige tu **nivel** (iniciación, intermedio, avanzado) y el **estilo** (estático, natural, dinámico). Reproduce, pausa, avanza paso a paso, gira la cámara y pide **otra beta** distinta. Exporta el modelo a **.glb** o una captura **.png**, o copia el beta en texto.

### Tu avatar (4 fotos)

Desde el botón de la persona (arriba a la derecha) o el paso 3: sube fotos de **frente, espalda, perfil izquierdo y perfil derecho**, indica tu altura y Beta3D:

- detecta tus articulaciones con **MediaPipe Pose** (o, sin conexión, con una silueta calculada localmente) y te deja **arrastrar los puntos** para afinarlos;
- mide hombros, brazos, antebrazos, muslos, piernas, torso, cabeza y tu **envergadura / índice de simio**;
- calcula el **volumen** del pecho, cintura, cadera, muslos y gemelos a partir de las siluetas de frente y de perfil;
- copia los **colores** de tu piel, pelo, camiseta, pantalón y gatos, y detecta si llevas manga corta o pantalón corto.

El planificador usa tus segmentos reales, así que el alcance de cada movimiento es el tuyo.

### Guardado local

- Los bloques se **guardan solos** mientras trabajas (fotos, color, presas, ajustes y paso).
- **Mis bloques**: abrir, renombrar, borrar y **exportar/importar** a un archivo `.beta3d` (para hacer copias o pasarlos a otro dispositivo tú mismo).
- Los avatares también se guardan; puedes tener varios (tú, tus colegas) y elegir cuál escala.
- Todo vive en el **IndexedDB** del navegador, con almacenamiento persistente si el navegador lo permite. **Nada se sube a ningún servidor.**

### Movimientos que reconoce

| Tipo | Técnicas |
|---|---|
| Manos | estático, **lanzamiento** (punto muerto), **salto con dos manos (dino)**, **campus**, cruce, junta manos, reajuste, **lateral**, **invertido**, **gastón**, **bloqueo** |
| Pies | pie alto, **talón**, **punta**, **rodilla adentro**, **bandera** (hacia fuera / por detrás), adherencia, cambio de pie, **oposición**, recuperar pies |
| Cuerpo | **salida sentado**, **salida saltando**, despegue del suelo, **pies fuera** (péndulo), giro de cadera, riesgo de **puerta**, mantle |

| Elegir el bloque por color | Tu avatar con 4 fotos | Salto con dos manos |
|---|---|---|
| ![Editor de presas](docs/presas.jpg) | ![Avatar](docs/avatar.jpg) | ![Dino](docs/salto.jpg) |

| Vista lateral del desplome | Mis bloques (guardado local) | Móvil |
|---|---|---|
| ![Vista lateral](docs/beta-lateral.jpg) | ![Mis bloques](docs/mis-bloques.jpg) | ![Móvil](docs/movil.jpg) |

## Qué hay por dentro

Todo funciona **en el navegador** (las fotos no salen de tu dispositivo) y sin servidor: es una web estática lista para GitHub Pages.

- **Detección de presas por color** (`js/core/color.js`, `js/core/detect.js`): clasificación de píxeles en CIELAB/LCh (robusta a sombras y brillos), apertura y cierre morfológicos, componentes conexas, fusión de fragmentos y contorno convexo de cada presa. Herramienta de "varita mágica" para añadir presas.
- **Fusión de varias fotos** (`js/core/fusion.js`): puntos de referencia multicolor (presas de todos los colores), emparejamiento RANSAC afín + refinado por **homografía**, combinación de presas en un único sistema de coordenadas y **textura panorámica** compuesta.
- **Muro 3D** (`js/three/scene3d.js`): perfil con uno o dos tramos de inclinación, presas con volumen generadas a partir del contorno detectado y con la foto proyectada encima, colchoneta, sombras e iluminación de estudio.
- **Relieve con IA** (`js/depth-worker.js`): [Depth Anything V2 small](https://huggingface.co/onnx-community/depth-anything-v2-small) con [Transformers.js](https://github.com/huggingface/transformers.js) en un *web worker* (WebGPU si está disponible, si no WebAssembly). Se descarga bajo demanda (~27 MB) y queda en caché.
- **Planificador de beta** (`js/core/planner.js`): búsqueda **A\*** ponderada sobre estados (mano izquierda, mano derecha, pie izquierdo, pie derecho) desde la colchoneta. Transiciones estáticas, lanzamientos (sin posición intermedia alcanzable), saltos con dos manos, pies fuera, campus y salida saltando, con límites físicos de impulso según el nivel. Cada estado se valida con un **solver de postura** (`js/core/body.js`) que comprueba el alcance real, la distancia a la pared y el equilibrio.
- **Técnicas** (`js/core/techniques.js`): clasifica cada paso (talón, punta, rodilla adentro, banderas, lateral, invertido, gastón, bloqueo, oposición, puerta…) y redacta el título y los consejos.
- **Avatar** (`js/avatar/`): MediaPipe Pose Landmarker para los puntos y la silueta, segmentación local por modelo de fondo como alternativa sin conexión, medidas y colores.
- **Guardado** (`js/storage.js`): IndexedDB + exportación a archivo.
- **Escalador y animación** (`js/three/climber.js`, `js/three/animator.js`): avatar paramétrico con torso de secciones elípticas, IK de dos huesos, trayectorias balísticas para saltos, péndulo al soltar los pies, giro de cadera para la rodilla adentro y orientación de pies y manos según la técnica.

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

Banco de pruebas visual de animaciones: `tests/anim.html?r=jump` (también `gap`, `roof`, `heel`, `normal`).

## Consejos para una buena foto

- De frente y con todo el bloque visible (salida y top). Si no cabe, haz una foto de abajo y otra de arriba con solape.
- Luz uniforme, sin contraluz.
- Incluye el suelo para que la escala sea fiable.
- Para alinear varias fotos, deben compartir al menos 4-5 presas (de cualquier color).

## Limitaciones

El beta es una **propuesta orientativa** basada en geometría: Beta3D no sabe si una presa es una regleta, un romo o un bidedo, ni la fricción real. Úsalo como punto de partida y escala siempre con seguridad.

## Licencia

Código bajo licencia MIT. Incluye [three.js](https://threejs.org) (MIT) y la fuente [Inter](https://rsms.me/inter/) (OFL-1.1) en `vendor/`. [Transformers.js](https://github.com/huggingface/transformers.js) (Apache-2.0) y [MediaPipe Tasks Vision](https://developers.google.com/mediapipe) (Apache-2.0) se cargan desde jsDelivr solo cuando se usan (relieve con IA y detección de pose); los modelos se descargan, pero las fotos nunca salen del dispositivo.
