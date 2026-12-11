import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STDIO_SERVER = path.resolve(__dirname, '..', 'src', 'server.mjs');
const HTTP_SERVER = path.resolve(__dirname, '..', 'src', 'http-server.mjs');

async function testStdio() {
  console.log('1) Testing Local STDIO MCP...');
  const transport = new StdioClientTransport({
    command: 'node',
    args: ['--no-warnings', STDIO_SERVER],
  });
  const client = new Client({ name: 'test-stdio', version: '1.0.0' });
  await client.connect(transport);

  const tools = await client.listTools();
  const names = tools.tools.map((t) => t.name);
  console.log('   Tools:', names);
  assert.deepEqual(names, [
    'query_aris_topic',
    'list_documents',
    'list_dimensions',
    'search_aris_docs',
    'get_document_pages',
    'search_graph',
    'trace_aris_relations',
    'search_sat_rules',
  ]);

  const topicRes = (
    await client.callTool({
      name: 'query_aris_topic',
      arguments: { topic: 'operadores', query: 'Exclusivo', limit: 3 },
    })
  ).content[0].text;
  const topicData = JSON.parse(topicRes);
  assert.equal(topicData.topic, 'operadores');
  assert.ok(topicData.hits.length > 0);
  console.log('   query_aris_topic(operadores) OK:', topicData.hits.length, 'hits,', topicRes.length, 'chars');

  const webTopicRes = JSON.parse(
    (await client.callTool({ name: 'query_aris_topic', arguments: { topic: 'aris_web', limit: 2 } })).content[0].text
  );
  assert.ok(webTopicRes.hits.length > 0);
  console.log('   query_aris_topic(aris_web) OK:', webTopicRes.hits.length, 'hits');

  const docs = JSON.parse((await client.callTool({ name: 'list_documents', arguments: {} })).content[0].text);
  assert.equal(docs.documents.length, 3);
  console.log('   list_documents OK:', docs.nodes_sha256, docs.graph_nodes_summary.length, 'node types');

  const dims = JSON.parse((await client.callTool({ name: 'list_dimensions', arguments: {} })).content[0].text);
  assert.ok(dims.length > 5);
  console.log('   list_dimensions OK:', dims.length, 'subdimensions');

  const search = JSON.parse(
    (await client.callTool({ name: 'search_aris_docs', arguments: { query: 'CPEvL participio', limit: 2 } }))
      .content[0].text
  );
  assert.ok(search.length > 0);
  console.log('   search_aris_docs OK: page', search[0].page_num, search[0].doc_slug);

  const page = JSON.parse(
    (await client.callTool({ name: 'get_document_pages', arguments: { doc_slug: 'manual-convenciones-v3', start_page: 85 } }))
      .content[0].text
  );
  assert.equal(page[0].page_num, 85);
  console.log('   get_document_pages OK: level =', page[0].level);

  const graph = JSON.parse(
    (await client.callTool({ name: 'search_graph', arguments: { query: 'Evento', node_type: 'ArisObject', limit: 5 } }))
      .content[0].text
  );
  assert.ok(graph.some((n) => n.id === 'obj:evento'));
  console.log('   search_graph OK: matched', graph.map((g) => g.id));

  const trace = JSON.parse(
    (await client.callTool({ name: 'trace_aris_relations', arguments: { node_name_or_id: 'obj:evento', limit: 10 } }))
      .content[0].text
  );
  assert.ok(trace.outgoing.length > 0 && trace.incoming.length > 0);
  console.log(
    `   trace_aris_relations(obj:evento) OK: ${trace.outgoing.length} outgoing, ${trace.incoming.length} incoming`
  );

  const rules = JSON.parse(
    (await client.callTool({ name: 'search_sat_rules', arguments: { query: 'Normativa', category: 'sat_attribute', limit: 3 } }))
      .content[0].text
  );
  assert.ok(rules.length > 0);
  console.log('   search_sat_rules OK:', rules[0].name);

  await client.close();
}

async function waitForHealth(url, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`HTTP health check timed out: ${url}`);
}

async function testHttp() {
  console.log('2) Testing Network Streamable HTTP MCP...');
  const port = 13339;
  const child = spawn('node', ['--no-warnings', HTTP_SERVER], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const health = await waitForHealth(`http://127.0.0.1:${port}/health`);
    console.log('   /health OK:', health);
    assert.equal(health.status, 'ok');

    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
    const client = new Client({ name: 'test-http', version: '1.0.0' });
    await client.connect(transport);

    const tools = await client.listTools();
    assert.equal(tools.tools.length, 8);

    const trace = JSON.parse(
      (await client.callTool({ name: 'trace_aris_relations', arguments: { node_name_or_id: 'Regla de Negocio N4', limit: 5 } }))
        .content[0].text
    );
    assert.ok(trace.matched_nodes.length > 0);
    console.log(
      `   HTTP trace_aris_relations OK: ${trace.outgoing.length} outgoing, ${trace.incoming.length} incoming`
    );

    await transport.terminateSession?.();
    await client.close();
  } finally {
    child.kill();
  }
}

await testStdio();
await testHttp();
console.log('ALL TESTS PASSED!');
