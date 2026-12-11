# ARIS / SAT Knowledge Base & MCP Server

Base de conocimiento de **ARIS / SAT AI Consolidemos** con grafo de relaciones y servidor **MCP** reutilizable para el equipo de desarrollo.

Toda la base de conocimiento se distribuye en **un único archivo de texto JSON versionable en Git**:

- `data/aris_knowledge_nodes.json` (`~1.85 MB`):
  - **3 manuales indexados (407 páginas):** *Manual de Convenciones de la Meta Arquitectura V3.0*, *Guía Rápida ARIS Web 2023* y *Guía para Descargar Diagramas 2022*.
  - **1,296 nodos de grafo:** Dimensiones, Subdimensiones, Niveles, Objetos ARIS, Modelos, Atributos SAT AI (`UserAttr`), Objetos/Modelos de Filtro (`.amc`) y Estilos de Símbolos (`.act`).
  - **797 relaciones (`edges`):** incluyendo **410 reglas explícitas `Objeto Origen -> Relación -> Objeto Destino`** extraídas de las tablas de conexiones del Manual y relaciones de filtro `.amc`.
  - **1,033 reglas técnicas estructuradas** de `Filtro SAT AI Consolidemos V4.amc` y `SAT AI Consolidemos_24112025.act`.

Cuando el servidor arranca, calcula el SHA-256 de `data/aris_knowledge_nodes.json` e hidrata o reconstruye automáticamente un índice local **SQLite FTS5 + Grafo** en el directorio de caché del usuario (`%LOCALAPPDATA%\aris-kb-mcp\aris_kb_cache.db` en Windows o `~/.cache/aris-kb-mcp/aris_kb_cache.db` en Linux/macOS), manteniendo el repositorio limpio y sin conflictos binarios en Git.

---

## Opción 1: 100% Local (estilo `codebase-memory-mcp`, solo 1 archivo versionado)

Ideal para trabajar sin red o para que cada desarrollador ejecute todo en su máquina con **un único `git pull`** cuando cambie `data/aris_knowledge_nodes.json`.

### Instalación en la PC de cada compañero

```bash
git clone https://github.com/Krjkn/aris-knowledge-mcp.git
cd aris-knowledge-mcp
npm install
npm install -g .   # Instala el comando global `aris-kb-mcp` (opcional)
```

Verifica que cargue e hidrate el caché local:

```bash
aris-kb-mcp --check
# o sin instalación global:
node --no-warnings src/server.mjs --check
```

### Configuración en `mcp_config.json` (Antigravity / Cursor / Claude / VS Code)

Si instalaste globalmente (`npm install -g .`):

```json
{
  "mcpServers": {
    "aris-sat-kb": {
      "command": "aris-kb-mcp"
    }
  }
}
```

*(O sin instalación global, apuntando a `node` y `src/server.mjs`.)*

---

## Opción 2: Servidor Central con IP Fija en Red Interna

Ideal si prefieren desplegarlo en uno de sus **servidores con IP fija** para que cualquier compañero que se integre al proyecto se conecte sin instalar Node ni clonar nada.

### Arranque en el servidor de pruebas

```bash
# En Windows / Linux (escucha en 0.0.0.0:3333 por defecto)
set HOST=0.0.0.0
set PORT=3333
# Opcional: proteger con token Bearer
# set ARIS_KB_API_KEY=sat-ai-2026-secret
npm run start:http
```

Endpoints disponibles:
- `GET /health` — Estado, hash SHA-256 del archivo de nodos, conteos y sesiones activas.
- `POST|GET|DELETE /mcp` — Transporte estándar **Streamable HTTP**.
- `GET /sse` + `POST /messages` — Respaldo **SSE legado** para clientes MCP antiguos.

### Configuración en el IDE de cada compañero

```json
{
  "mcpServers": {
    "aris-sat-kb": {
      "url": "http://<IP-FIJA-SERVIDOR>:3333/mcp"
    }
  }
}
```

*(Si activaste `ARIS_KB_API_KEY`, agrega `"headers": { "Authorization": "Bearer <TOKEN>" }`.)*

---

## Herramientas MCP Disponibles

1. `query_aris_topic` — Consulta rápida por tema (`simbologia`, `validaciones`, `nomenclatura`, `conexiones`, `interfaces`, `operadores`, `niveles`, `atributos_sat`, `estilos_act`, `aris_web`) con modo compacto por defecto.
2. `list_documents` — Inventario de manuales, resumen del grafo y conteo de reglas `.amc`/`.act`.
3. `list_dimensions` — Tabla de contenido por Dimensión, Subdimensión y rango de páginas.
4. `search_aris_docs` — Búsqueda BM25 en español con citas exactas (documento, página, nivel, fragmento).
5. `get_document_pages` — Lectura íntegra de hasta 3 páginas continuas (para tablas completas).
6. `search_graph` — Búsqueda de nodos en el grafo de conocimiento (objetos, niveles, atributos SAT, estilos `.act`).
7. `trace_aris_relations` — Traza conexiones válidas entrantes/salientes (`Objeto Origen -> Relación -> Objeto Destino`) con filtro opcional por nivel.
8. `search_sat_rules` — Consulta `TypeNum`, atributos SAT AI, renombramientos y colores/dimensiones `.act`.

### Variables de entorno configurables

- `ARIS_KB_NODES`: ruta alternativa a `data/aris_knowledge_nodes.json`.
- `ARIS_KB_CACHE_DB`: ruta alternativa para el caché local SQLite.
- `HOST` / `PORT` / `ARIS_KB_API_KEY`: configuración del servidor HTTP (`npm run start:http`).
- `ARIS_AMC_XML_PATH` / `ARIS_ACT_PATH`: rutas opcionales para `scripts/enrich_rules.py` (por defecto busca en `docs/`).

---

## Regenerar `data/aris_knowledge_nodes.json` (solo mantenedor)

Cuando se agreguen nuevos manuales PDF en `docs/` o cambie el filtro `.amc`/`.act`:

```bash
npm run ingest
python scripts/enrich_rules.py
python scripts/export_nodes.py
```

Después solo haz `commit` y `push` del archivo único `data/aris_knowledge_nodes.json`.
