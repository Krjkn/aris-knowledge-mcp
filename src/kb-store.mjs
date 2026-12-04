import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_NODES_PATH =
  process.env.ARIS_KB_NODES || path.resolve(__dirname, '..', 'data', 'aris_knowledge_nodes.json');

export function resolveDefaultCachePath() {
  if (process.env.ARIS_KB_CACHE_DB) return process.env.ARIS_KB_CACHE_DB;
  const base =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
      : path.join(os.homedir(), '.cache');
  return path.join(base, 'aris-kb-mcp', 'aris_kb_cache.db');
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function createSchema(db) {
  db.exec(`
    DROP TABLE IF EXISTS kb_meta;
    DROP TABLE IF EXISTS sections_fts;
    DROP TABLE IF EXISTS nodes_fts;
    DROP TABLE IF EXISTS rules_fts;
    DROP TABLE IF EXISTS edges;
    DROP TABLE IF EXISTS nodes;
    DROP TABLE IF EXISTS sections;
    DROP TABLE IF EXISTS documents;
    DROP TABLE IF EXISTS structured_rules;

    CREATE TABLE kb_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      version TEXT NOT NULL,
      doc_type TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 5,
      page_count INTEGER NOT NULL DEFAULT 0,
      source_file TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE sections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      page_num INTEGER NOT NULL,
      dimension TEXT NOT NULL DEFAULT 'General',
      subdimension TEXT NOT NULL DEFAULT 'General',
      level TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      char_count INTEGER NOT NULL
    );

    CREATE VIRTUAL TABLE sections_fts USING fts5(
      title,
      dimension,
      subdimension,
      level,
      content,
      content='sections',
      content_rowid='id',
      tokenize='unicode61 remove_diacritics 2'
    );

    CREATE TABLE nodes (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      properties_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE VIRTUAL TABLE nodes_fts USING fts5(
      id,
      type,
      name,
      properties_json,
      content='nodes',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );

    CREATE TABLE edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      edge_type TEXT NOT NULL,
      relation TEXT NOT NULL,
      context_dimension TEXT NOT NULL DEFAULT '',
      context_subdimension TEXT NOT NULL DEFAULT '',
      context_level TEXT NOT NULL DEFAULT '',
      page_num INTEGER,
      implicit INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX idx_edges_source ON edges(source_id);
    CREATE INDEX idx_edges_target ON edges(target_id);

    CREATE TABLE structured_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE VIRTUAL TABLE rules_fts USING fts5(
      category,
      code,
      name,
      description,
      metadata_json,
      content='structured_rules',
      content_rowid='id',
      tokenize='unicode61 remove_diacritics 2'
    );
  `);
}

function hydrateFromNodesFile(dbPath, nodesPath, nodesHash) {
  const payload = JSON.parse(fs.readFileSync(nodesPath, 'utf-8'));
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const db = new DatabaseSync(dbPath);
  createSchema(db);

  db.exec('BEGIN');
  try {
    const insertMeta = db.prepare('INSERT INTO kb_meta (key, value) VALUES (?, ?)');
    insertMeta.run('nodes_sha256', nodesHash);
    insertMeta.run('schema_version', payload.schema_version || '1.0.0');
    insertMeta.run('project', payload.project || 'ARIS Knowledge Graph');
    insertMeta.run('hydrated_at', new Date().toISOString());

    const docIdBySlug = new Map();
    const insertDoc = db.prepare(`
      INSERT INTO documents (slug, title, version, doc_type, priority, page_count, source_file, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const d of payload.documents || []) {
      const info = insertDoc.run(
        d.slug,
        d.title,
        d.version,
        d.doc_type,
        d.priority ?? 5,
        d.page_count ?? 0,
        d.source_file || '',
        d.created_at || ''
      );
      docIdBySlug.set(d.slug, Number(info.lastInsertRowid));
    }

    const insertSec = db.prepare(`
      INSERT INTO sections (doc_id, page_num, dimension, subdimension, level, title, content, char_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of payload.sections || []) {
      const docId = docIdBySlug.get(s.doc_slug);
      if (!docId) continue;
      const content = s.content || '';
      insertSec.run(
        docId,
        s.page_num,
        s.dimension || 'General',
        s.subdimension || 'General',
        s.level || '',
        s.title || 'Sección',
        content,
        content.length
      );
    }
    db.exec("INSERT INTO sections_fts(sections_fts) VALUES('rebuild')");

    const insertNode = db.prepare(`
      INSERT INTO nodes (id, type, name, properties_json) VALUES (?, ?, ?, ?)
    `);
    for (const n of payload.nodes || []) {
      insertNode.run(n.id, n.type, n.name, JSON.stringify(n.properties || {}));
    }
    db.exec("INSERT INTO nodes_fts(nodes_fts) VALUES('rebuild')");

    const insertEdge = db.prepare(`
      INSERT INTO edges (source_id, target_id, edge_type, relation, context_dimension, context_subdimension, context_level, page_num, implicit)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const e of payload.edges || []) {
      insertEdge.run(
        e.source_id,
        e.target_id,
        e.edge_type,
        e.relation || '',
        e.context_dimension || '',
        e.context_subdimension || '',
        e.context_level || '',
        e.page_num ?? null,
        e.implicit ? 1 : 0
      );
    }

    const insertRule = db.prepare(`
      INSERT INTO structured_rules (category, code, name, description, metadata_json)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const r of payload.structured_rules || []) {
      insertRule.run(r.category, r.code, r.name, r.description, r.metadata_json || '{}');
    }
    db.exec("INSERT INTO rules_fts(rules_fts) VALUES('rebuild')");

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    db.close();
    throw err;
  }
  db.close();
}

/**
 * Opens the local SQLite FTS5 + Graph cache, automatically hydrating or rebuilding it
 * whenever the single versioned nodes JSON file (`aris_knowledge_nodes.json`) changes.
 */
export function openKnowledgeStore({
  nodesPath = DEFAULT_NODES_PATH,
  cacheDbPath = resolveDefaultCachePath(),
} = {}) {
  if (!fs.existsSync(nodesPath)) {
    throw new Error(`No se encontró el archivo de nodos de conocimiento: ${nodesPath}`);
  }

  const currentHash = sha256File(nodesPath);
  let needsHydration = !fs.existsSync(cacheDbPath);

  if (!needsHydration) {
    try {
      const checkDb = new DatabaseSync(cacheDbPath, { readOnly: true });
      const row = checkDb
        .prepare("SELECT value FROM kb_meta WHERE key = 'nodes_sha256'")
        .get();
      checkDb.close();
      if (!row || row.value !== currentHash) {
        needsHydration = true;
      }
    } catch {
      needsHydration = true;
    }
  }

  if (needsHydration) {
    hydrateFromNodesFile(cacheDbPath, nodesPath, currentHash);
  }

  const db = new DatabaseSync(cacheDbPath, { readOnly: true });
  return {
    db,
    nodesPath,
    cacheDbPath,
    nodesHash: currentHash,
    wasRehydrated: needsHydration,
    close: () => db.close(),
  };
}
