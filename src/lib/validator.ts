import fs from 'fs/promises';
import path from 'path';
import { readIndexJson, getNamespaceDir } from './fileStore.js';

export interface ValidationReport {
  valid: boolean;
  errors: string[];
  warnings: string[];
  details: {
    totalNodes: number;
    totalLinks: number;
    brokenLinks: Array<{ source: string; target: string; relation: string }>;
    orphanNodes: string[];
    missingFiles: string[];
  };
}

export async function validateContext(contextName: string): Promise<ValidationReport> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const brokenLinks: Array<{ source: string; target: string; relation: string }> = [];
  const orphanNodes: string[] = [];
  const missingFiles: string[] = [];

  let data;
  try {
    data = await readIndexJson(contextName);
  } catch (err: any) {
    return {
      valid: false,
      errors: [`Failed to read or parse index.json: ${err.message}`],
      warnings: [],
      details: {
        totalNodes: 0,
        totalLinks: 0,
        brokenLinks: [],
        orphanNodes: [],
        missingFiles: []
      }
    };
  }

  const nodes = data.nodes || [];
  const links = data.links || [];
  
  const nodeIds = new Set(nodes.map(n => n.id));
  const nodeLinkCounts = new Map<string, number>();
  
  // Initialize link counts
  for (const nodeId of nodeIds) {
    nodeLinkCounts.set(nodeId, 0);
  }

  const dir = getNamespaceDir(contextName);

  // Validate Node Files existence
  for (const node of nodes) {
    if (!node.id) {
      errors.push(`Node entry is missing an 'id'.`);
      continue;
    }
    if (!node.file) {
      errors.push(`Node '${node.id}' is missing a 'file' property.`);
      continue;
    }
    
    const filePath = path.join(dir, path.basename(node.file));
    try {
      await fs.access(filePath);
    } catch {
      missingFiles.push(node.file);
      errors.push(`Markdown file '${node.file}' for node '${node.id}' is missing.`);
    }
  }

  // Validate Links
  for (const link of links) {
    const { source, target, relation } = link;
    let linkBroken = false;
    
    if (!source || !nodeIds.has(source)) {
      errors.push(`Broken link: source node '${source}' does not exist.`);
      linkBroken = true;
    }
    if (!target || !nodeIds.has(target)) {
      errors.push(`Broken link: target node '${target}' does not exist.`);
      linkBroken = true;
    }
    
    if (linkBroken) {
      brokenLinks.push(link);
    } else {
      // Increment connection counts for valid links
      nodeLinkCounts.set(source, (nodeLinkCounts.get(source) || 0) + 1);
      nodeLinkCounts.set(target, (nodeLinkCounts.get(target) || 0) + 1);
    }
  }

  // Detect Orphan Nodes
  for (const [nodeId, count] of nodeLinkCounts.entries()) {
    if (count === 0) {
      orphanNodes.push(nodeId);
      warnings.push(`Node '${nodeId}' is an orphan node (no connections).`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    details: {
      totalNodes: nodes.length,
      totalLinks: links.length,
      brokenLinks,
      orphanNodes,
      missingFiles
    }
  };
}
