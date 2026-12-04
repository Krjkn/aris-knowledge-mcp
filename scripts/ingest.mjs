import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { PDFParse } from 'pdf-parse';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(ROOT_DIR, 'docs');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_PATH = path.join(DATA_DIR, 'aris_kb.db');

const DOCUMENTS = [
  {
    slug: 'manual-convenciones-v3',
    filename: 'Manual_Convenciones_V3_0_Jun2014.pdf',
    title: 'Manual de Convenciones de la Meta Arquitectura (Arquitectura Institucional SAT)',
    version: 'V3.0 (Junio 2014) - Filtro SAT AI Consolidemos v4.1',
    doc_type: 'manual_convenciones',
    priority: 10,
  },
  {
    slug: 'guia-rapida-aris-web-2023',
    filename: 'Guia_rapida_consulta_ARISWeb_2023_v3.pdf',
    title: 'Guía Rápida de Navegación en ARIS Web',
    version: 'v3 (Febrero 2023)',
    doc_type: 'guia_usuario',
    priority: 9,
  },
  {
    slug: 'guia-descargar-diagramas-aris-web-2022',
    filename: 'Guia_descargar_diagramas.pdf',
    title: 'Guía para Descargar Diagramas desde ARIS Web',
    version: 'v1 (2022)',
    doc_type: 'guia_usuario',
    priority: 8,
  },
];

function cleanPageText(rawText) {
  return rawText
    .replace(/\r\n/g, '\n')
    .replace(/ARQUITECTURA INSTITUCIONAL DEL SAT\s+V3\.0(?:\s+Página\s+\d+)?/gi, '')
    .replace(/INFORMACIÓN RESERVADA\./gi, '')
    .replace(/Administración General de\s+Evaluación[\s\S]*?Versión\s+\d+/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function detectMetadata(text, state, pageNum, docSlug) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const isToc = docSlug === 'manual-convenciones-v3' && pageNum <= 11;

  if (!isToc) {
    for (const line of lines) {
      if (line.includes('...') || line.includes('\t') || /\s\d+$/.test(line)) continue;
      const dimMatch = line.match(/^DIMENSIÓN DE +([A-ZÁÉÍÓÚÑ ]+?)(?: *[–-] *(.+))?$/i);
      if (dimMatch && line.length < 110) {
        state.dimension = `DIMENSIÓN DE ${dimMatch[1].trim().toUpperCase()}`;
        state.subdimension = dimMatch[2] ? dimMatch[2].trim() : 'General';
        state.level = '';
      }
      const levelMatch = line.match(/^(Nivel +\d+(?: *[-–] *\d+)? +[^.\t]+(?:\([^)]+\))?)$/i);
      if (
        levelMatch &&
        line.length < 95 &&
        !/^(Nivel +\d+ +(?:de|del|que|en|para|se)\b)/i.test(line)
      ) {
        state.level = levelMatch[1].trim();
      }
    }
  } else {
    state.dimension = 'ÍNDICE GENERAL';
    state.subdimension = 'Tabla de Contenido';
    state.level = '';
  }

  const candidateTitle = lines.find(
    (l) =>
      l.length >= 4 &&
      l.length <= 100 &&
      !l.includes('...') &&
      !/^(Objeto|Método|Conexión|Atributos|Modo de Empleo|Definición|NOTA)/i.test(l)
  );

  return {
    dimension: state.dimension,
    subdimension: state.subdimension,
    level: state.level,
    title: candidateTitle || state.level || state.subdimension || 'Sección',
  };
}

function initDatabase(db) {
  db.exec(`
    DROP TABLE IF EXISTS sections_fts;
    DROP TABLE IF EXISTS rules_fts;
    DROP TABLE IF EXISTS sections;
    DROP TABLE IF EXISTS documents;
    DROP TABLE IF EXISTS structured_rules;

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

    CREATE TRIGGER sections_ai AFTER INSERT ON sections BEGIN
      INSERT INTO sections_fts(rowid, title, dimension, subdimension, level, content)
      VALUES (new.id, new.title, new.dimension, new.subdimension, new.level, new.content);
    END;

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

    CREATE TRIGGER rules_ai AFTER INSERT ON structured_rules BEGIN
      INSERT INTO rules_fts(rowid, category, code, name, description, metadata_json)
      VALUES (new.id, new.category, new.code, new.name, new.description, new.metadata_json);
    END;
  `);
}

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  initDatabase(db);

  const insertDoc = db.prepare(`
    INSERT INTO documents (slug, title, version, doc_type, priority, page_count, source_file, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertSection = db.prepare(`
    INSERT INTO sections (doc_id, page_num, dimension, subdimension, level, title, content, char_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const now = new Date().toISOString();
  let totalPages = 0;

  for (const doc of DOCUMENTS) {
    const filePath = path.join(DOCS_DIR, doc.filename);
    if (!fs.existsSync(filePath)) {
      console.error(`Missing PDF: ${filePath}`);
      continue;
    }

    console.log(`Parsing ${doc.filename}...`);
    const buffer = fs.readFileSync(filePath);
    const parser = new PDFParse({ data: buffer });
    const result = await parser.getText();
    await parser.destroy();

    const docInfo = insertDoc.run(
      doc.slug,
      doc.title,
      doc.version,
      doc.doc_type,
      doc.priority,
      result.total,
      doc.filename,
      now
    );
    const docId = Number(docInfo.lastInsertRowid);

    const state = {
      dimension: doc.doc_type === 'guia_usuario' ? 'ARIS WEB' : 'General',
      subdimension: doc.doc_type === 'guia_usuario' ? 'Operación y Consulta' : 'General',
      level: '',
    };

    db.exec('BEGIN');
    try {
      for (const page of result.pages) {
        const cleaned = cleanPageText(page.text || '');
        if (!cleaned) continue;

        const meta = detectMetadata(cleaned, state, page.num, doc.slug);
        insertSection.run(
          docId,
          page.num,
          meta.dimension,
          meta.subdimension,
          meta.level,
          meta.title,
          cleaned,
          cleaned.length
        );
        totalPages++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    console.log(`  Indexed ${result.total} pages for ${doc.slug}`);
  }

  console.log(`Done! Total indexed pages: ${totalPages} -> ${DB_PATH}`);
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
