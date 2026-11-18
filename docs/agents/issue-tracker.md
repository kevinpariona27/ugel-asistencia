# Seguimiento de tareas: Markdown local

Las especificaciones y tareas de este repositorio se almacenan como archivos Markdown bajo `.scratch/`.

## Convenciones

- Una carpeta por funcionalidad: `.scratch/<nombre-funcionalidad>/`.
- La especificación se guarda en `.scratch/<nombre-funcionalidad>/spec.md`.
- Las tareas de implementación se guardan individualmente en `.scratch/<nombre-funcionalidad>/issues/<NN>-<nombre-tarea>.md`, numeradas desde `01`.
- El estado se registra mediante una línea `Status:` cerca del inicio de cada tarea. Consulte `triage-labels.md` para conocer los valores utilizados.
- Los comentarios y el historial se agregan al final bajo el encabezado `## Comments`.

## Publicar en el seguimiento de tareas

Cuando una skill indique que debe publicar una especificación o tarea, debe crear el archivo correspondiente bajo `.scratch/<nombre-funcionalidad>/`.

## Recuperar una tarea

Cuando una skill necesite recuperar una tarea, debe leer la ruta o el número proporcionado por el usuario.

## Operaciones de Wayfinder

- Mapa: `.scratch/<iniciativa>/map.md`.
- Tarea: `.scratch/<iniciativa>/issues/<NN>-<nombre-tarea>.md`.
- Cada tarea incluye `Type:`, `Status:` y, cuando corresponda, `Blocked by:`.
- Para reclamar una tarea, establezca `Status: claimed` antes de trabajar.
- Para resolverla, agregue `## Answer`, establezca `Status: resolved` y registre el resultado en el mapa.
