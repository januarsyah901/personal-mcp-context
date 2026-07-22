import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Configure test environment variables BEFORE importing modules
const testContextRoot = path.resolve(__dirname, '../.test-context');
process.env.CONTEXT_ROOT_DIR = testContextRoot;

// Now import modules
import { 
  ensureNamespaceDir, 
  readIndexJson, 
  readMarkdownFile, 
  writeMarkdownFile, 
  deleteMarkdownFile 
} from '../src/lib/fileStore.js';
import { 
  addNode, 
  removeNode, 
  addLink, 
  removeLink, 
  findRelated 
} from '../src/lib/graph.js';
import { searchContext } from '../src/lib/search.js';
import { validateContext } from '../src/lib/validator.js';
import { logAccess, getAccessLog, purgeOldLogs } from '../src/lib/logger.js';

const TEST_NS = 'test-namespace';

describe('Personal MCP Context Registry Core Tests', () => {
  
  beforeAll(async () => {
    // Ensure clean test context directory
    await fs.rm(testContextRoot, { recursive: true, force: true });
    await ensureNamespaceDir(TEST_NS);
  });

  afterAll(async () => {
    // Cleanup test context directory
    await fs.rm(testContextRoot, { recursive: true, force: true });
  });

  describe('File Store & Graph Manager', () => {
    it('should initialize empty index.json on dir ensure', async () => {
      const data = await readIndexJson(TEST_NS);
      expect(data.version).toBe('2.0');
      expect(data.nodes).toEqual([]);
      expect(data.links).toEqual([]);
    });

    it('should write and read markdown files', async () => {
      await writeMarkdownFile(TEST_NS, 'test-node.md', '# Test Content', 'test-node');
      const content = await readMarkdownFile(TEST_NS, 'test-node.md');
      expect(content).toBe('# Test Content');
    });

    it('should add nodes to the graph index', async () => {
      await addNode(TEST_NS, {
        id: 'test-node',
        file: 'test-node.md',
        type: 'project',
        tags: ['test', 'unit']
      });

      const data = await readIndexJson(TEST_NS);
      expect(data.nodes).toHaveLength(1);
      expect(data.nodes[0].id).toBe('test-node');
      expect(data.nodes[0].type).toBe('project');
    });

    it('should add links between nodes', async () => {
      // Add another node first
      await writeMarkdownFile(TEST_NS, 'another-node.md', '# Another', 'another-node');
      await addNode(TEST_NS, {
        id: 'another-node',
        file: 'another-node.md',
        type: 'hardware',
        tags: ['hw']
      });

      await addLink(TEST_NS, {
        source: 'test-node',
        target: 'another-node',
        relation: 'depends_on'
      });

      const data = await readIndexJson(TEST_NS);
      expect(data.links).toHaveLength(1);
      expect(data.links[0].source).toBe('test-node');
      expect(data.links[0].target).toBe('another-node');
      expect(data.links[0].relation).toBe('depends_on');
    });

    it('should traverse and find related nodes', async () => {
      const related = await findRelated(TEST_NS, 'test-node', 1);
      expect(related.nodes.map(n => n.id)).toContain('test-node');
      expect(related.nodes.map(n => n.id)).toContain('another-node');
      expect(related.links).toHaveLength(1);
    });

    it('should remove links', async () => {
      await removeLink(TEST_NS, 'test-node', 'another-node');
      const data = await readIndexJson(TEST_NS);
      expect(data.links).toHaveLength(0);
    });

    it('should remove node and delete associated file with backup', async () => {
      await deleteMarkdownFile(TEST_NS, 'test-node.md', 'test-node');
      await removeNode(TEST_NS, 'test-node');

      const data = await readIndexJson(TEST_NS);
      expect(data.nodes.some(n => n.id === 'test-node')).toBe(false);

      // Check backup file exists
      const backupDir = path.join(testContextRoot, TEST_NS, '.backup');
      const backups = await fs.readdir(backupDir);
      expect(backups.some(f => f.includes('test-node'))).toBe(true);
    });
  });

  describe('Fuzzy Search Engine', () => {
    beforeEach(async () => {
      // Re-setup some dummy nodes
      await writeMarkdownFile(TEST_NS, 'search1.md', '# Development Server\nIP is 192.168.1.50. Port is 22.', 'search1');
      await addNode(TEST_NS, { id: 'search1', file: 'search1.md', type: 'infrastructure', tags: ['ssh', 'server'] });

      await writeMarkdownFile(TEST_NS, 'search2.md', '# Production Server\nIP is 10.0.0.1. Locked.', 'search2');
      await addNode(TEST_NS, { id: 'search2', file: 'search2.md', type: 'infrastructure', tags: ['ssh', 'prod'] });
    });

    it('should find relevant node by query', async () => {
      const results = await searchContext(TEST_NS, 'Development Server', 5);
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].id).toBe('search1');
    });

    it('should find node by tag', async () => {
      const results = await searchContext(TEST_NS, 'prod', 5);
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].id).toBe('search2');
    });
  });

  describe('Consistency Validator', () => {
    it('should return valid for correct graph', async () => {
      const report = await validateContext(TEST_NS);
      expect(report.valid).toBe(true);
      expect(report.errors).toHaveLength(0);
    });

    it('should detect missing markdown files', async () => {
      // Manually remove a file without updating index.json
      const filepath = path.join(testContextRoot, TEST_NS, 'search1.md');
      await fs.unlink(filepath);

      const report = await validateContext(TEST_NS);
      expect(report.valid).toBe(false);
      expect(report.errors.some(e => e.includes('search1.md'))).toBe(true);
    });

    it('should detect broken links', async () => {
      // Force add a broken link
      await addLink(TEST_NS, {
        source: 'search2',
        target: 'non-existent-node',
        relation: 'points_to'
      });

      const report = await validateContext(TEST_NS);
      expect(report.valid).toBe(false);
      expect(report.errors.some(e => e.includes('non-existent-node'))).toBe(true);
    });
  });

  describe('Audit Logging', () => {
    it('should write access logs', async () => {
      await logAccess('test_tool', 'write', 'dummy-node');
      const logs = await getAccessLog(10);
      expect(logs).toHaveLength(1);
      expect(logs[0].tool).toBe('test_tool');
      expect(logs[0].action).toBe('write');
      expect(logs[0].node_id).toBe('dummy-node');
    });

    it('should purge logs older than 30 days', async () => {
      const logFile = path.resolve(testContextRoot, 'logs', 'access.log');
      
      // Inject an old log manually
      const oldEntry = {
        timestamp: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString(),
        tool: 'old_tool',
        action: 'read',
        node_id: null
      };
      
      const newEntry = {
        timestamp: new Date().toISOString(),
        tool: 'new_tool',
        action: 'write',
        node_id: 'some-node'
      };

      await fs.writeFile(logFile, JSON.stringify(oldEntry) + '\n' + JSON.stringify(newEntry) + '\n');
      
      await purgeOldLogs();
      
      const logs = await getAccessLog(10);
      expect(logs).toHaveLength(1);
      expect(logs[0].tool).toBe('new_tool');
    });
  });
});
