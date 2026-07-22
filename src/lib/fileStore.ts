import fs from 'fs/promises';
import path from 'path';

export interface GraphData {
  version: string;
  nodes: Array<{ id: string; file: string; type: string; tags: string[] }>;
  links: Array<{ source: string; target: string; relation: string }>;
  metadata: Record<string, any>;
}

export function getContextRoot(): string {
  return process.env.CONTEXT_ROOT_DIR || '.context';
}

export function getNamespaceDir(contextName: string): string {
  const root = getContextRoot();
  // Standardize namespace to prevent path traversal
  const safeName = path.basename(contextName || 'personal');
  return path.resolve(root, safeName);
}

export async function ensureNamespaceDir(contextName: string): Promise<string> {
  const dir = getNamespaceDir(contextName);
  await fs.mkdir(dir, { recursive: true });
  
  const indexFile = path.join(dir, 'index.json');
  try {
    await fs.access(indexFile);
  } catch {
    const defaultIndex: GraphData = {
      version: "2.0",
      nodes: [],
      links: [],
      metadata: {}
    };
    await fs.writeFile(indexFile, JSON.stringify(defaultIndex, null, 2), 'utf-8');
  }

  // Ensure backup directory exists
  const backupDir = path.join(dir, '.backup');
  await fs.mkdir(backupDir, { recursive: true });

  return dir;
}

export async function readIndexJson(contextName: string): Promise<GraphData> {
  await ensureNamespaceDir(contextName);
  const dir = getNamespaceDir(contextName);
  const indexFile = path.join(dir, 'index.json');
  const content = await fs.readFile(indexFile, 'utf-8');
  return JSON.parse(content) as GraphData;
}

export async function writeIndexJson(contextName: string, data: GraphData): Promise<void> {
  await ensureNamespaceDir(contextName);
  const dir = getNamespaceDir(contextName);
  const indexFile = path.join(dir, 'index.json');
  await fs.writeFile(indexFile, JSON.stringify(data, null, 2), 'utf-8');
}

export async function readMarkdownFile(contextName: string, filename: string): Promise<string> {
  const dir = getNamespaceDir(contextName);
  const filePath = path.join(dir, path.basename(filename));
  return await fs.readFile(filePath, 'utf-8');
}

export async function backupFile(contextName: string, filename: string, nodeId: string): Promise<string | null> {
  const dir = getNamespaceDir(contextName);
  const filePath = path.join(dir, path.basename(filename));
  
  try {
    await fs.access(filePath);
  } catch {
    return null; // File doesn't exist yet, nothing to backup
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFilename = `${timestamp}_${nodeId}.md`;
  const backupDir = path.join(dir, '.backup');
  const backupPath = path.join(backupDir, backupFilename);
  
  await fs.copyFile(filePath, backupPath);
  return backupPath;
}

export async function writeMarkdownFile(
  contextName: string, 
  filename: string, 
  content: string,
  nodeId: string
): Promise<void> {
  await ensureNamespaceDir(contextName);
  // Backup existing file if it exists
  await backupFile(contextName, filename, nodeId);

  const dir = getNamespaceDir(contextName);
  const filePath = path.join(dir, path.basename(filename));
  await fs.writeFile(filePath, content, 'utf-8');
}

export async function deleteMarkdownFile(contextName: string, filename: string, nodeId: string): Promise<void> {
  const dir = getNamespaceDir(contextName);
  const filePath = path.join(dir, path.basename(filename));
  
  // Backup file before deleting
  await backupFile(contextName, filename, nodeId);
  
  try {
    await fs.unlink(filePath);
  } catch (err: any) {
    if (err.code !== 'ENOENT') {
      throw err;
    }
  }
}

export async function restoreFile(backupPath: string, contextName: string, filename: string): Promise<void> {
  const dir = getNamespaceDir(contextName);
  const filePath = path.join(dir, path.basename(filename));
  await fs.copyFile(backupPath, filePath);
}

export async function backupEntireContext(contextName: string): Promise<string> {
  await ensureNamespaceDir(contextName);
  const dir = getNamespaceDir(contextName);
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(dir, '.backup');
  const entireBackupDir = path.join(backupDir, `backup_${timestamp}`);
  await fs.mkdir(entireBackupDir, { recursive: true });

  const files = await fs.readdir(dir);
  for (const file of files) {
    const filePath = path.join(dir, file);
    const stat = await fs.stat(filePath);
    if (stat.isFile() && file !== 'access.log') {
      await fs.copyFile(filePath, path.join(entireBackupDir, file));
    }
  }

  return entireBackupDir;
}
