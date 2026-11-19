import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ErrorCode,
  McpError
} from '@modelcontextprotocol/sdk/types.js';
import express from 'express';
import dotenv from 'dotenv';
import { z } from 'zod';

import { 
  addNode, 
  removeNode, 
  addLink, 
  removeLink, 
  findRelated 
} from './lib/graph.js';
import { 
  readIndexJson, 
  readMarkdownFile, 
  writeMarkdownFile, 
  deleteMarkdownFile, 
  backupEntireContext, 
  restoreFile, 
  backupFile,
  ensureNamespaceDir
} from './lib/fileStore.js';
import { searchContext } from './lib/search.js';
import { validateContext } from './lib/validator.js';
import { logAccess, getAccessLog, purgeOldLogs } from './lib/logger.js';

dotenv.config();

const app = express();
app.use(express.json({ limit: '5mb' }));

// Basic security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});

const port = parseInt(process.env.PORT || '3031', 10);
const API_KEY = process.env.API_KEY || process.env.MCP_API_KEY;

// ----------------------------------------------------
// Authentication Middleware
// ----------------------------------------------------
function authenticateMcpRequest(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!API_KEY) {
    return next();
  }

  const authHeader = req.headers['authorization'];
  let bearerToken: string | undefined;
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    bearerToken = authHeader.substring(7).trim();
  }

  const apiKeyHeader = (req.headers['x-api-key'] || req.headers['api-key']) as string | undefined;
  const queryApiKey = req.query.apiKey as string | undefined;

  const providedToken = apiKeyHeader || bearerToken || queryApiKey;

  if (!providedToken || providedToken !== API_KEY) {
    console.warn(`[Security] Unauthorized access attempt to ${req.originalUrl} from ${req.ip || 'unknown'}`);
    return res.status(401).json({
      jsonrpc: '2.0',
      error: {
        code: -32001,
        message: 'Unauthorized: Missing or invalid API key',
      },
      id: null,
    });
  }

  next();
}

app.use('/mcp', authenticateMcpRequest);

// ----------------------------------------------------
// 0. MCP Server factory (stateless: new instance per request)
// ----------------------------------------------------

function createMcpServer() {
  const server = new Server(
    {
      name: 'personal-context-mcp',
      version: '1.0.0',
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    }
  );

  registerHandlers(server);
  return server;
}

function registerHandlers(server: Server) {
// ----------------------------------------------------
// 1. Resources Definition
// ----------------------------------------------------

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  try {
    const data = await readIndexJson('personal');
    const resources = data.nodes.map(n => ({
      uri: `context://personal/${n.id}`,
      name: `${n.id} context`,
      mimeType: 'text/markdown',
      description: `Markdown content for node ${n.id}`
    }));
    
    // Also include the graph itself as a resource
    resources.push({
      uri: 'context://personal/graph',
      name: 'personal context graph index',
      mimeType: 'application/json',
      description: 'Raw index.json for personal context'
    });

    return { resources };
  } catch (err: any) {
    // If personal namespace not initialized yet, return empty list
    return { resources: [] };
  }
});

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const uri = request.params.uri;
  if (!uri.startsWith('context://')) {
    throw new McpError(ErrorCode.InvalidRequest, `Unsupported URI scheme: ${uri}`);
  }

  const pathPart = uri.substring('context://'.length);
  const parts = pathPart.split('/').filter(Boolean);

  let contextName = 'personal';
  let target = '';

  if (parts.length === 1) {
    const name = parts[0];
    if (name === 'graph') {
      contextName = 'personal';
      target = 'graph';
    } else {
      contextName = 'personal';
      target = name;
    }
  } else if (parts.length === 2) {
    contextName = parts[0];
    target = parts[1];
  } else {
    throw new McpError(ErrorCode.InvalidRequest, `Invalid resource path: ${uri}`);
  }

  try {
    if (target === 'graph') {
      const data = await readIndexJson(contextName);
      await logAccess('read_resource', 'read', `graph:${contextName}`);
      return {
        contents: [{
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(data, null, 2)
        }]
      };
    } else {
      const data = await readIndexJson(contextName);
      const node = data.nodes.find(n => n.id === target);
      if (!node) {
        throw new McpError(ErrorCode.InvalidRequest, `Node '${target}' not found in context '${contextName}'`);
      }
      const content = await readMarkdownFile(contextName, node.file);
      await logAccess('read_resource', 'read', target);
      return {
        contents: [{
          uri,
          mimeType: 'text/markdown',
          text: content
        }]
      };
    }
  } catch (err: any) {
    throw new McpError(ErrorCode.InternalError, `Failed to read resource: ${err.message}`);
  }
});

// ----------------------------------------------------
// 2. Tools Definitions & Call Handlers
// ----------------------------------------------------

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'get_context_nodes',
        description: 'Mendapatkan daftar semua node dan relasi dalam graph untuk context namespace tertentu.',
        inputSchema: {
          type: 'object',
          properties: {
            context: { type: 'string', description: 'Context namespace (default: "personal")' }
          }
        }
      },
      {
        name: 'read_context_file',
        description: 'Membaca konten file markdown untuk node id tertentu.',
        inputSchema: {
          type: 'object',
          properties: {
            node_id: { type: 'string', description: 'ID unik dari node yang ingin dibaca' },
            context: { type: 'string', description: 'Context namespace (default: "personal")' }
          },
          required: ['node_id']
        }
      },
      {
        name: 'search_context',
        description: 'Melakukan fuzzy search lintas file markdown dan metadata menggunakan Fuse.js.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Kata kunci pencarian fuzzy' },
            limit: { type: 'number', description: 'Limit hasil pencarian (default: 10)' },
            context: { type: 'string', description: 'Context namespace (default: "personal")' }
          },
          required: ['query']
        }
      },
      {
        name: 'get_related_nodes',
        description: 'Mendapatkan sub-graph dari node tertentu berdasarkan traversal tingkat kedalaman (depth).',
        inputSchema: {
          type: 'object',
          properties: {
            node_id: { type: 'string', description: 'Node ID awal traversal' },
            depth: { type: 'number', description: 'Kedalaman traversal relasi (default: 1)' },
            context: { type: 'string', description: 'Context namespace (default: "personal")' }
          },
          required: ['node_id']
        }
      },
      {
        name: 'create_context_node',
        description: 'Membuat node context baru beserta file markdown-nya dan meregistrasikan ke index.json.',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'ID unik node baru' },
            type: { 
              type: 'string', 
              enum: ['identity', 'hardware', 'infrastructure', 'project', 'preference', 'credential-pointer'], 
              description: 'Tipe kategori node' 
            },
            content: { type: 'string', description: 'Isi konten file markdown awal' },
            tags: { 
              type: 'array', 
              items: { type: 'string' }, 
              description: 'Daftar tag metadata' 
            },
            context: { type: 'string', description: 'Context namespace (default: "personal")' }
          },
          required: ['id', 'type', 'content']
        }
      },
      {
        name: 'update_context_file',
        description: 'Mengupdate isi file markdown dari node yang sudah ada (dengan backup otomatis & safety rollback).',
        inputSchema: {
          type: 'object',
          properties: {
            node_id: { type: 'string', description: 'Node ID yang ingin diubah' },
            content: { type: 'string', description: 'Konten markdown baru' },
            mode: { 
              type: 'string', 
              enum: ['overwrite', 'append'], 
              description: 'Mode edit: overwrite (tulis ulang semua) atau append (tambahkan di baris akhir)' 
            },
            context: { type: 'string', description: 'Context namespace (default: "personal")' }
          },
          required: ['node_id', 'content', 'mode']
        }
      },
      {
        name: 'delete_context_node',
        description: 'Menghapus node context dari index.json beserta relasinya, dan memindahkan file .md ke .backup/.',
        inputSchema: {
          type: 'object',
          properties: {
            node_id: { type: 'string', description: 'Node ID yang ingin dihapus' },
            context: { type: 'string', description: 'Context namespace (default: "personal")' }
          },
          required: ['node_id']
        }
      },
      {
        name: 'add_context_relation',
        description: 'Menambahkan relasi (link) antar node context di index.json.',
        inputSchema: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'Node ID sumber' },
            target: { type: 'string', description: 'Node ID tujuan' },
            relation: { type: 'string', description: 'Deskripsi relasi (misalnya: "owns", "manages")' },
            context: { type: 'string', description: 'Context namespace (default: "personal")' }
          },
          required: ['source', 'target', 'relation']
        }
      },
      {
        name: 'remove_context_relation',
        description: 'Menghapus relasi (link) antar node context di index.json.',
        inputSchema: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'Node ID sumber' },
            target: { type: 'string', description: 'Node ID tujuan' },
            context: { type: 'string', description: 'Context namespace (default: "personal")' }
          },
          required: ['source', 'target']
        }
      },
      {
        name: 'validate_context',
        description: 'Memeriksa integritas graph & file: schema, orphan nodes, broken links, dan file hilang.',
        inputSchema: {
          type: 'object',
          properties: {
            context: { type: 'string', description: 'Context namespace (default: "personal")' }
          }
        }
      },
      {
        name: 'backup_context',
        description: 'Membuat backup lengkap dari seluruh file markdown dan index.json ke direktori .backup/ dengan timestamp.',
        inputSchema: {
          type: 'object',
          properties: {
            context: { type: 'string', description: 'Context namespace (default: "personal")' }
          }
        }
      },
      {
        name: 'get_access_log',
        description: 'Membaca log aktivitas akses (audit logs) dari sistem MCP.',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'number', description: 'Limit log entries teratas (default: 100)' }
          }
        }
      }
    ]
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  
  try {
    switch (name) {
      case 'get_context_nodes': {
        const parsed = z.object({
          context: z.string().optional().default('personal')
        }).parse(args);
        
        await ensureNamespaceDir(parsed.context);
        const data = await readIndexJson(parsed.context);
        await logAccess('get_context_nodes', 'read', null);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      }

      case 'read_context_file': {
        const parsed = z.object({
          node_id: z.string(),
          context: z.string().optional().default('personal')
        }).parse(args);

        const data = await readIndexJson(parsed.context);
        const node = data.nodes.find(n => n.id === parsed.node_id);
        if (!node) {
          throw new McpError(ErrorCode.InvalidParams, `Node ID '${parsed.node_id}' tidak ditemukan di context '${parsed.context}'`);
        }

        const content = await readMarkdownFile(parsed.context, node.file);
        await logAccess('read_context_file', 'read', parsed.node_id);
        return { content: [{ type: 'text', text: content }] };
      }

      case 'search_context': {
        const parsed = z.object({
          query: z.string(),
          limit: z.number().optional().default(10),
          context: z.string().optional().default('personal')
        }).parse(args);

        const results = await searchContext(parsed.context, parsed.query, parsed.limit);
        await logAccess('search_context', 'read', null);
        return { content: [{ type: 'text', text: JSON.stringify(results, null, 2) }] };
      }

      case 'get_related_nodes': {
        const parsed = z.object({
          node_id: z.string(),
          depth: z.number().optional().default(1),
          context: z.string().optional().default('personal')
        }).parse(args);

        const subGraph = await findRelated(parsed.context, parsed.node_id, parsed.depth);
        await logAccess('get_related_nodes', 'read', parsed.node_id);
        return { content: [{ type: 'text', text: JSON.stringify(subGraph, null, 2) }] };
      }

      case 'create_context_node': {
        const parsed = z.object({
          id: z.string(),
          type: z.enum(['identity', 'hardware', 'infrastructure', 'project', 'preference', 'credential-pointer']),
          content: z.string(),
          tags: z.array(z.string()).optional().default([]),
          context: z.string().optional().default('personal')
        }).parse(args);

        const filename = `${parsed.id}.md`;
        
        // Write the markdown file (this will trigger fileStore's inner check and create namespaces)
        await writeMarkdownFile(parsed.context, filename, parsed.content, parsed.id);
        
        // Register node in index.json
        await addNode(parsed.context, {
          id: parsed.id,
          file: filename,
          type: parsed.type,
          tags: parsed.tags
        });

        await logAccess('create_context_node', 'write', parsed.id);
        return { content: [{ type: 'text', text: `Node '${parsed.id}' berhasil dibuat dan diregistrasikan.` }] };
      }

      case 'update_context_file': {
        const parsed = z.object({
          node_id: z.string(),
          content: z.string(),
          mode: z.enum(['overwrite', 'append']),
          context: z.string().optional().default('personal')
        }).parse(args);

        const data = await readIndexJson(parsed.context);
        const node = data.nodes.find(n => n.id === parsed.node_id);
        if (!node) {
          throw new McpError(ErrorCode.InvalidParams, `Node ID '${parsed.node_id}' tidak ditemukan.`);
        }

        // Backup existing file
        const backupPath = await backupFile(parsed.context, node.file, parsed.node_id);
        
        let newContent = '';
        if (parsed.mode === 'append') {
          const oldContent = await readMarkdownFile(parsed.context, node.file);
          newContent = oldContent + '\n' + parsed.content;
        } else {
          newContent = parsed.content;
        }

        // Write content
        await writeMarkdownFile(parsed.context, node.file, newContent, parsed.node_id);

        // Validation test
        const validation = await validateContext(parsed.context);
        if (!validation.valid) {
          // Rollback file store
          if (backupPath) {
            await restoreFile(backupPath, parsed.context, node.file);
          }
          throw new McpError(ErrorCode.InternalError, `Update dibatalkan: Validasi gagal setelah update. Error: ${validation.errors.join('; ')}`);
        }

        await logAccess('update_context_file', 'write', parsed.node_id);
        return { content: [{ type: 'text', text: `Node '${parsed.node_id}' berhasil diupdate.` }] };
      }

      case 'delete_context_node': {
        const parsed = z.object({
          node_id: z.string(),
          context: z.string().optional().default('personal')
        }).parse(args);

        const data = await readIndexJson(parsed.context);
        const node = data.nodes.find(n => n.id === parsed.node_id);
        if (!node) {
          throw new McpError(ErrorCode.InvalidParams, `Node ID '${parsed.node_id}' tidak ditemukan.`);
        }

        // Delete Markdown File (fileStore will auto-backup first)
        await deleteMarkdownFile(parsed.context, node.file, parsed.node_id);
        
        // Remove from index.json node & link entries
        await removeNode(parsed.context, parsed.node_id);

        await logAccess('delete_context_node', 'delete', parsed.node_id);
        return { content: [{ type: 'text', text: `Node '${parsed.node_id}' berhasil dihapus.` }] };
      }

      case 'add_context_relation': {
        const parsed = z.object({
          source: z.string(),
          target: z.string(),
          relation: z.string(),
          context: z.string().optional().default('personal')
        }).parse(args);

        // Verify source and target exist
        const data = await readIndexJson(parsed.context);
        const nodeIds = new Set(data.nodes.map(n => n.id));
        if (!nodeIds.has(parsed.source)) {
          throw new McpError(ErrorCode.InvalidParams, `Source node '${parsed.source}' tidak ditemukan.`);
        }
        if (!nodeIds.has(parsed.target)) {
          throw new McpError(ErrorCode.InvalidParams, `Target node '${parsed.target}' tidak ditemukan.`);
        }

        await addLink(parsed.context, {
          source: parsed.source,
          target: parsed.target,
          relation: parsed.relation
        });

        await logAccess('add_context_relation', 'write', parsed.source);
        return { content: [{ type: 'text', text: `Relasi '${parsed.source}' -> '${parsed.target}' (${parsed.relation}) berhasil dibuat.` }] };
      }

      case 'remove_context_relation': {
        const parsed = z.object({
          source: z.string(),
          target: z.string(),
          context: z.string().optional().default('personal')
        }).parse(args);

        await removeLink(parsed.context, parsed.source, parsed.target);

        await logAccess('remove_context_relation', 'write', parsed.source);
        return { content: [{ type: 'text', text: `Relasi '${parsed.source}' -> '${parsed.target}' berhasil dihapus.` }] };
      }

      case 'validate_context': {
        const parsed = z.object({
          context: z.string().optional().default('personal')
        }).parse(args);

        const report = await validateContext(parsed.context);
        await logAccess('validate_context', 'read', null);
        return { content: [{ type: 'text', text: JSON.stringify(report, null, 2) }] };
      }

      case 'backup_context': {
        const parsed = z.object({
          context: z.string().optional().default('personal')
        }).parse(args);

        const backupDir = await backupEntireContext(parsed.context);
        await logAccess('backup_context', 'write', null);
        return { content: [{ type: 'text', text: `Backup seluruh context '${parsed.context}' sukses di-save ke: ${backupDir}` }] };
      }

      case 'get_access_log': {
        const parsed = z.object({
          limit: z.number().optional().default(100)
        }).parse(args);

        const logs = await getAccessLog(parsed.limit);
        return { content: [{ type: 'text', text: JSON.stringify(logs, null, 2) }] };
      }

      default:
        throw new McpError(ErrorCode.MethodNotFound, `Tool not found: ${name}`);
    }
  } catch (err: any) {
    if (err instanceof McpError) {
      throw err;
    }
    if (err instanceof z.ZodError) {
      throw new McpError(ErrorCode.InvalidParams, `Validasi parameter gagal: ${err.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ')}`);
    }
    throw new McpError(ErrorCode.InternalError, `Gagal memproses tool call: ${err.message}`);
  }
});
} // end registerHandlers

// ----------------------------------------------------
// 3. Streamable HTTP Server Transport (stateless)
// ----------------------------------------------------

app.post('/mcp', async (req, res) => {
  console.log(`[StreamableHTTP] POST /mcp`);
  const server = createMcpServer();
  try {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    res.on('close', () => {
      transport.close();
      server.close();
    });
  } catch (error: any) {
    console.error('[StreamableHTTP] Error:', error.message);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null,
      });
    }
  }
});

app.get('/mcp', async (_req, res) => {
  res.writeHead(405).end(JSON.stringify({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed.' },
    id: null,
  }));
});

app.delete('/mcp', async (_req, res) => {
  res.writeHead(405).end(JSON.stringify({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed.' },
    id: null,
  }));
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', transport: 'streamable-http' });
});

// ----------------------------------------------------
// 4. Server Start & Hooks
// ----------------------------------------------------

async function startupHook() {
  console.log('[Startup] Executing initialization hooks...');
  if (API_KEY) {
    console.log('[Security] API_KEY authentication is enabled.');
  } else {
    console.warn('[Security] Warning: No API_KEY configured. Running in unauthenticated mode.');
  }
  try {
    // Purge log entries > 30 days
    await purgeOldLogs();
    
    // Ensure personal context folder exists
    await ensureNamespaceDir('personal');
    
    // Check validation
    const report = await validateContext('personal');
    console.log('[Startup] Default "personal" namespace validation report:', {
      valid: report.valid,
      errors: report.errors,
      warnings: report.warnings
    });
  } catch (err: any) {
    console.error('[Startup] Initialization failed:', err.message);
  }
}

app.listen(port, '0.0.0.0', async () => {
  console.log(`[Server] Personal MCP Context Registry running at http://0.0.0.0:${port}`);
  await startupHook();
});
