import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

function toSafeFtsQuery(raw, operator = 'AND') {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["*^()]/g, '').trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"`).join(operator === 'OR' ? ' OR ' : ' ');
}

export function createArisMcpServer(store) {
  const { db, nodesHash, nodesPath } = store;

  const server = new McpServer({
    name: 'aris-sat-knowledge-base',
    version: '1.1.0',
  });

  server.tool(
    'list_documents',
    'Lista los manuales ARIS/SAT indexados, el resumen de nodos/relaciones del grafo y las reglas técnicas (.amc / .act).',
    {},
    async () => {
      const docs = db
        .prepare(
          `SELECT slug, title, version, doc_type, priority, page_count, source_file
           FROM documents ORDER BY priority DESC, id ASC`
        )
        .all();

      const nodeCounts = db
        .prepare(`SELECT type, COUNT(*) AS count FROM nodes GROUP BY type ORDER BY count DESC`)
        .all();

      const edgeCounts = db
        .prepare(`SELECT edge_type, COUNT(*) AS count FROM edges GROUP BY edge_type ORDER BY count DESC`)
        .all();

      const ruleCounts = db
        .prepare(
          `SELECT category, COUNT(*) AS count FROM structured_rules GROUP BY category ORDER BY count DESC`
        )
        .all();

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                source_file: nodesPath,
                nodes_sha256: nodesHash.slice(0, 12),
                documents: docs,
                graph_nodes_summary: nodeCounts,
                graph_edges_summary: edgeCounts,
                structured_rules_summary: ruleCounts,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.tool(
    'list_dimensions',
    'Muestra el índice estructurado de Dimensiones, Subdimensiones, Niveles y rangos de páginas.',
    {
      doc_slug: z
        .string()
        .optional()
        .describe('Slug del documento (por defecto manual-convenciones-v3)'),
    },
    async ({ doc_slug = 'manual-convenciones-v3' }) => {
      const rows = db
        .prepare(
          `SELECT s.dimension, s.subdimension, MIN(s.page_num) AS start_page, MAX(s.page_num) AS end_page, COUNT(*) AS pages
           FROM sections s
           JOIN documents d ON d.id = s.doc_id
           WHERE d.slug = ?
           GROUP BY s.dimension, s.subdimension
           ORDER BY start_page ASC`
        )
        .all(doc_slug);

      return {
        content: [{ type: 'text', text: JSON.stringify(rows, null, 2) }],
      };
    }
  );

  server.tool(
    'search_aris_docs',
    'Busca en los manuales de convenciones ARIS/SAT y guías de ARIS Web (BM25 full-text). Devuelve citas exactas con documento, página, dimensión y nivel.',
    {
      query: z
        .string()
        .min(1)
        .describe('Términos de búsqueda (ej. "CPEvL", "Evento participio", "Reglas de Negocio N4")'),
      doc_slug: z.string().optional().describe('Filtrar por slug de documento (opcional)'),
      dimension: z
        .string()
        .optional()
        .describe('Filtrar por dimensión, ej. "PROCESOS", "INFORMACIÓN", "TECNOLOGÍA" (opcional)'),
      limit: z.number().int().min(1).max(20).optional().describe('Máximo de resultados (default 8)'),
    },
    async ({ query, doc_slug, dimension, limit = 8 }) => {
      const ftsQuery = toSafeFtsQuery(query, 'AND');
      if (!ftsQuery) {
        return { content: [{ type: 'text', text: 'Consulta vacía.' }] };
      }

      const conditions = ['sections_fts MATCH ?'];
      const params = [ftsQuery];

      if (doc_slug) {
        conditions.push('d.slug = ?');
        params.push(doc_slug);
      }
      if (dimension) {
        conditions.push('UPPER(s.dimension) LIKE ?');
        params.push(`%${dimension.toUpperCase()}%`);
      }

      params.push(limit);

      const sql = `
        SELECT
          d.slug AS doc_slug,
          d.title AS doc_title,
          d.version AS doc_version,
          d.priority AS doc_priority,
          s.page_num,
          s.dimension,
          s.subdimension,
          s.level,
          s.title AS section_title,
          snippet(sections_fts, 4, '>>>', '<<<', ' ... ', 32) AS snippet,
          bm25(sections_fts, 3.0, 2.0, 2.0, 1.5, 1.0) AS score
        FROM sections_fts
        JOIN sections s ON s.id = sections_fts.rowid
        JOIN documents d ON d.id = s.doc_id
        WHERE ${conditions.join(' AND ')}
        ORDER BY score ASC, d.priority DESC
        LIMIT ?
      `;

      let rows = db.prepare(sql).all(...params);
      if (rows.length === 0 && query.trim().includes(' ')) {
        const orQuery = toSafeFtsQuery(query, 'OR');
        if (orQuery) {
          params[0] = orQuery;
          rows = db.prepare(sql).all(...params);
        }
      }

      return {
        content: [
          {
            type: 'text',
            text: rows.length
              ? JSON.stringify(rows, null, 2)
              : `No se encontraron coincidencias para "${query}". Prueba con términos más generales.`,
          },
        ],
      };
    }
  );

  server.tool(
    'get_document_pages',
    'Obtiene el texto completo de una página o rango de páginas (máximo 5) para consultar tablas íntegras sin truncamiento.',
    {
      doc_slug: z.string().describe('Slug del documento (ej. "manual-convenciones-v3")'),
      start_page: z.number().int().min(1).describe('Página inicial'),
      end_page: z.number().int().min(1).optional().describe('Página final (máximo start_page + 4)'),
    },
    async ({ doc_slug, start_page, end_page }) => {
      const effectiveEnd = Math.min(end_page ?? start_page, start_page + 4);
      const rows = db
        .prepare(
          `SELECT d.title AS doc_title, d.version, s.page_num, s.dimension, s.subdimension, s.level, s.title, s.content
           FROM sections s
           JOIN documents d ON d.id = s.doc_id
           WHERE d.slug = ? AND s.page_num BETWEEN ? AND ?
           ORDER BY s.page_num ASC`
        )
        .all(doc_slug, start_page, effectiveEnd);

      return {
        content: [
          {
            type: 'text',
            text: rows.length
              ? JSON.stringify(rows, null, 2)
              : `No se encontraron páginas en el rango ${start_page}-${effectiveEnd} para "${doc_slug}".`,
          },
        ],
      };
    }
  );

  server.tool(
    'search_graph',
    'Busca nodos en el grafo de conocimiento ARIS/SAT (objetos, dimensiones, niveles, atributos SAT, tipos de modelo y estilos visuales).',
    {
      query: z.string().min(1).describe('Nombre o término a buscar en el grafo (ej. "Función", "Portador", "Riesgo", "Normatividad")'),
      node_type: z
        .enum([
          'Document',
          'Dimension',
          'Subdimension',
          'Level',
          'ArisObject',
          'ModelType',
          'SatAttribute',
          'FilterModel',
          'FilterObject',
          'SymbolStyle',
          'FilterConnection',
        ])
        .optional()
        .describe('Filtrar por tipo de nodo (opcional)'),
      limit: z.number().int().min(1).max(30).optional().describe('Máximo de resultados (default 15)'),
    },
    async ({ query, node_type, limit = 15 }) => {
      const ftsQuery = toSafeFtsQuery(query, 'AND');
      if (!ftsQuery) {
        return { content: [{ type: 'text', text: 'Consulta vacía.' }] };
      }

      const conditions = ['nodes_fts MATCH ?'];
      const params = [ftsQuery];
      if (node_type) {
        conditions.push('n.type = ?');
        params.push(node_type);
      }
      params.push(limit);

      const sql = `
        SELECT n.id, n.type, n.name, n.properties_json
        FROM nodes_fts
        JOIN nodes n ON n.rowid = nodes_fts.rowid
        WHERE ${conditions.join(' AND ')}
        ORDER BY bm25(nodes_fts, 0.5, 1.0, 3.0, 1.0) ASC
        LIMIT ?
      `;

      let rows = db.prepare(sql).all(...params);
      if (rows.length === 0 && query.trim().includes(' ')) {
        const orQuery = toSafeFtsQuery(query, 'OR');
        if (orQuery) {
          params[0] = orQuery;
          rows = db.prepare(sql).all(...params);
        }
      }

      const parsed = rows.map((r) => ({
        id: r.id,
        type: r.type,
        name: r.name,
        properties: JSON.parse(r.properties_json || '{}'),
      }));

      return {
        content: [
          {
            type: 'text',
            text: parsed.length
              ? JSON.stringify(parsed, null, 2)
              : `No se encontraron nodos en el grafo para "${query}".`,
          },
        ],
      };
    }
  );

  server.tool(
    'trace_aris_relations',
    'Traza todas las conexiones válidas (entrantes y salientes) y jerarquías de un objeto, dimensión o modelo ARIS en el grafo de conocimiento (ej. "Evento", "Función", "Portador", "Término Legal").',
    {
      node_name_or_id: z
        .string()
        .min(1)
        .describe('ID exacto del nodo (ej. "obj:funcion") o nombre parcial (ej. "Evento", "Función", "Portador")'),
      direction: z
        .enum(['both', 'outgoing', 'incoming'])
        .optional()
        .describe('Dirección de las relaciones (default: both)'),
      limit: z.number().int().min(1).max(60).optional().describe('Máximo de relaciones por dirección (default 30)'),
    },
    async ({ node_name_or_id, direction = 'both', limit = 30 }) => {
      let targetNodes = db
        .prepare('SELECT id, type, name, properties_json FROM nodes WHERE id = ?')
        .all(node_name_or_id);

      if (targetNodes.length === 0) {
        const fts = toSafeFtsQuery(node_name_or_id, 'AND');
        if (fts) {
          targetNodes = db
            .prepare(
              `SELECT n.id, n.type, n.name, n.properties_json
               FROM nodes_fts
               JOIN nodes n ON n.rowid = nodes_fts.rowid
               WHERE nodes_fts MATCH ?
               ORDER BY CASE n.type WHEN 'ArisObject' THEN 0 WHEN 'Level' THEN 1 ELSE 2 END, bm25(nodes_fts) ASC
               LIMIT 5`
            )
            .all(fts);
        }
      }

      if (targetNodes.length === 0) {
        return {
          content: [{ type: 'text', text: `No se encontró el nodo "${node_name_or_id}".` }],
        };
      }

      const ids = targetNodes.map((n) => n.id);
      const placeholders = ids.map(() => '?').join(',');

      const result = {
        matched_nodes: targetNodes.map((n) => ({ id: n.id, type: n.type, name: n.name })),
        outgoing: [],
        incoming: [],
      };

      if (direction === 'both' || direction === 'outgoing') {
        result.outgoing = db
          .prepare(
            `SELECT e.source_id, src.name AS source_name, e.edge_type, e.relation,
                    e.target_id, dst.name AS target_name, e.context_level, e.context_subdimension, e.page_num, e.implicit
             FROM edges e
             JOIN nodes src ON src.id = e.source_id
             JOIN nodes dst ON dst.id = e.target_id
             WHERE e.source_id IN (${placeholders})
             ORDER BY e.page_num ASC, e.id ASC
             LIMIT ?`
          )
          .all(...ids, limit);
      }

      if (direction === 'both' || direction === 'incoming') {
        result.incoming = db
          .prepare(
            `SELECT e.source_id, src.name AS source_name, e.edge_type, e.relation,
                    e.target_id, dst.name AS target_name, e.context_level, e.context_subdimension, e.page_num, e.implicit
             FROM edges e
             JOIN nodes src ON src.id = e.source_id
             JOIN nodes dst ON dst.id = e.target_id
             WHERE e.target_id IN (${placeholders})
             ORDER BY e.page_num ASC, e.id ASC
             LIMIT ?`
          )
          .all(...ids, limit);
      }

      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    'search_sat_rules',
    'Busca reglas técnicas estructuradas del filtro SAT (.amc) y plantilla visual (.act): atributos personalizados SAT AI, TypeNums, renombramientos y estilos visuales.',
    {
      query: z.string().min(1).describe('Texto o TypeNum a buscar (ej. "ISO", "Responsable", "CPE", "65552", "Fill")'),
      category: z
        .enum([
          'sat_attribute',
          'model_type',
          'filter_model',
          'filter_object',
          'rename_mapping',
          'template_symbol',
        ])
        .optional()
        .describe('Filtrar por categoría de regla (opcional)'),
      limit: z.number().int().min(1).max(30).optional().describe('Máximo de resultados (default 15)'),
    },
    async ({ query, category, limit = 15 }) => {
      const ftsQuery = toSafeFtsQuery(query, 'AND');
      if (!ftsQuery) {
        return { content: [{ type: 'text', text: 'Consulta vacía.' }] };
      }

      const conditions = ['rules_fts MATCH ?'];
      const params = [ftsQuery];
      if (category) {
        conditions.push('r.category = ?');
        params.push(category);
      }
      params.push(limit);

      const sql = `
        SELECT r.category, r.code, r.name, r.description, r.metadata_json
        FROM rules_fts
        JOIN structured_rules r ON r.id = rules_fts.rowid
        WHERE ${conditions.join(' AND ')}
        ORDER BY bm25(rules_fts) ASC
        LIMIT ?
      `;

      let rows = db.prepare(sql).all(...params);
      if (rows.length === 0 && query.trim().includes(' ')) {
        const orQuery = toSafeFtsQuery(query, 'OR');
        if (orQuery) {
          params[0] = orQuery;
          rows = db.prepare(sql).all(...params);
        }
      }

      return {
        content: [
          {
            type: 'text',
            text: rows.length
              ? JSON.stringify(rows, null, 2)
              : `No se encontraron reglas técnicas para "${query}".`,
          },
        ],
      };
    }
  );

  return server;
}
