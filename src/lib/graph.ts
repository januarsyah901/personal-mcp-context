import { 
  readIndexJson, 
  writeIndexJson, 
  GraphData 
} from './fileStore.js';

export interface Node {
  id: string;
  file: string;
  type: string;
  tags: string[];
}

export interface Link {
  source: string;
  target: string;
  relation: string;
}

export async function addNode(contextName: string, node: Node): Promise<void> {
  const data = await readIndexJson(contextName);
  
  // Check if node already exists
  const existsIdx = data.nodes.findIndex(n => n.id === node.id);
  if (existsIdx !== -1) {
    data.nodes[existsIdx] = node;
  } else {
    data.nodes.push(node);
  }
  
  await writeIndexJson(contextName, data);
}

export async function removeNode(contextName: string, nodeId: string): Promise<void> {
  const data = await readIndexJson(contextName);
  
  data.nodes = data.nodes.filter(n => n.id !== nodeId);
  // Remove links connected to this node
  data.links = data.links.filter(l => l.source !== nodeId && l.target !== nodeId);
  
  await writeIndexJson(contextName, data);
}

export async function addLink(contextName: string, link: Link): Promise<void> {
  const data = await readIndexJson(contextName);
  
  // Check if link already exists
  const exists = data.links.some(
    l => l.source === link.source && l.target === link.target && l.relation === link.relation
  );
  
  if (!exists) {
    data.links.push(link);
    await writeIndexJson(contextName, data);
  }
}

export async function removeLink(contextName: string, source: string, target: string): Promise<void> {
  const data = await readIndexJson(contextName);
  
  data.links = data.links.filter(l => !(l.source === source && l.target === target));
  
  await writeIndexJson(contextName, data);
}

export async function findRelated(
  contextName: string, 
  startNodeId: string, 
  maxDepth: number = 1
): Promise<{ nodes: Node[]; links: Link[] }> {
  const data = await readIndexJson(contextName);
  
  const nodesMap = new Map<string, Node>();
  for (const node of data.nodes) {
    nodesMap.set(node.id, node);
  }
  
  if (!nodesMap.has(startNodeId)) {
    return { nodes: [], links: [] };
  }
  
  const visitedNodes = new Set<string>();
  const visitedLinks = new Set<string>();
  
  const resultNodes: Node[] = [];
  const resultLinks: Link[] = [];
  
  // We perform a BFS traversal
  interface QueueItem {
    nodeId: string;
    currentDepth: number;
  }
  
  const queue: QueueItem[] = [{ nodeId: startNodeId, currentDepth: 0 }];
  visitedNodes.add(startNodeId);
  
  const startNode = nodesMap.get(startNodeId);
  if (startNode) resultNodes.push(startNode);
  
  while (queue.length > 0) {
    const { nodeId, currentDepth } = queue.shift()!;
    
    if (currentDepth >= maxDepth) {
      continue;
    }
    
    // Find all links connected to nodeId
    const connectedLinks = data.links.filter(l => l.source === nodeId || l.target === nodeId);
    
    for (const link of connectedLinks) {
      const linkKey = `${link.source}-${link.target}-${link.relation}`;
      if (!visitedLinks.has(linkKey)) {
        visitedLinks.add(linkKey);
        resultLinks.push(link);
      }
      
      const neighborId = link.source === nodeId ? link.target : link.source;
      if (!visitedNodes.has(neighborId)) {
        visitedNodes.add(neighborId);
        const neighborNode = nodesMap.get(neighborId);
        if (neighborNode) {
          resultNodes.push(neighborNode);
        }
        queue.push({ nodeId: neighborId, currentDepth: currentDepth + 1 });
      }
    }
  }
  
  return { nodes: resultNodes, links: resultLinks };
}
