function forwardEdges(workflow) {
  const nodes = workflow.nodes || [];
  const ids = new Set(nodes.map(n => String(n.id)));
  const byId = new Map(nodes.map(n => [String(n.id), n]));
  const returns = /退回|重新|刷新|return|again/i;
  return (workflow.transitions || []).filter(e =>
    ids.has(String(e.source)) && ids.has(String(e.target)) &&
    String(e.source) !== String(e.target) && !returns.test(e.name || '') &&
    !(byId.get(String(e.target))?.type === '办理' && /退回|修改/.test(byId.get(String(e.target))?.name || '')));
}

// Forward topology determines document order; return paths remain separate evidence.
export function workflowOrder(workflow) {
  const nodes = workflow.nodes || [];
  const edges = forwardEdges(workflow);
  const incoming = new Map(nodes.map(n => [String(n.id), 0]));
  const outgoing = new Map(nodes.map(n => [String(n.id), []]));
  for (const e of edges) {
    incoming.set(String(e.target), incoming.get(String(e.target)) + 1);
    outgoing.get(String(e.source)).push(String(e.target));
  }
  const rank = new Map(nodes.map(n => [String(n.id), 0]));
  const queue = nodes.filter(n => !incoming.get(String(n.id))).map(n => String(n.id));
  const visited = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);
    for (const target of outgoing.get(id)) {
      rank.set(target, Math.max(rank.get(target), rank.get(id) + 1));
      incoming.set(target, incoming.get(target) - 1);
      if (!incoming.get(target)) queue.push(target);
    }
  }
  // Unresolved cycles never silently masquerade as a verified normal path.
  return nodes.map(n => ({ ...n, topologyLevel: n.type === '办理' && /退回|修改/.test(n.name) ? Infinity : visited.has(String(n.id)) ? rank.get(String(n.id)) : Infinity }))
    .sort((a, b) => a.topologyLevel - b.topologyLevel || a.name.localeCompare(b.name, 'zh'));
}

export function decisionFieldConditions(expression, edges, nodes, fields = []) {
  if (!expression || edges.length !== 2 || edges.some(edge => edge.restrictScript)) return [];
  // Match the exact two-return comparison. Infer neither outcome from the button display name.
  const match = expression.trim().match(/^String\s+(\w+)\s*=\s*\$\{\s*"([\w]+)"\s*\}\s*;\s*if\s*\(\s*"([^"\\]+)"\.equals\(\1\)\s*\)\s*\{?\s*return\s*"([\w]+)"\s*;\s*\}?\s*return\s*"([\w]+)"\s*;$/u);
  if (!match) return [];
  const [, , fieldId, value, whenTrue, whenFalse] = match;
  const fieldName = fields.find(field => field.id === fieldId && field.name !== fieldId)?.name;
  const routes = [whenTrue, whenFalse].map(code => edges.find(edge => edge.code === code));
  if (!fieldName || whenTrue === whenFalse || !routes.every(Boolean)) return [];
  return routes.map((edge, index) => {
    const targetNodeId = String(edge.target);
    const targetNodeName = nodes.find(node => String(node.id) === targetNodeId)?.name;
    return { fieldId, fieldName, operator: index ? '!=' : '=', value, targetNodeId, targetNodeName,
      edgeId: edge.id, verified: false, verificationMethod: 'workflow-configuration', evidence: edge.conditionSource || edge.evidence };
  }).filter(item => item.targetNodeName);
}

export function workflowFieldConditions(workflow, rules = [], fields = []) {
  return rules.filter(rule => rule.kind === '判断').flatMap(rule => {
    const nodeId = String(rule.nodeId ?? rule.id);
    const outgoing = (workflow.transitions ?? []).filter(edge => String(edge.source) === nodeId);
    return decisionFieldConditions(rule.expression, outgoing, workflow.nodes ?? [], fields)
      .map(item => ({ ...item, nodeId, evidence: item.evidence || rule.evidence }));
  });
}

export function fieldWorkflowPaths(workflow, rules = [], fields = []) {
  const nodes = workflowOrder(workflow).filter(node => Number.isFinite(node.topologyLevel));
  const rank = new Map(nodes.map((node, i) => [String(node.id), i]));
  const byId = new Map(nodes.map(node => [String(node.id), node]));
  const edges = new Map(nodes.map(node => [String(node.id), []]));
  for (const edge of forwardEdges(workflow)) {
    if (rank.has(String(edge.source)) && rank.has(String(edge.target))) edges.get(String(edge.source)).push(edge);
  }
  const post = new Map();
  const branches = [];
  for (const node of nodes.slice().reverse()) {
    const id = String(node.id);
    const children = edges.get(id).map(edge => post.get(String(edge.target)));
    const common = [...children[0] ?? []].filter(target => children.every(set => set.has(target)));
    post.set(id, new Set([id, ...common]));
  }
  const forks = [];
  const contexts = new Map(nodes.map(node => [String(node.id), []]));
  const fieldConditions = workflowFieldConditions(workflow, rules, fields);
  for (const node of nodes) {
    const id = String(node.id);
    const outgoing = edges.get(id);
    const targets = [...new Set(outgoing.map(edge => String(edge.target)))];
    if (targets.length < 2) continue;
    const joinId = [...post.get(id)].slice(1).sort((a, b) => rank.get(a) - rank.get(b))[0] ?? null;
    const reach = start => {
      const seen = new Set();
      const pending = [start];
      while (pending.length) {
        const next = pending.pop();
        if (seen.has(next) || next === joinId) continue;
        seen.add(next);
        pending.push(...edges.get(next).map(edge => String(edge.target)));
      }
      return seen;
    };
    const reachable = targets.map(reach);
    const parallel = node.type === '分流';
    const rule = rules.find(item => String(item.nodeId ?? item.id) === id &&
      item.kind === '判断' && !/脚本|待确认|需要核对/.test(item.interpretation ?? ''));
    const paths = targets.map((targetId, index) => {
      const links = outgoing.filter(edge => String(edge.target) === targetId);
      const condition = parallel ? '并行办理' : [...new Set(links.map(edge => edge.name || edge.code).filter(Boolean))].join('／') || '触发条件待核实';
      const described = !parallel && fieldConditions.filter(item => item.nodeId === id && item.targetNodeId === targetId)
        .map(item => `「${item.fieldName}」${item.operator === '=' ? '为' : '不为'}「${item.value}」时进入${item.targetNodeName}`)
        .join('；');
      if (described) branches.push({ forkId: id, condition: described });
      const targetName = byId.get(targetId)?.name;
      return { id: `${id}:${targetId}`, forkId: id, targetId, targetName, condition,
        describedCondition: described || null, order: index,
        nodes: [...reachable[index]].filter(member => {
          if (member === joinId) return false;
          const owner = reachable.findIndex(set => set.has(member));
          return owner === index && reachable.every((set, i) => i === owner || !set.has(member));
        }) };
    });
    for (const path of paths) for (const member of path.nodes) contexts.get(member).push(path);
    const fork = { id, name: node.name, order: rank.get(id), parallel, joinId, joinName: byId.get(joinId)?.name,
      conditionSummary: rule?.interpretation || branches.filter(branch => branch.forkId === id)
        .map(branch => branch.condition).join('；') || null, paths };
    forks.push(fork);
  }
  return { nodes, rank, contexts, forks, fieldConditions };
}

// Use graph membership for branch display, never a slice of the linear field list.
export function fieldNodeBlocks(workflow, paths, fields) {
  const byNode = new Map();
  for (const field of fields) {
    if (!byNode.has(field.firstNodeId)) byNode.set(field.firstNodeId, []);
    byNode.get(field.firstNodeId).push(field);
  }
  const nodes = new Map((workflow.nodes ?? []).map(node => [String(node.id), node]));
  const used = new Set();
  const emit = id => {
    if (used.has(id) || !byNode.has(id)) return [];
    used.add(id);
    return [{ kind: 'node', node: nodes.get(id), fields: byNode.get(id) }];
  };
  const walk = (ids, ancestors = new Set()) => {
    const available = new Set(ids);
    const blocks = [];
    for (const id of ids) {
      blocks.push(...emit(id));
      const fork = paths.forks.find(item => item.id === id && !ancestors.has(item.id));
      if (!fork) continue;
      const lanes = fork.paths.map(lane => {
        const members = new Set(lane.nodes);
        return { ...lane, blocks: walk(ids.filter(member => available.has(member) && members.has(member)),
          new Set([...ancestors, id])) };
      });
      if (lanes.some(lane => lane.blocks.length)) blocks.push({ kind: 'fork', fork, lanes });
    }
    return blocks;
  };
  const inOrder = paths.nodes.map(node => String(node.id));
  const blocks = walk(inOrder);
  for (const id of byNode.keys()) if (id && !used.has(id)) blocks.push(...emit(id));
  blocks.push(...emit(''));
  return blocks;
}

export function businessControl(field) {
  const hints = [field.type, field.apiType, ...(field.usages || []).map(u => u.kind)];
  if (hints.includes('FileAttachment') || /附件|上传/.test(field.name || '')) return '附件上传';
  if (hints.includes('User')) return '成员选择';
  if (hints.includes('Organize')) return '部门选择';
  if (hints.some(t => /^(date|dateTime|DatePicker|DTPicker)$/.test(t))) return '日期选择';
  if (hints.includes('OptionButton')) return '单选';
  if (hints.some(t => ['Code', 'DropDown'].includes(t))) return '下拉选择';
  if (hints.some(t => ['boolean', 'CheckBox'].includes(t))) return '复选框';
  if (hints.some(t => ['int', 'integer', 'decimal', 'double'].includes(t))) return '数字';
  if (hints.includes('RichText')) return '多行文本';
  return '单行文本';
}
