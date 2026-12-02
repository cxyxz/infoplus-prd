import { memberScopeDescription } from './debug-runtime.mjs';
import { businessControl, fieldWorkflowPaths } from './workflow-order.mjs';
import { fieldRelationSummary, observedFieldRelations, staticFieldRelations, uniqueFieldRelations } from './field-relations.mjs';

const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const viewLabel = name => clean(name).replace(/^\d+\s*/, '');
const hiddenName = /^(?:辅助|内部变量|系统变量|隐藏字段|点击查询)|(?:辅助字段|控件提示|隐藏标志|短信通知)$/u;
const unlabelled = '未显示分组标题';
const fieldHeaders = ['字段名称', '字段类型', '字段说明'];

function normalizedEquivalentMap(profile) {
  const aliases = new Map();
  for (const group of profile?.equivalentFieldGroups ?? []) {
    const reviewed = group?.reviewed === true;
    const ids = [...new Set((group?.fieldIds ?? []).map(clean).filter(Boolean))];
    const primary = clean(group?.primary) || ids[0];
    if (!reviewed || ids.length < 2 || !ids.includes(primary)) continue;
    for (const id of ids) aliases.set(id, primary);
  }
  return aliases;
}

function splitExplicitFieldIds(value) {
  const raw = clean(value);
  if (!raw) return [];
  const direct = raw.match(/field[A-Za-z0-9_]+/g) ?? [];
  const ids = new Set(direct);
  const parts = raw.split(/\s*\/\s*/);
  if (parts.length === 2 && /^field[A-Za-z0-9_]+From$/.test(parts[0]) && parts[1] === 'To') {
    ids.add(parts[0].replace(/From$/, 'To'));
  }
  return [...ids];
}

function crossFlowRules(bundle, knownIds) {
  const rules = new Map();
  const relatedCode = clean(bundle.crossFlow?.summary?.join(' ')).match(/\b[A-Z]\d{4}\b/)?.[0] || '前置申请';
  for (const row of bundle.crossFlow?.fields ?? []) {
    const ids = splitExplicitFieldIds(row?.[0]).filter(id => knownIds.has(id));
    if (!ids.length) continue;
    const source = clean(row?.[2]).split(/，值|；/)[0].replace(/field[A-Za-z0-9_]+/g, '关联字段');
    const evidence = clean(row?.[3]);
    const summary = [
      source && /^(?:办事中心|平台|Z\d{4}|前置)/.test(source) ? `来源：${source}` : '',
      /自动带出|回填|写回/.test(evidence) ? '关联成功后由系统带出' : '',
    ].filter(Boolean).join('；');
    for (const id of ids) {
      if (!rules.has(id)) rules.set(id, new Set());
      rules.get(id).add(`关联 ${relatedCode} 原申请${summary ? `（${summary}）` : ''}`);
    }
  }
  return rules;
}

function optionSummary(records) {
  const groups = new Map();
  const defaults = new Set();
  const linkages = new Set();
  for (const record of records) {
    for (const set of record.optionSets ?? []) {
      const labels = [...new Set((set.options ?? []).map(option => clean(option.label)).filter(Boolean))];
      if (!labels.length) continue;
      const when = clean(set.condition || set.whenLabel);
      const key = `${when}\u0000${labels.join('\u0000')}`;
      if (!groups.has(key)) groups.set(key, { when, labels });
      if (record.defaultValue != null) {
        const selected = (set.options ?? []).find(option => String(option.value) === String(record.defaultValue));
        if (selected?.label) defaults.add(`${viewLabel(record.view)}默认「${clean(selected.label)}」`);
      }
    }
    for (const dependency of record.dependencies ?? []) {
      const when = clean(dependency?.condition || dependency?.whenLabel);
      if (when) linkages.add(`${when}时联动显示或限制`);
    }
  }
  const choices = [...groups.values()].map(({ when, labels }) =>
    `${when ? `${when}时` : ''}选项：${labels.slice(0, 12).map(label => `「${label}」`).join('、')}${labels.length > 12 ? `等 ${labels.length} 项` : ''}`);
  return [...choices, ...defaults, ...linkages];
}

function compactStages(values, empty = '待核实') {
  const stages = [...new Set(values.map(clean).filter(Boolean))];
  return stages.join('、') || empty;
}

function stageStatesFor(observations, workflow) {
  const unique = new Map();
  for (const observation of observations) {
    const nodeId = clean(observation.nodeId) ||
      (workflow.names.get(clean(observation.stage))?.length === 1 ? workflow.names.get(clean(observation.stage))[0] : '');
    const stage = workflow.labels.get(nodeId) || clean(observation.stage);
    if (!stage) continue;
    const state = {
      stage,
      nodeId,
      visible: observation.visible !== false,
      required: observation.required === true || observation.notNull === true,
      readOnly: observation.readOnly === true || observation.displayOnly === true,
      editable: observation.visible !== false && observation.readOnly !== true &&
        observation.displayOnly !== true && /w/.test(observation.permission ?? ''),
      fieldChanging: observation.fieldChanging === true,
      requiredEvidence: observation.required === true || observation.notNull === true,
      source: observation.source,
    };
    const key = [nodeId, stage, state.visible, state.required, state.readOnly, state.editable, state.fieldChanging].join('|');
    if (!unique.has(key)) unique.set(key, state);
  }
  return [...unique.values()].sort((a, b) =>
    (workflow.rank.get(a.nodeId) ?? Infinity) - (workflow.rank.get(b.nodeId) ?? Infinity) ||
    a.stage.localeCompare(b.stage, 'zh'));
}

function fieldStatesSummary(states) {
  const visible = states.filter(state => state.visible);
  const editable = [...new Set(visible.filter(state => state.editable).map(state => state.stage))];
  const readOnly = [...new Set(visible.filter(state => !state.editable).map(state => state.stage))];
  const required = [...new Set(visible.filter(state => state.required).map(state => state.stage))];
  const optional = [...new Set(visible.filter(state => !state.required).map(state => state.stage))];
  const hidden = [...new Set(states.filter(state => !state.visible).map(state => state.stage))];
  const rules = [];
  if (editable.length) rules.push(`可编辑：${compactStages(editable)}`);
  if (readOnly.length) rules.push(`只读：${compactStages(readOnly)}`);
  if (required.length) rules.push(`实测必填：${compactStages(required)}`);
  if (required.length && optional.length) rules.push(`实测未标必填：${compactStages(optional)}`);
  if (hidden.length) rules.push(`实测隐藏节点：${compactStages(hidden)}；显示条件待核实`);
  if (visible.some(state => state.fieldChanging)) rules.push('存在条件显示或联动变化，具体触发条件以已记录条件为准，其他情形待核实');
  return { rules, editable, readOnly, required, optional, hidden };
}

function requiredLabel(states, staticRecords) {
  const visible = states.filter(state => state.visible);
  const hasTrue = visible.some(state => state.required);
  const hasFalse = visible.some(state => !state.required);
  if (hasTrue && hasFalse) return '条件必填';
  if (hasTrue) return '是';
  if (hasFalse) return '否';
  if (staticRecords.some(record => record.required === true)) return '待确认';
  return '待确认';
}

function sourceRules(records, profile, fieldId, crossRules, stageSummary, options) {
  const note = profile?.fields?.[fieldId] ?? {};
  const values = [];
  if (note.source) values.push(clean(note.source));
  if (note.rule) values.push(clean(note.rule));
  if (crossRules?.size) values.push(...crossRules);
  values.push(...options);
  for (const record of records) {
    if (record.defaultValue != null && clean(record.defaultValue)) values.push(`默认值：${clean(record.defaultValue)}`);
    if (record.visibilityRule) values.push(clean(record.visibilityRule));
    if (record.linkageRule) values.push(clean(record.linkageRule));
    if (record.validationMessage) values.push(clean(record.validationMessage));
    else if (record.validation) values.push('配置有格式校验');
    if (!stageSummary.rules.length && record.required === true)
      values.push(`${viewLabel(record.view)}模板标记必填（实际阶段规则待核实）`);
    if (!stageSummary.rules.length && record.readOnly === true)
      values.push(`${viewLabel(record.view)}模板标记只读（实际阶段权限待核实）`);
    for (const scope of record.memberScopes ?? []) {
      if (scope.description) values.push(clean(scope.description));
      else if (scope.settings?.userFilters) values.push(memberScopeDescription(scope.settings));
      else values.push('成员候选人员范围待确认');
    }
  }
  return [...new Set(values.filter(Boolean))];
}

function specialRules(special) {
  const groups = new Map();
  for (const item of special) {
    const source = clean(item.source)
      .replace(/^当前节点表单配置[；;，,\s]*/g, '')
      .replace(/自动带出来源未确认[。；;]*/g, '')
      .replace(/组织目录来源及上下级关系未单独验证[。；;]*/g, '')
      .trim();
    const rule = clean(item.rule)
      .replace(/当前观测显示[；;，,\s]*/g, '')
      .replace(/可编辑[；;，,\s]*/g, '')
      .replace(/只读[；;，,\s]*/g, '')
      .replace(/配置必填，?条件必填边界待核对[。；;]*/g, '')
      .replace(/配置非必填[。；;]*/g, '')
      .replace(/跨节点状态存在差异，具体触发原因不能仅凭阶段变化推断[。；;]*/g, '')
      .trim();
    if (!source && !rule) continue;
    const key = `${source}\u0000${rule}`;
    if (!groups.has(key)) groups.set(key, { source, rule, stages: [] });
    groups.get(key).stages.push(clean(item.stage));
  }
  return [...groups.values()].map(({ source, rule, stages }) => {
    const description = [source, rule].filter(Boolean).join('；');
    return `${compactStages(stages)}：${description}`;
  });
}

function profileNodeOrder(bundle) {
  const ordered = workflowOrder(bundle.workflow ?? { nodes: [], transitions: [] })
    .filter(node => node.type === '办理')
    .map(node => clean(node.name));
  return new Map(ordered.map((name, index) => [name, index]));
}

function buildStaticGroups(records, views) {
  const viewRank = new Map(views.map((view, index) => [view.name, index]));
  return [...new Set(records
    .filter(record => record.usages?.length)
    .map(record => record.view)
    .filter(Boolean))]
    .sort((a, b) => (viewRank.get(a) ?? Infinity) - (viewRank.get(b) ?? Infinity))
    .map(viewLabel);
}

function sectionBinding(sections, fieldIds, viewIds) {
  const candidates = sections.filter(item => fieldIds.includes(item.fieldId) &&
    (!viewIds.length || viewIds.includes(item.viewId)) && item.formSectionTitle);
  if (!candidates.length) return null;
  const score = item => (item.panel === 'view1.xsl' ? 0 : 1) +
    (item.panel?.includes('[mdx]') ? 2 : 0) + (item.panelOrder ?? 0) / 100;
  return candidates.sort((a, b) => score(a) - score(b) || a.fieldOrder - b.fieldOrder)[0];
}

function sourceBindings(record) {
  return new Set([record.viewId, record.view, ...(record.panels ?? []).map(panel => panel.source)]
    .map(clean).filter(Boolean));
}

function controlIdentity(value) {
  return clean(value).replace(/^_?CTRL/i, '').replace(/^0+(?=\d)/, '');
}

function bindingByControl(sections, records, viewIds) {
  const identities = new Set(records.flatMap(record =>
    (record.usages ?? []).map(usage => controlIdentity(usage.id)).filter(Boolean)));
  if (!identities.size) return null;
  const panels = new Set(records.flatMap(record => record.panels?.map(panel => panel.source) ?? []));
  const candidates = sections.filter(item => identities.has(controlIdentity(item.controlId)) &&
    (!viewIds.length || viewIds.includes(item.viewId)) && item.formSectionTitle);
  if (!candidates.length) return null;
  const score = item => (panels.has(item.source) ? 0 : 2) +
    (item.panel === 'view1.xsl' ? 0 : 1) + (item.panel?.includes('[mdx]') ? 2 : 0) +
    (item.panelOrder ?? 0) / 100;
  const matched = candidates.sort((a, b) => score(a) - score(b) || a.fieldOrder - b.fieldOrder)[0];
  return { ...matched, fieldId: records[0].id };
}

function bindingByPanelOrder(sections, records, viewIds) {
  const panels = new Set(records.flatMap(record => record.panels?.map(panel => panel.source) ?? []));
  const candidates = sections.filter(item => panels.has(item.source) && item.formSectionTitle &&
    (!viewIds.length || viewIds.includes(item.viewId)));
  if (!candidates.length) return null;
  const byPanel = new Map();
  for (const item of candidates.sort((a, b) => a.fieldOrder - b.fieldOrder)) {
    if (!byPanel.has(item.source)) byPanel.set(item.source, []);
    byPanel.get(item.source).push(item);
  }
  const panel = [...byPanel.keys()].find(source => source === 'views/' +
    (records[0].viewId ?? '') + '/source/view1.xsl') ?? [...byPanel.keys()][0];
  const items = byPanel.get(panel);
  // Repeating controls render their members as named child controls (for example
  // CTRL58..), while the field is declared once in formFields. Its declaration
  // index maps to the matching nth distinct control in this section.
  const position = records[0].controlIndex ?? records[0].index ?? null;
  const indices = [...new Set(items.map(item => item.fieldOrder))].sort((a, b) => a - b);
  const target = Number.isInteger(position) && indices[position] != null ? indices[position] : indices[0];
  const matched = items.find(item => item.fieldOrder === target) ?? items[0];
  return matched ? { ...matched, fieldId: records[0].id } : null;
}

function bindingByXsnControl(sections, records, viewIds) {
  const ids = new Set(records.flatMap(record => record.panels?.flatMap(panel => panel.controls ?? []) ?? []));
  if (!ids.size) return null;
  const candidates = sections.filter(item => ids.has(item.fieldId) &&
    (!viewIds.length || viewIds.includes(item.viewId)) && item.formSectionTitle);
  if (!candidates.length) return null;
  const score = item => (item.panel === 'view1.xsl' ? 0 : 1) +
    (item.panel?.includes('[mdx]') ? 2 : 0) + (item.panelOrder ?? 0) / 100;
  const matched = candidates.sort((a, b) => score(a) - score(b) || a.sectionOrder - b.sectionOrder)[0];
  return matched ? { ...matched, fieldId: records[0].id } : null;
}

export function buildFieldMasterIndex(bundle, profile, views = [], sections = []) {
  const staticById = new Map();
  for (const field of bundle.fields ?? []) {
    const id = clean(field.id);
    if (!id || /^_VAR_/i.test(id)) continue;
    if (!staticById.has(id)) staticById.set(id, []);
    staticById.get(id).push(field);
  }

  const runtimeById = new Map();
  for (const stage of bundle.debug?.runtime?.stages ?? []) {
    for (const field of stage.fields ?? []) {
      const id = clean(field.id);
      if (!id || /^_VAR_/i.test(id)) continue;
      if (!runtimeById.has(id)) runtimeById.set(id, []);
      runtimeById.get(id).push({
        ...field,
        stage: clean(stage.state?.name),
        nodeId: stage.state?.nodeId,
        source: '后台 Debug 实际观察',
      });
    }
  }

  const aliases = normalizedEquivalentMap(profile);
  const knownIds = new Set([...staticById.keys(), ...runtimeById.keys()]);
  const logicalIds = new Map();
  for (const id of knownIds) {
    const logicalId = aliases.get(id) ?? id;
    if (!logicalIds.has(logicalId)) logicalIds.set(logicalId, new Set());
    logicalIds.get(logicalId).add(id);
  }

  const crossRules = crossFlowRules(bundle, knownIds);
  const specialById = new Map();
  for (const item of bundle.stageFieldAnalysis?.special ?? []) {
    const id = clean(item.fieldId);
    if (!id || !knownIds.has(id)) continue;
    if (!specialById.has(id)) specialById.set(id, []);
    specialById.get(id).push(item);
  }

  const viewOrder = new Map(views.map((view, index) => [view.name, index]));
  const paths = fieldWorkflowPaths(bundle.workflow ?? { nodes: [], transitions: [] }, bundle.rules ?? [], bundle.fields ?? []);
  const workflow = {
    rank: paths.rank,
    labels: new Map(paths.nodes.filter(node => node.type === '办理').map(node => [String(node.id), clean(node.name)])),
    names: [...paths.nodes].reduce((map, node) => {
      const name = clean(node.name); if (!name) return map;
      if (!map.has(name)) map.set(name, []); map.get(name).push(String(node.id)); return map;
    }, new Map()),
  };
  const fields = [];

  for (const [logicalId, idSet] of logicalIds) {
    if (aliases.has(logicalId) && aliases.get(logicalId) !== logicalId) continue;
    const originalIds = [...idSet];
    const records = originalIds.flatMap(id => staticById.get(id) ?? []);
    const bound = records.filter(record => record.usages?.length);
    const runtime = originalIds.flatMap(id => runtimeById.get(id) ?? []);
    const note = profile?.fields?.[logicalId] ?? {};
    if (note.exclude) continue;
    const canonical = [
      ...records,
      ...runtime,
    ].find(record => record.name && record.name !== record.id && !hiddenName.test(record.name));
    const name = clean(note.name || canonical?.name || originalIds[0]);
    if (!name || hiddenName.test(name) || name === logicalId || /^field[A-Za-z0-9_]+$/.test(name)) continue;
    if (!bound.length && !runtime.some(record => record.visible !== false)) continue;
    const typeHints = new Set([
      ...records.map(record => record.apiType),
      ...records.flatMap(record => (record.usages ?? []).map(usage => usage.kind)),
      ...runtime.map(record => record.type),
    ]);
    const type = clean(note.type) || businessControl({
      name,
      usages: [...typeHints].filter(Boolean).map(kind => ({ kind })),
    });
    const states = stageStatesFor(runtime, workflow);
    const stateSummary = fieldStatesSummary(states);
    const runtimeVisible = [...new Set(states.filter(state => state.visible).map(state => state.stage))];
    const staticStages = buildStaticGroups(records, views);
    const displayedStages = runtimeVisible.length ? runtimeVisible : staticStages;
    const options = optionSummary(records);
    const special = originalIds.flatMap(id => specialById.get(id) ?? []);
    const rules = [
      ...sourceRules(records, profile, logicalId, crossRules.get(logicalId), stateSummary, options),
      ...stateSummary.rules,
      ...specialRules(special),
    ];
    if (!runtimeVisible.length && staticStages.length)
      rules.push('仅取得静态视图证据，运行时显示、编辑和必填规则待确认');
    const recordViews = [...new Set(records.flatMap(record => [...sourceBindings(record)]))];
    let binding = sectionBinding(sections, originalIds, recordViews) ||
      bindingByControl(sections, records, recordViews);
    if (!binding && records.length) binding = bindingByXsnControl(sections, records, recordViews) ||
      bindingByPanelOrder(sections, records, recordViews);
    const groupName = binding?.formSectionTitle || unlabelled;
    const allVisibleStages = [...new Set([...states.filter(state => state.visible).map(state => state.stage),
      ...displayedStages])].filter(Boolean);
    const firstState = states.find(state => state.visible && workflow.labels.has(state.nodeId)) ??
      states.find(state => state.visible && bundle.workflow?.nodes.some(node => String(node.id) === state.nodeId)) ?? null;
    const configuredNodes = paths.nodes.filter(node => node.type === '办理' && node.view && recordViews.includes(String(node.view)) &&
      !(node.fieldPermissions ?? []).some(power => originalIds.includes(power.column) && String(power.value) === '0'));
    const configuredNode = configuredNodes.length === 1 ? configuredNodes[0] : null;
    const firstNodeId = firstState?.nodeId || clean(configuredNode?.id);
    const pathContexts = paths.contexts.get(firstNodeId) ?? [];
    const sectionIndex = binding ? sections.filter(item => item.formSectionTitle === groupName &&
      item.viewId === binding.viewId && item.panel === binding.panel)
      .findIndex(item => item.fieldId === binding.fieldId) : -1;
    const viewIndex = viewOrder.get(records.find(record => record.view === binding?.viewId)?.view) ??
      viewOrder.get(clean(binding?.viewId ? views.find(view => view.id === binding.viewId)?.name : null)) ?? Infinity;
    fields.push({
      fieldId: logicalId,
      originalIds,
      groupName,
      fieldName: name,
      fieldType: type || '待核对',
      required: requiredLabel(states, records),
      stages: allVisibleStages,
      stageStates: states,
      visibleStages: runtimeVisible,
      editableStages: stateSummary.editable,
      requiredStages: stateSummary.required,
      source: crossRules.get(logicalId)?.size ? '关联前置申请' : (note.source || '当前流程表单配置'),
      rules: [...new Set(rules.map(value => clean(value).replace(/[；;。]+$/g, '')).filter(Boolean))],
      ruleText: [...new Set(rules.map(value => clean(value).replace(/[；;。]+$/g, '')).filter(Boolean))].join('；') || '来源和规则待确认',
      requiredParts: [], stageParts: [], sourceParts: [], ruleParts: [],
      firstNodeId,
      firstNodeEvidence: firstState ? '最早已观察显示节点' : configuredNode ? 'Workflow 视图绑定，显示未实测' : '节点归属待核实',
      firstNodeOrder: paths.rank.get(firstNodeId) ?? Infinity,
      branchId: pathContexts.map(path => path.id),
      branchCondition: pathContexts.map(path => path.condition),
      pathNodes: pathContexts.flatMap(path => path.nodes),
      formSectionTitle: groupName,
      sectionOrder: binding?.sectionOrder ?? Infinity,
      fieldOrder: sectionIndex >= 0 ? sectionIndex : Infinity,
      sourceView: binding ? `${views.find(view => view.id === binding.viewId)?.name || binding.viewId} / ${binding.panel}` : null,
      sectionEvidence: binding?.sectionEvidence || null,
      viewOrder: viewIndex,
      evidence: [...new Set(records.flatMap(record => record.evidence ? [record.evidence] : []))],
      firstNode: firstState?.stage || configuredNode?.name || null,
    });
  }

  for (const field of fields) {
    const fork = field.firstNodeId ? paths.forks.find(item => item.paths.some(path =>
      path.nodes.includes(field.firstNodeId))) : null;
    const branchPath = fork?.paths.find(path => path.nodes.includes(field.firstNodeId));
    field.branchId = branchPath?.id || null;
    field.branchCondition = branchPath?.condition || null;
    field.branchOrder = fork ? fork.order : null;
    field.joinOrder = fork?.joinId ? paths.rank.get(fork.joinId) : null;
  }
  const flowOrder = field => [
    field.firstNodeOrder,
    field.branchOrder ?? -1,
    field.joinOrder ?? -1,
    field.viewOrder,
    field.sectionOrder,
    field.fieldOrder,
    field.fieldName,
    field.fieldId,
  ];
  fields.sort((a, b) => {
    const x = flowOrder(a), y = flowOrder(b);
    for (let i = 0; i < 6; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return x[6].localeCompare(y[6], 'zh') || x[7].localeCompare(y[7]);
  });

  const sectionsByTitle = new Map();
  fields.forEach((field, index) => {
    field.reference = `F${String(index + 1).padStart(2, '0')}`;
    const identity = field.sourceView ? `${field.sourceView}\u0000${field.formSectionTitle}` : `\u0000${field.formSectionTitle}`;
    if (!sectionsByTitle.has(identity)) sectionsByTitle.set(identity, []);
    sectionsByTitle.get(identity).push(field);
  });

  const fieldById = new Map();
  for (const field of fields) {
    fieldById.set(field.fieldId, field);
    for (const id of field.originalIds) fieldById.set(id, field);
  }
  const nodeNames = new Map((bundle.workflow?.nodes ?? []).map(node => [String(node.id), node.name]));
  const relations = uniqueFieldRelations(bundle.fieldRelations ?? [...staticFieldRelations(bundle.fields), ...observedFieldRelations(bundle.debugRuns)]);
  for (const item of relations) {
    const target = fieldById.get(item.targetFieldId);
    if (!target || !item.triggerCondition?.length || !item.triggerCondition.every(condition => fieldById.has(condition.fieldId))) continue;
    for (const field of new Set([target, ...item.triggerCondition.map(condition => fieldById.get(condition.fieldId))])) {
      const text = fieldRelationSummary(item, { outgoing: target !== field, nodeName: nodeNames.get(String(item.nodeId)), fieldById });
      if (text && !field.rules.includes(text)) field.rules.push(text);
    }
  }
  for (const item of paths.fieldConditions) {
    const field = fieldById.get(item.fieldId);
    if (!field) continue;
    field.rules.push(`Workflow 分支：本字段${item.operator === '=' ? '为' : '不为'}「${item.value}」时进入${item.targetNodeName}（配置确认，未实测）`);
  }

  return {
    fields,
    fieldById,
    groups: [...sectionsByTitle.entries()].map(([identity, sectionFields]) => {
      const [view, title] = identity.split('\u0000');
      return { name: title, sourceView: view || null, fields: sectionFields,
        firstNodeOrder: Math.min(...sectionFields.map(field => field.firstNodeOrder)) };
    }).sort((a, b) => a.firstNodeOrder - b.firstNodeOrder ||
      a.fields[0].sectionOrder - b.fields[0].sectionOrder ||
      (a.sourceView ?? '').localeCompare(b.sourceView ?? '', 'zh')),
    paths, relations, fieldHeaders, unlabelled,
  };
}

function displayParts(field) {
  if (field.descriptionParts) return field.descriptionParts;
  const required = clean(field.required) === '待确认' ? '必填：待核实' : `必填：${clean(field.required)}`;
  const stages = field.visibleStages.length ? `出现：${compactStages(field.stages)}` :
    `静态视图：${compactStages(field.stages)}；实际出现节点待核实`;
  const source = `来源：${clean(field.source || '待核实')}`;
  const rules = field.rules.length ? field.rules.join('；') : '规则待核实';
  if (!field.formSectionTitle || field.formSectionTitle === unlabelled)
    return [required, stages, source, '原始分组标题未显示，依据字段绑定位置归入未显示分组标题', rules];
  return [required, stages, source, rules];
}

export function fieldMasterRows(fields) {
  return fields.map(field => [field.fieldName, field.fieldType, [field.reference, ...displayParts(field)].filter(Boolean).join('；')]);
}

export function fieldReferencesForNode(master, nodeName, configuredIds = [], nodeId) {
  const ids = new Set(configuredIds.map(String));
  const matches = state => nodeId != null ? state.nodeId === String(nodeId) : state.stage === nodeName;
  const firstAtNode = field => nodeId != null ? field.firstNodeId === String(nodeId) : field.firstNode === nodeName;
  const related = master.filter(field =>
    ids.has(field.fieldId) || field.originalIds.some(id => ids.has(id)) ||
    field.stageStates.some(matches));
  const focus = related.filter(field => {
    const state = field.stageStates.find(matches);
    if (!state?.visible) return false;
    const visibleStates = field.stageStates.filter(item => item.visible);
    const currentIndex = visibleStates.findIndex(item => item === state);
    const previous = currentIndex > 0 ? visibleStates[currentIndex - 1] : null;
    const newlyRequired = state.required && !previous?.required;
    return firstAtNode(field) || state.editable || state.fieldChanging || newlyRequired;
  });
  return {
    relatedCount: related.length,
    focus: focus.slice(0, 12).map(field => {
      const state = field.stageStates.find(matches);
      const changes = [];
      if (firstAtNode(field)) changes.push('在本节点首次观察到显示');
      if (state?.editable) changes.push('可编辑');
      const visibleStates = field.stageStates.filter(item => item.visible);
      const currentIndex = visibleStates.findIndex(item => item === state);
      const previous = currentIndex > 0 ? visibleStates[currentIndex - 1] : null;
      if (state?.required && !previous?.required) changes.push('新增必填');
      if (state?.fieldChanging) changes.push('条件或联动字段');
      return {
        reference: field.reference,
        fieldId: field.fieldId,
        fieldName: field.fieldName,
        changes,
      };
    }),
    hiddenCount: Math.max(0, focus.length - 12),
  };
}
