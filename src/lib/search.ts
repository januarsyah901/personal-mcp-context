import Fuse from 'fuse.js';
import { readIndexJson, readMarkdownFile } from './fileStore.js';

export interface SearchItem {
  id: string;
  type: string;
  tags: string[];
  content: string;
}

export async function searchContext(
  contextName: string, 
  query: string, 
  limit: number = 10
): Promise<Array<{ id: string; type: string; tags: string[]; score?: number; snippet?: string }>> {
  const data = await readIndexJson(contextName);
  const searchItems: SearchItem[] = [];
  
  for (const node of data.nodes) {
    let content = '';
    try {
      content = await readMarkdownFile(contextName, node.file);
    } catch {
      // If the file is missing, we still want to search using metadata
    }
    searchItems.push({
      id: node.id,
      type: node.type,
      tags: node.tags,
      content: content
    });
  }
  
  const fuse = new Fuse(searchItems, {
    keys: [
      { name: 'id', weight: 0.4 },
      { name: 'tags', weight: 0.3 },
      { name: 'content', weight: 0.2 },
      { name: 'type', weight: 0.1 }
    ],
    threshold: 0.6, // Slightly higher threshold to capture more relevant fuzzy results
    includeScore: true
  });
  
  const results = fuse.search(query);
  
  return results.slice(0, limit).map(res => {
    // Generate a simple snippet of the matching text
    let snippet = '';
    const content = res.item.content;
    if (content) {
      const queryLower = query.toLowerCase();
      const contentLower = content.toLowerCase();
      const matchIdx = contentLower.indexOf(queryLower);
      if (matchIdx !== -1) {
        const start = Math.max(0, matchIdx - 60);
        const end = Math.min(content.length, matchIdx + query.length + 60);
        snippet = (start > 0 ? '...' : '') + content.substring(start, end).replace(/\n/g, ' ') + (end < content.length ? '...' : '');
      } else {
        snippet = content.substring(0, 120).replace(/\n/g, ' ') + (content.length > 120 ? '...' : '');
      }
    }

    return {
      id: res.item.id,
      type: res.item.type,
      tags: res.item.tags,
      score: res.score,
      snippet: snippet || undefined
    };
  });
}
