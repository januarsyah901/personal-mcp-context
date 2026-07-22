import fs from 'fs/promises';
import path from 'path';
import { getContextRoot } from './fileStore.js';

export interface LogEntry {
  timestamp: string;
  tool: string;
  action: 'read' | 'write' | 'delete';
  node_id: string | null;
}

export function getLogFilePath(): string {
  const root = getContextRoot();
  return path.resolve(root, 'logs', 'access.log');
}

export async function logAccess(
  tool: string,
  action: 'read' | 'write' | 'delete',
  nodeId: string | null
): Promise<void> {
  const logFile = getLogFilePath();
  await fs.mkdir(path.dirname(logFile), { recursive: true });

  const entry: LogEntry = {
    timestamp: new Date().toISOString(),
    tool,
    action,
    node_id: nodeId
  };

  await fs.appendFile(logFile, JSON.stringify(entry) + '\n', 'utf-8');
}

export async function getAccessLog(limit: number = 100): Promise<LogEntry[]> {
  const logFile = getLogFilePath();
  try {
    const data = await fs.readFile(logFile, 'utf-8');
    const lines = data.trim().split('\n').filter(Boolean);
    const logs: LogEntry[] = lines.map(line => JSON.parse(line));
    
    // Return logs sorted newest first
    logs.reverse();
    return logs.slice(0, limit);
  } catch (err: any) {
    if (err.code === 'ENOENT') {
      return [];
    }
    throw err;
  }
}

export async function purgeOldLogs(): Promise<void> {
  const logFile = getLogFilePath();
  try {
    const data = await fs.readFile(logFile, 'utf-8');
    const lines = data.trim().split('\n').filter(Boolean);
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    
    const remainingEntries: string[] = [];
    let purgedCount = 0;

    for (const line of lines) {
      try {
        const entry: LogEntry = JSON.parse(line);
        if (new Date(entry.timestamp).getTime() >= thirtyDaysAgo) {
          remainingEntries.push(line);
        } else {
          purgedCount++;
        }
      } catch {
        // Keep corrupt lines or discard? Let's discard corrupt lines.
      }
    }

    if (purgedCount > 0) {
      await fs.writeFile(logFile, remainingEntries.join('\n') + (remainingEntries.length > 0 ? '\n' : ''), 'utf-8');
      console.log(`[Logger] Purged ${purgedCount} log entries older than 30 days.`);
    }
  } catch (err: any) {
    if (err.code !== 'ENOENT') {
      console.error(`[Logger] Failed to purge old logs: ${err.message}`);
    }
  }
}
