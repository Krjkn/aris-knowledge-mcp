#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { openKnowledgeStore } from './kb-store.mjs';
import { createArisMcpServer } from './mcp-core.mjs';

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 3333);
const API_KEY = process.env.ARIS_KB_API_KEY || '';

const store = openKnowledgeStore();
const streamableSessions = new Map();
const sseSessions = new Map();

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj, null, 2));
}

function checkAuth(req, res) {
  if (!API_KEY) return true;
  const auth = req.headers.authorization || '';
  const xKey = req.headers['x-api-key'] || '';
  if (auth === `Bearer ${API_KEY}` || xKey === API_KEY) {
    return true;
  }
  sendJson(res, 401, { error: 'Unauthorized: invalid or missing API key' });
  return false;
}

const httpServer = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    // CORS headers for internal web/IDE clients
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, Mcp-Session-Id');
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (url.pathname === '/health' && req.method === 'GET') {
      const docs = store.db.prepare('SELECT COUNT(*) AS c FROM documents').get().c;
      const sections = store.db.prepare('SELECT COUNT(*) AS c FROM sections').get().c;
      const nodes = store.db.prepare('SELECT COUNT(*) AS c FROM nodes').get().c;
      const edges = store.db.prepare('SELECT COUNT(*) AS c FROM edges').get().c;
      sendJson(res, 200, {
        status: 'ok',
        service: 'aris-sat-knowledge-base',
        nodes_sha256: store.nodesHash.slice(0, 12),
        counts: { documents: docs, sections, nodes, edges },
        active_sessions: {
          streamable_http: streamableSessions.size,
          legacy_sse: sseSessions.size,
        },
      });
      return;
    }

    if (!checkAuth(req, res)) return;

    // Streamable HTTP endpoint (Modern MCP standard: /mcp)
    if (url.pathname === '/mcp') {
      const sessionIdHeader = req.headers['mcp-session-id'];
      const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;

      if (req.method === 'POST') {
        const body = await readJsonBody(req);

        if (sessionId && streamableSessions.has(sessionId)) {
          const session = streamableSessions.get(sessionId);
          await session.transport.handleRequest(req, res, body);
          return;
        }

        if (!sessionId && isInitializeRequest(body)) {
          const server = createArisMcpServer(store);
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (newSid) => {
              streamableSessions.set(newSid, { transport, server });
            },
            onsessionclosed: (closedSid) => {
              streamableSessions.delete(closedSid);
            },
          });

          transport.onclose = () => {
            if (transport.sessionId) {
              streamableSessions.delete(transport.sessionId);
            }
          };

          await server.connect(transport);
          await transport.handleRequest(req, res, body);
          return;
        }

        sendJson(res, 400, {
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Bad Request: missing or unknown Mcp-Session-Id' },
          id: null,
        });
        return;
      }

      if (req.method === 'GET' || req.method === 'DELETE') {
        if (!sessionId || !streamableSessions.has(sessionId)) {
          sendJson(res, 400, { error: 'Invalid or missing Mcp-Session-Id' });
          return;
        }
        const session = streamableSessions.get(sessionId);
        await session.transport.handleRequest(req, res);
        return;
      }
    }

    // Legacy SSE transport fallback (/sse + /messages)
    if (url.pathname === '/sse' && req.method === 'GET') {
      const server = createArisMcpServer(store);
      const transport = new SSEServerTransport('/messages', res);
      sseSessions.set(transport.sessionId, { transport, server });
      res.on('close', () => {
        sseSessions.delete(transport.sessionId);
      });
      await server.connect(transport);
      return;
    }

    if (url.pathname === '/messages' && req.method === 'POST') {
      const sid = url.searchParams.get('sessionId');
      if (!sid || !sseSessions.has(sid)) {
        sendJson(res, 404, { error: 'SSE session not found' });
        return;
      }
      const body = await readJsonBody(req);
      const session = sseSessions.get(sid);
      await session.transport.handlePostMessage(req, res, body);
      return;
    }

    sendJson(res, 404, {
      error: 'Not found',
      endpoints: ['/health', '/mcp (Streamable HTTP)', '/sse (Legacy SSE)'],
    });
  } catch (err) {
    console.error('[HTTP MCP Error]', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err?.message || 'Internal Server Error' });
    }
  }
});

httpServer.listen(PORT, HOST, () => {
  console.log(
    `ARIS/SAT Knowledge Base MCP HTTP Server running on http://${HOST}:${PORT} (Streamable HTTP: /mcp | Legacy SSE: /sse | Health: /health | Hash: ${store.nodesHash.slice(0, 12)})`
  );
});

process.on('SIGINT', () => {
  httpServer.close(() => {
    store.close();
    process.exit(0);
  });
});
