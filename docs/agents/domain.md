# Documentación del dominio

Este monorepo utiliza una organización de **múltiples contextos**.

## Lecturas previas

Antes de explorar o modificar un área:

1. Consulte `GLOSSARY-MAP.md` para identificar el contexto correspondiente.
2. Lea el `GLOSSARY.md` del contexto cuando exista.
3. Consulte las decisiones globales del repositorio de especificación hermano en `../ugel-huamanga-asistenciav_final/arquitectura/adrs/`.
4. Consulte los ADR particulares del contexto cuando existan bajo su directorio.

La ausencia de un glosario particular no es un error. La skill `domain-modeling` debe crearlo únicamente cuando se resuelvan términos reales de ese contexto.

## Uso del vocabulario

Los documentos, tareas, pruebas, contratos y propuestas deben utilizar los términos definidos en el glosario correspondiente. Los conceptos compartidos deben conservar el mismo significado en servicios, aplicaciones, paquetes y herramientas.

## Conflictos con decisiones

Si una propuesta contradice un ADR existente, debe advertirlo explícitamente e identificar el ADR afectado. Nunca sustituya silenciosamente una decisión aceptada.
