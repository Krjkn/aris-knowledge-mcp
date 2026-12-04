---
name: aris-sat-kb
description: >-
  Consulta la base de conocimiento oficial de ARIS / SAT AI Consolidemos usando el servidor MCP aris-sat-kb.
  Úsala cuando el usuario pregunte por convenciones de modelado ARIS/BPMN del SAT, niveles jerárquicos (N0-N4),
  reglas de negocio, atributos personalizados SAT AI, conexiones válidas entre objetos, colores/estilos .act o navegación en ARIS Web.
---

# ARIS / SAT Knowledge Base (`aris-sat-kb`)

Usa las herramientas del servidor MCP `aris-sat-kb` para responder con citas exactas (documento, página, dimensión, nivel y `TypeNum`) sin inventar reglas.

## Flujo de consulta recomendado

1. **Ubicar contexto o inventario**:
   - `list_documents` y `list_dimensions`.
2. **Buscar reglas, convenciones o procedimientos**:
   - `search_aris_docs` + `get_document_pages` (hasta 5 páginas por llamada para leer tablas completas).
3. **Consultar el grafo de relaciones ARIS/SAT**:
   - `search_graph` y `trace_aris_relations` (conexiones válidas entrantes/salientes y página fuente).
4. **Consultar reglas técnicas del filtro `.amc` y plantilla `.act`**:
   - `search_sat_rules` (`sat_attribute`, `model_type`, `filter_model`, `filter_object`, `rename_mapping`, `template_symbol`).
