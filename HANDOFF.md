# Visor Aero — Resumen de entrega

Visor web 3D de archivos `.3dm` de Rhino para inspeccionar guías de armado de inflables aero.

- **Repo GitHub:** https://github.com/estebanquecan/visor-aero
- **Deploy (Vercel, producción):** proyecto `visor-produccion` (org `esteban-quecan`), conectado a `origin/main` — cada push a `main` dispara un deploy automático.
- **Stack:** Vite + React 18 + TypeScript, Three.js (render 3D), `rhino3dm` / `Rhino3dmLoader` oficial de three.js (parseo de `.3dm`), Zustand (estado global).

## Como correrlo en local

```bash
npm install
npm run dev      # servidor Vite, http://localhost:5173 (o el puerto libre que asigne)
npm run build    # tsc -b && vite build -> dist/
npm run preview  # sirve el build de dist/
```

No hay variables de entorno propias de la app (el único `.env.local` presente es un token OIDC que genera la CLI de Vercel para el link del proyecto, no un secreto de aplicación).

## Arquitectura

```
src/
  App.tsx                 Composicion raiz: Sidebar + Viewer + overlays (loading/error)
  main.tsx                Entry point
  store/viewerStore.ts     Estado global (Zustand): tema, capas, displayMode, seleccion,
                           grid/aristas, mediciones, loading/error
  core/
    rhinoLoader.ts         Parsea .3dm con Rhino3dmLoader (corre en Web Worker).
                           Extrae capas (id/nombre/color) y mapea cada objeto a su capa
                           via userData.layerId
    glbLoader.ts           Carga alternativa para archivos .glb/.gltf
    openModel.ts           Orquesta abrir archivo (File) o URL -> loader -> ViewerScene + store
    models.ts               Carga el catalogo de la Biblioteca de Modelos desde
                           /data/models.json (fetch simple; facil de migrar a una API real)
    types.ts               Tipos de dominio: LayerInfo, DisplayMode, StandardView, Measurement
  viewer/
    Viewer.tsx             Componente React que monta <canvas> y sincroniza el store
                           (tema, displayMode, capas, seleccion) hacia ViewerScene
    ViewerScene.ts          Motor imperativo de Three.js: escena, camara, luces, materiales,
                           seleccion, aristas, mediciones, vistas rapidas (perspectiva/
                           superior/frontal/derecha)
  components/              Paneles de la barra lateral (acordeon): Tema, Biblioteca de
                           Modelos, Cargar Modelo, Capas, Controles, Modo de Vista,
                           Visualizacion (grid/aristas), Medicion
public/
  data/models.json         Catalogo de la Biblioteca de Modelos (id, name, category,
                           thumbnail, viewer, download, tags)
  rhino/                   Archivos .3dm publicados (servidos estaticos)
  rhino3dm/                rhino3dm.js/.wasm (libreria de parseo, auto-hospedada)
  draco/                   Decoder Draco (para mallas comprimidas en GLB/GLTF)
  thumbnails/              Miniaturas de la biblioteca (hoy vacio / sin imagenes reales)
```

### Flujo de carga de un modelo

1. Usuario abre un archivo (`Cargar Modelo`) o elige uno de la `Biblioteca de Modelos`.
2. `openModel.ts` llama a `rhinoLoader.ts`, que usa `Rhino3dmLoader` (three.js) para parsear el `.3dm` en un Web Worker.
3. El loader devuelve capas (`layers[]`, con color en CSS `#rrggbb` tomado directo del color de capa de Rhino) y un `objectMap` (id de objeto -> malla), marcando cada malla con su `layerId`.
4. `ViewerScene.setModel()` recibe ese resultado, construye materiales Three.js por malla y los agrega a la escena.
5. El store (Zustand) guarda las capas, el modo de vista y demas estado de UI; `Viewer.tsx` reacciona a cambios del store y los aplica sobre `ViewerScene`.

### Modos de vista (`DisplayMode`)

- **Shaded**: opaco, neutro.
- **Ghosted** (default): translucido (`opacity: 0.45`), para ver a traves del modelo.
- **Rendered**: mas realista, con sombras de piso.

## Biblioteca de modelos — como agregar uno nuevo

1. Copiar el `.3dm` a `public/rhino/`.
2. Agregar una entrada en `public/data/models.json`:
   ```json
   {
     "id": "slug-unico",
     "name": "Nombre visible",
     "category": "General",
     "description": "",
     "thumbnail": "/thumbnails/slug-unico.webp",
     "viewer": "/rhino/Nombre%20Del%20Archivo.3dm",
     "download": "/rhino/Nombre%20Del%20Archivo.3dm",
     "tags": []
   }
   ```
   (las rutas con espacios/acentos van URL-encoded; `thumbnail` es opcional — hoy ninguna tarjeta tiene imagen real, el campo esta reservado para cuando se agreguen miniaturas).
3. Commit + push a `main` → Vercel redeploya solo.

## Trabajo reciente en esta entrega

1. **Nuevas guias publicadas en la biblioteca:** `CO-26-2301 Guia 3D` y `A-2265 Guia 3D` (archivos en `public/rhino/` + entradas en `public/data/models.json`).
2. **Fix de color por capa** (`src/viewer/ViewerScene.ts`): antes todos los objetos se pintaban con el color de material que entregaba `Rhino3dmLoader`, que resultaba uniforme/gris para todo el modelo. Ahora se prioriza el color real de la capa de Rhino (`group.userData.layers`, mapeado por `layerId`) al construir el material de cada malla, tanto en modo Shaded como Ghosted.
3. `.gitignore` actualizado para no versionar `.vercel/` ni archivos `.env*`.

## Pendientes / notas para el siguiente desarrollador

- Las miniaturas (`thumbnail`) de la biblioteca no tienen imagenes reales todavia (`public/thumbnails/` solo tiene un `.gitkeep`); el campo existe en el modelo de datos pero no se usa aun en la UI de tarjetas (`ModelCard.tsx`).
- `models.ts` deja documentado que migrar el catalogo de un JSON estatico a una API/almacenamiento externo (S3, WorkDrive, R2, etc.) solo requiere cambiar `loadModels()`, sin tocar los componentes que lo consumen.
- Hay un archivo suelto `Imput` en la raiz del repo (sin extension, ignorado por git) cuyo proposito no quedo documentado — confirmar con el cliente si se puede eliminar.

## Modelo predeterminado al iniciar

Si una entrada de `public/data/models.json` tiene `"default": true`, el visor la abre automaticamente al cargar la pagina (`App.tsx`, `handleSceneReady`). Actualmente: `Elefante Inflable Guia`. Solo debe haber una marcada; si hay varias se abre la primera.
