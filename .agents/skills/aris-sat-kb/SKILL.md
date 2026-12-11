---
name: aris-sat-kb
description: >-
  Consulta la base de conocimiento oficial de ARIS / SAT AI Consolidemos usando el servidor MCP aris-sat-kb.
  Úsala cuando el usuario pregunte por convenciones de modelado ARIS/BPMN del SAT, niveles jerárquicos (N0-N4),
  reglas de negocio, atributos personalizados SAT AI, conexiones válidas entre objetos, colores/estilos .act o navegación en ARIS Web.
---

# ARIS / SAT Knowledge Base (`aris-sat-kb`)

Usa las herramientas del servidor MCP `aris-sat-kb` priorizando **consultas acotadas por tema** para minimizar tokens y responder con citas exactas (documento, página, nivel y `TypeNum`) sin inventar reglas.

## Flujo de consulta recomendado (bajo consumo de tokens)

1. **Empieza siempre por tema con `query_aris_topic`** (patrón `ui-ux-pro-max`):
   - Elige el `topic` más específico: `simbologia`, `validaciones`, `nomenclatura`, `conexiones`, `interfaces`, `operadores`, `niveles`, `atributos_sat`, `estilos_act` o `aris_web`.
   - Añade `query` (2–4 palabras clave) y `level` (ej. `"Nivel 3"`, `"Nivel 4"`) para acotar aún más.
   - Mantén `compact: true` (por defecto) y `limit: 5` o menor.
2. **Profundiza sólo si hace falta**:
   - **Texto/tabla íntegra**: usa `get_document_pages` sobre 1–2 páginas concretas identificadas en el paso 1.
   - **Búsqueda abierta**: usa `search_aris_docs` únicamente cuando la pregunta cruce varios temas.
   - **Grafo de conexiones**: usa `trace_aris_relations` indicando `level` (ej. `"Nivel 4"`) y `limit` acotado; usa `search_graph` sólo si no conoces el nombre exacto del nodo.
   - **Reglas `.amc` / `.act`**: usa `search_sat_rules` filtrando por `category` (`sat_attribute`, `model_type`, `filter_model`, `filter_object`, `rename_mapping`, `template_symbol`).
3. **Evita llamadas exploratorias innecesarias**: no llames `list_documents` ni `list_dimensions` salvo que el usuario pida inventario o no encuentres el tema.

## Reglas de respuesta

- Cita siempre la fuente exacta (`doc_title` / `doc_slug`, `page_num`, `level` o `TypeNum`).
- No inventes atributos, símbolos ni conexiones que no aparezcan en los resultados del MCP.
