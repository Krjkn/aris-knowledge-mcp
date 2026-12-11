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

function toJsonText(data, compact = true) {
  return compact ? JSON.stringify(data) : JSON.stringify(data, null, 2);
}

function trimExcerpt(text, maxChars = 320) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 1)}…`;
}

function compactObject(obj, maxStrLen = 140) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined || v === '') continue;
    if (typeof v === 'string') {
      out[k] = v.length > maxStrLen ? `${v.slice(0, maxStrLen - 1)}…` : v;
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 8);
    } else {
      out[k] = v;
    }
  }
  return out;
}

const TOPIC_CATALOG = {
  simbologia: {
    desc: 'Símbolos y objetos por nivel (Cadena del Valor N0-N2, CPE N3, CPEvL N4, DAF)',
    doc_slug: 'manual-convenciones-v3',
    page_ranges: [[21, 45]],
    default_query: 'Función Evento Interfaz Riesgo Puesto',
    node_types: ['ArisObject', 'ModelType'],
  },
  validaciones: {
    desc: 'Reglas de método, cardinalidad 1-1, inicio/fin y restricciones de modelado',
    doc_slug: 'manual-convenciones-v3',
    page_ranges: [[85, 98]],
    default_query: 'reglas modelado relación entrada salida operador',
  },
  nomenclatura: {
    desc: 'Convenciones de nombre (infinitivo, participio) y numeración jerárquica 99.0-99.99.99.99.99',
    doc_slug: 'manual-convenciones-v3',
    page_ranges: [[21, 38], [85, 87]],
    default_query: 'verbo infinitivo participio numeración nombre',
  },
  conexiones: {
    desc: 'Matriz de conexiones válidas (CAN_CONNECT) y relaciones implícitas en carriles',
    doc_slug: 'manual-convenciones-v3',
    page_ranges: [[32, 33], [42, 43]],
    default_query: 'Conexiones Objeto Origen Relación Destino',
  },
  interfaces: {
    desc: 'Interfaces de proceso síncronas, asíncronas, tipo II, inactivas y genéricas',
    doc_slug: 'manual-convenciones-v3',
    page_ranges: [[29, 31], [36, 39], [92, 98]],
    default_query: 'Interfaz Síncrona Asíncrona Inactiva Genérica',
  },
  operadores: {
    desc: 'Operadores lógicos Regla Y, Regla O y Regla O Exclusivo',
    doc_slug: 'manual-convenciones-v3',
    page_ranges: [[88, 92]],
    default_query: 'Operador Regla Exclusivo Evento Función',
  },
  niveles: {
    desc: 'Estructura jerárquica N0-N4, dimensiones y subdimensiones',
    doc_slug: 'manual-convenciones-v3',
    page_ranges: [[18, 26], [85, 86]],
    default_query: 'Nivel Macroproceso Proceso Subproceso Actividad Tarea',
    node_types: ['Dimension', 'Subdimension', 'Level'],
  },
  atributos_sat: {
    desc: 'Atributos personalizados SAT AI y de simulación en filtro (.amc)',
    doc_slug: 'manual-convenciones-v3',
    page_ranges: [[27, 30], [36, 41]],
    default_query: 'Atributos SAT AI Simulación',
    rule_categories: ['sat_attribute', 'rename_mapping'],
  },
  estilos_act: {
    desc: 'Estilos visuales, colores, bordes y SymbolNum de plantilla (.act)',
    doc_slug: 'manual-convenciones-v3',
    page_ranges: [[85, 92]],
    default_query: 'SymbolNum Fill Border',
    rule_categories: ['template_symbol'],
    node_types: ['SymbolStyle'],
  },
  aris_web: {
    desc: 'Consulta y descarga de diagramas en ARIS Web (guías rápidas)',
    doc_slugs: ['guia-rapida-aris-web-2023', 'guia-descargar-diagramas-aris-web-2022'],
    page_ranges: [[1, 30]],
    default_query: 'ARIS Web diagrama descargar consulta',
  },
};

export function createArisMcpServer(store) {
  const { db, nodesHash, nodesPath } = store;

  const server = new McpServer({
    name: 'aris-sat-knowledge-base',
    version: '1.2.0',
  });

  server.tool(
    'query_aris_topic',
    'Consulta rápida por tema (estilo ui-ux-pro-max): acota la búsqueda a páginas, reglas y nodos del tema sin recorrer todo el árbol, minimizando tokens.',
    {
      topic: z
        .enum([
          'simbologia',
          'validaciones',
          'nomenclatura',
          'conexiones',
          'interfaces',
          'operadores',
          'niveles',
          'atributos_sat',
          'estilos_act',
          'aris_web',
        ])
        .describe('Tema específico a consultar'),
      query: z
        .string()
        .optional()
        .describe('Términos opcionales para afinar dentro del tema (ej. "Riesgo", "Síncrona", "participio")'),
      level: z
        .string()
        .optional()
        .describe('Filtro opcional por nivel (ej. "Nivel 3", "Nivel 4", "Nivel 1")'),
      limit: z.number().int().min(1).max(12).optional().describe('Máximo de extractos (default 5)'),
      compact: z.boolean().optional().describe('Respuesta compacta sin campos repetidos ni espacios extra (default true)'),
    },
    async ({ topic, query, level, limit = 5, compact = true }) => {
      const cfg = TOPIC_CATALOG[topic];
      const searchTerms = (query || cfg.default_query || '').trim();
      const ftsOr = toSafeFtsQuery(searchTerms, 'OR');

      const docSlugs = cfg.doc_slugs || [cfg.doc_slug];
      const docPlaceholders = docSlugs.map(() => '?').join(',');
      const rangeClauses = cfg.page_ranges.map(() => '(s.page_num BETWEEN ? AND ?)').join(' OR ');
      const rangeParams = cfg.page_ranges.flat();

      const baseConditions = [`d.slug IN (${docPlaceholders})`, `(${rangeClauses})`];
      const baseParams = [...docSlugs, ...rangeParams];

      if (level) {
        baseConditions.push('UPPER(s.level) LIKE ?');
        baseParams.push(`%${level.toUpperCase()}%`);
      }

      let sections = [];
      if (ftsOr) {
        const ftsSql = `
          SELECT s.page_num, s.level, s.title, s.content, bm25(sections_fts, 3.0, 2.0, 2.0, 1.5, 1.0) AS score
          FROM sections_fts
          JOIN sections s ON s.id = sections_fts.rowid
          JOIN documents d ON d.id = s.doc_id
          WHERE sections_fts MATCH ? AND ${baseConditions.join(' AND ')}
          ORDER BY score ASC, s.page_num ASC
          LIMIT ?
        `;
        sections = db.prepare(ftsSql).all(ftsOr, ...baseParams, limit);
      }

      if (sections.length === 0) {
        const fallbackSql = `
          SELECT s.page_num, s.level, s.title, s.content
          FROM sections s
          JOIN documents d ON d.id = s.doc_id
          WHERE ${baseConditions.join(' AND ')}
          ORDER BY s.page_num ASC
          LIMIT ?
        `;
        sections = db.prepare(fallbackSql).all(...baseParams, limit);
      }

      const hits = sections.map((s) => ({
        p: s.page_num,
        lvl: s.level || undefined,
        t: s.title,
        txt: trimExcerpt(s.content, compact ? 360 : 900),
      }));

      const payload = {
        topic,
        docs: docSlugs,
        hits,
      };

      if (cfg.rule_categories?.length) {
        const catPlaceholders = cfg.rule_categories.map(() => '?').join(',');
        const ruleFts = toSafeFtsQuery(query || cfg.default_query, 'OR');
        if (ruleFts) {
          const rules = db
            .prepare(
              `SELECT r.category, r.code, r.name, r.description
               FROM rules_fts
               JOIN structured_rules r ON r.id = rules_fts.rowid
               WHERE rules_fts MATCH ? AND r.category IN (${catPlaceholders})
               ORDER BY bm25(rules_fts) ASC
               LIMIT ?`
            )
            .all(ruleFts, ...cfg.rule_categories, Math.min(limit, 6));
          if (rules.length) {
            payload.rules = rules.map((r) => ({
              cat: r.category,
              code: r.code,
              name: r.name,
              desc: trimExcerpt(r.description, compact ? 160 : 400),
            }));
          }
        }
      }

      if (cfg.node_types?.length) {
        const typePlaceholders = cfg.node_types.map(() => '?').join(',');
        const nodeFts = toSafeFtsQuery(query || cfg.default_query, 'OR');
        if (nodeFts) {
          const nodes = db
            .prepare(
              `SELECT n.id, n.type, n.name
               FROM nodes_fts
               JOIN nodes n ON n.rowid = nodes_fts.rowid
               WHERE nodes_fts MATCH ? AND n.type IN (${typePlaceholders})
               ORDER BY bm25(nodes_fts) ASC
               LIMIT ?`
            )
            .all(nodeFts, ...cfg.node_types, Math.min(limit, 6));
          if (nodes.length) {
            payload.nodes = nodes;
          }
        }
      }

      return {
        content: [{ type: 'text', text: toJsonText(payload, compact) }],
      };
    }
  );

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
            text: toJsonText(
              {
                source_file: nodesPath,
                nodes_sha256: nodesHash.slice(0, 12),
                documents: docs,
                graph_nodes_summary: nodeCounts,
                graph_edges_summary: edgeCounts,
                structured_rules_summary: ruleCounts,
              },
              true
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
        content: [{ type: 'text', text: toJsonText(rows, true) }],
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
      limit: z.number().int().min(1).max(15).optional().describe('Máximo de resultados (default 5)'),
      compact: z.boolean().optional().describe('Modo compacto (default true): omite metadatos repetidos'),
    },
    async ({ query, doc_slug, dimension, limit = 5, compact = true }) => {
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

      const snippetTokens = compact ? 18 : 32;
      const selectCols = compact
        ? `d.slug AS doc_slug,
           s.page_num,
           s.level,
           s.title AS section_title,
           snippet(sections_fts, 4, '>>>', '<<<', ' ... ', ${snippetTokens}) AS snippet,
           ROUND(bm25(sections_fts, 3.0, 2.0, 2.0, 1.5, 1.0), 3) AS score`
        : `d.slug AS doc_slug,
           d.title AS doc_title,
           d.version AS doc_version,
           d.priority AS doc_priority,
           s.page_num,
           s.dimension,
           s.subdimension,
           s.level,
           s.title AS section_title,
           snippet(sections_fts, 4, '>>>', '<<<', ' ... ', ${snippetTokens}) AS snippet,
           bm25(sections_fts, 3.0, 2.0, 2.0, 1.5, 1.0) AS score`;

      const sql = `
        SELECT ${selectCols}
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
              ? toJsonText(rows, compact)
              : `No se encontraron coincidencias para "${query}". Prueba con términos más generales.`,
          },
        ],
      };
    }
  );

  server.tool(
    'get_document_pages',
    'Obtiene el texto completo de una página o rango corto de páginas (máximo 3) para consultar tablas íntegras.',
    {
      doc_slug: z.string().describe('Slug del documento (ej. "manual-convenciones-v3")'),
      start_page: z.number().int().min(1).describe('Página inicial'),
      end_page: z.number().int().min(1).optional().describe('Página final (máximo start_page + 2; por defecto sólo 1 página)'),
      compact: z.boolean().optional().describe('Modo compacto (default true): omite metadatos repetidos'),
    },
    async ({ doc_slug, start_page, end_page, compact = true }) => {
      const effectiveEnd = Math.min(end_page ?? start_page, start_page + 2);
      const selectCols = compact
        ? 's.page_num, s.level, s.title, s.content'
        : 'd.title AS doc_title, d.version, s.page_num, s.dimension, s.subdimension, s.level, s.title, s.content';

      const rows = db
        .prepare(
          `SELECT ${selectCols}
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
              ? toJsonText(rows, compact)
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
      limit: z.number().int().min(1).max(25).optional().describe('Máximo de resultados (default 8)'),
      compact: z.boolean().optional().describe('Modo compacto (default true): recorta propiedades extensas'),
    },
    async ({ query, node_type, limit = 8, compact = true }) => {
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

      const parsed = rows.map((r) => {
        const rawProps = JSON.parse(r.properties_json || '{}');
        return {
          id: r.id,
          type: r.type,
          name: r.name,
          properties: compact ? compactObject(rawProps, 120) : rawProps,
        };
      });

      return {
        content: [
          {
            type: 'text',
            text: parsed.length
              ? toJsonText(parsed, compact)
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
      level: z
        .string()
        .optional()
        .describe('Filtrar relaciones por nivel (ej. "Nivel 3", "Nivel 4")'),
      limit: z.number().int().min(1).max(40).optional().describe('Máximo de relaciones por dirección (default 15)'),
      compact: z.boolean().optional().describe('Modo compacto (default true): omite campos redundantes'),
    },
    async ({ node_name_or_id, direction = 'both', level, limit = 15, compact = true }) => {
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
               LIMIT 2`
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
      const levelFilter = level ? ' AND UPPER(e.context_level) LIKE ?' : '';
      const levelParam = level ? [`%${level.toUpperCase()}%`] : [];

      const result = {
        matched_nodes: targetNodes.map((n) => ({ id: n.id, type: n.type, name: n.name })),
        outgoing: [],
        incoming: [],
      };

      const edgeCols = compact
        ? `src.name AS src, e.relation AS rel, dst.name AS dst, e.context_level AS lvl, e.page_num AS p`
        : `e.source_id, src.name AS source_name, e.edge_type, e.relation,
           e.target_id, dst.name AS target_name, e.context_level, e.context_subdimension, e.page_num, e.implicit`;

      if (direction === 'both' || direction === 'outgoing') {
        result.outgoing = db
          .prepare(
            `SELECT ${edgeCols}
             FROM edges e
             JOIN nodes src ON src.id = e.source_id
             JOIN nodes dst ON dst.id = e.target_id
             WHERE e.source_id IN (${placeholders})${levelFilter}
             ORDER BY e.page_num ASC, e.id ASC
             LIMIT ?`
          )
          .all(...ids, ...levelParam, limit);
      }

      if (direction === 'both' || direction === 'incoming') {
        result.incoming = db
          .prepare(
            `SELECT ${edgeCols}
             FROM edges e
             JOIN nodes src ON src.id = e.source_id
             JOIN nodes dst ON dst.id = e.target_id
             WHERE e.target_id IN (${placeholders})${levelFilter}
             ORDER BY e.page_num ASC, e.id ASC
             LIMIT ?`
          )
          .all(...ids, ...levelParam, limit);
      }

      return {
        content: [{ type: 'text', text: toJsonText(result, compact) }],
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
      limit: z.number().int().min(1).max(25).optional().describe('Máximo de resultados (default 8)'),
      compact: z.boolean().optional().describe('Modo compacto (default true): recorta descripción y omite metadata_json extenso'),
    },
    async ({ query, category, limit = 8, compact = true }) => {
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

      const output = compact
        ? rows.map((r) => ({
            cat: r.category,
            code: r.code,
            name: r.name,
            desc: trimExcerpt(r.description, 180),
          }))
        : rows;

      return {
        content: [
          {
            type: 'text',
            text: output.length
              ? toJsonText(output, compact)
              : `No se encontraron reglas técnicas para "${query}".`,
          },
        ],
      };
    }
  );

  return server;
}
