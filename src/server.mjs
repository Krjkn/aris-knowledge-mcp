#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { openKnowledgeStore } from './kb-store.mjs';
import { createArisMcpServer } from './mcp-core.mjs';

const args = process.argv.slice(2);

const store = openKnowledgeStore();

if (args.includes('--check') || args.includes('--stats')) {
  const docs = store.db
    .prepare('SELECT slug, version, page_count FROM documents ORDER BY priority DESC')
    .all();
  const counts = {
    nodes: store.db.prepare('SELECT COUNT(*) AS c FROM nodes').get().c,
    edges: store.db.prepare('SELECT COUNT(*) AS c FROM edges').get().c,
    rules: store.db.prepare('SELECT COUNT(*) AS c FROM structured_rules').get().c,
  };
  console.log(
    JSON.stringify(
      {
        status: 'ok',
        mode: 'local-stdio',
        nodes_file: store.nodesPath,
        nodes_sha256: store.nodesHash.slice(0, 12),
        cache_db: store.cacheDbPath,
        rehydrated: store.wasRehydrated,
        documents: docs,
        counts,
      },
      null,
      2
    )
  );
  store.close();
  process.exit(0);
}

const server = createArisMcpServer(store);
const transport = new StdioServerTransport();
await server.connect(transport);
