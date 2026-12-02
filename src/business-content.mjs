import { buildFieldMasterIndex } from './field-master-index.mjs';
import { readFormSections } from './form-sections.mjs';
import { decisionFieldConditions } from './workflow-order.mjs';
const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const viewLabel = name => clean(name).replace(/^\d+\s*/, '');

export function businessOrder(bundle, profile) {
  if (bundle.stagePages?.length) {
    const views = new Map(bundle.views.map(view => [view.id, view]));
    return bundle.stagePages.map(stage => views.get(stage.viewId)).filter(Boolean);
  }
  const nodes = new Map(bundle.workflow.nodes.map(n => [n.id, n]));
  const adjacent = new Map();
  for (const edge of bundle.workflow.transitions) {
    if (!adjacent.has(edge.source)) adjacent.set(edge.source, []);
    if (!/退回|重新|刷新|否决/.test(edge.name)) adjacent.get(edge.source).push(edge.target);
  }
  const starts = profile?.startNode ? [profile.startNode] : bundle.topology?.entries ?? [];
  const queue = starts.slice();
  const visited = new Set();
  const ordered = new Set([bundle.workflow.startView, ...profile?.viewOrder ?? []].filter(Boolean));
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    if (visited.has(id) || !nodes.has(id)) continue;
    visited.add(id);
    const node = nodes.get(id);
    if (node.view) ordered.add(node.view);
    if (node.printView) ordered.add(node.printView);
    queue.push(...(adjacent.get(id) ?? []));
  }
  for (const view of bundle.views) ordered.add(view.id);
  const views = new Map(bundle.views.map(view => [view.id, view]));
  return [...ordered].map(id => views.get(id)).filter(Boolean);
}

function reviewText(rule, overrides) {
  const override = overrides?.[rule.id];
  return override && override.review === rule.interpretation ? override.text : rule.interpretation;
}

export function buildBusinessContent(bundle, profile, options = {}) {
  const title = clean(bundle.project.name || bundle.project.code);
  const views = businessOrder(bundle, profile);
  const nodes = new Map(bundle.workflow.nodes.map(n => [n.id, n]));
  const decisionRules = new Map((bundle.rules ?? []).filter(r => r.kind === '判断').map(r => [r.id, r]));
  const groups = new Map();
  for (const edge of bundle.workflow.transitions) {
    if (edge.condition || edge.restrictScript || nodes.get(edge.source)?.type === '判断') {
      if (!groups.has(edge.source)) groups.set(edge.source, []);
      groups.get(edge.source).push(edge);
    }
  }
  for (const [id] of groups) {
    if (!decisionRules.has(id)) decisionRules.set(id, { id, name: nodes.get(id)?.name ?? '条件分流' });
  }
  const labels = new Set();
  const approvals = [];
  const questions = [...profile?.questions ?? []];
  if (bundle.debug?.boundary?.status === 'shared-callback' && !bundle.debugRuns?.runs?.length) {
    questions.push('调试和正式流程共用外部回调；核对事件的实际副作用、审批人和通知，并依据运行证据验收未验证路径。');
  }
  for (const [id, rule] of decisionRules) {
    const condition = profile?.approvalLabels?.[id] || clean(rule.name);
    const edges = bundle.workflow.transitions.filter(edge => edge.source === id);
    const reviewed = reviewText(rule, profile?.ruleWording) || simpleDecision(rule.expression, edges, nodes, bundle.fields);
    const branches = edges
      .map(edge => `${edge.name} → ${nodes.get(edge.target)?.name ?? '待核对的环节'}`);
    const outcome = reviewed || (branches.length ? `已配置路径为${branches.join('、')}。触发条件待确认。` : '触发条件及后续处理待确认。');
    const key = condition + outcome;
    if (labels.has(key)) continue;
    labels.add(key);
    approvals.push([condition, outcome]);
    if (!reviewed) questions.push(`确认「${condition}」的触发条件和边界取值。`);
  }
  const requirements = (bundle.rules ?? []).filter(rule => rule.kind === '动作脚本' && rule.interpretation)
    .map(rule => reviewText(rule, profile?.ruleWording))
    .filter(text => text && !/^静态动作脚本：/.test(text));
  // Historical blockers are evidence only while the later DEBUG record has not resolved them.
  const runtimeEvidence = JSON.stringify({
    stages: bundle.debug?.runtime?.stages ?? [],
    completedNodes: bundle.debug?.runtime?.completedNodes ?? [],
    debugRuns: bundle.debugRuns?.runs ?? [],
    pathCoverage: bundle.pathCoverage ?? {},
  });
  const laterDebugReachedForm = runtimeEvidence.includes('申请人填写');
  const resolvedBlocker = /22001|护照状态查询失败|团组编号不存在/;
  for (const requirement of profile?.requirements ?? []) {
    if (laterDebugReachedForm && resolvedBlocker.test(requirement)) continue;
    // Cross-flow evidence records the later successful association; keep it there only.
    if (/申请人选择节点填入团组编号并提交/.test(requirement)) continue;
    requirements.push(requirement);
  }
  requirements.push(...(bundle.manualEvidence?.issues ?? []).map(issue => issue.requirement).filter(Boolean));
  for (const issue of bundle.manualEvidence?.issues ?? []) questions.push(`旧系统问题（用户手动观察）：${issue.description}`);
  const runtime = bundle.debug?.runtime;
  const actions=bundle.pathCoverage?.obligations ?? [];
  for(const path of actions.filter(path=>path.kind==='退回或重提' && path.evidence.length)) {
    requirements.push(`Debug 已确认「${path.name.replace(' → ','」后转入「')}」。其他返回路径按各自证据确认。`);
  }
  for(const run of bundle.pathCoverage?.instances ?? []) if(run.identityBlock && run.pendingNode) {
    questions.push(`已产生「${run.pendingNode}」待办。请验收发起人收到待办、修改和重新提交后的流转。`);
  }
  for(const run of bundle.pathCoverage?.instances ?? []) {
    if(run.status.startsWith('主要审批')) requirements.push('已观察路径进入最终材料办理阶段，尚未完成流程。材料就绪后仍须执行完成操作；外部生成服务状态待核实。');
  }
  const runtimeErrors = (bundle.debugRuns?.runs ?? []).flatMap(run => run.events)
    .flatMap(event => event.responses ?? []).filter(response => response.http===200 && response.errno && response.error &&
      !/EVENT_MESSENGER_TIMEOUT|Read timed out|connection|网络|服务器异常/i.test(response.error));
  for (const error of [...new Set(runtimeErrors.map(e => e.error))]) {
    requirements.push(`实际办理校验：${error}`);
  }
  if (runtime?.stages?.length) {
    const missing = bundle.workflow.nodes.filter(n => n.type === '办理' && !runtime.completedNodes.map(String).includes(String(n.id)));
    if (missing.length) questions.push(`仍未完成自动运行验收的办理节点有 ${missing.length} 个；其路径与权限以配置为依据，不能视为已实测通过。`);
  }
  if (laterDebugReachedForm) {
    for (const question of [...questions]) {
      if (/护照状态查询失败的服务日志|成功关联后哪些字段会自动带出尚未实测/.test(question))
        questions.splice(questions.indexOf(question), 1);
    }
  }
  if (laterDebugReachedForm) {
    for (const requirement of [...requirements]) {
      if (/申请人填写节点提交被本地校验阻断|查询护照状态失败/.test(requirement))
        requirements.splice(requirements.indexOf(requirement), 1);
    }
  }
  const manualNodes = bundle.workflow.nodes.filter(node => node.type === '办理');
  const returnTargets = [...new Set(bundle.workflow.transitions.filter(e => /退回/.test(e.name))
    .map(e => nodes.get(e.target)?.name).filter(Boolean))];
  const resubmits = bundle.workflow.transitions.filter(e => /重新提交/.test(e.name)).length;
  const rejects = bundle.workflow.transitions.filter(e => /否决|不通过/.test(e.name));
  const entry = bundle.stagePages?.find(stage => stage.binding === '入口');
  const begin = entry?.actions?.find(action => action.purpose === '进入流程的首个办理步骤');
  const acknowledge = entry?.actions?.find(action => action.purpose === '确认已阅读办理说明');
  const next = entry?.nextStages?.length ? `进入「${entry.nextStages.join('、')}」` : '进入正式申请';
  const entryFlow = entry && `申请人先阅读办理说明${acknowledge ? `，勾选「${acknowledge.label}」` : ''}，再${begin ? `点击「${begin.label}」` : ''}${next}。`;
  const flow = profile?.flow ?? [
    !entry && bundle.workflow.startView && views.length ? `办事入口显示「${viewLabel(views[0].name)}」。` : '',
    ...views.filter(v => v.id !== bundle.workflow.startView).slice(0, 8).map(v => {
      const stages = [...new Set(manualNodes.filter(n => n.view === v.id).map(n => n.name))];
      return stages.length ? `「${viewLabel(v.name)}」用于${stages.join('、')}。` : '';
    }),
    bundle.workflow.nodes.length ? '各路径及结束关系见附录 A。' : '办理路径需补齐流程定义后确认。',
  ].filter(Boolean);
  const returnNotes = profile?.returns ?? [
    returnTargets.length ? `定义包含退回动作，目标包括${returnTargets.join('、')}。${resubmits ? '退回后可按配置重新提交。' : ''}` : '',
    rejects.length ? '配置包含审批否决或不通过动作。其结束行为以验收结果为准。' : '',
  ].filter(Boolean);
  if (!profile) {
    if (manualNodes.some(n => /executors=|departments=/.test(n.actor))) questions.push('确认按表单或组织解析审批人员时的候选范围、多人及空结果处理。');
    if (bundle.workflow.nodes.some(n => n.type === '分流')) questions.push('确认并行审批的汇合、退回及未完成待办处理。');
    if (rejects.length) questions.push('确认否决后是否结束、能否修改重提及如何告知申请人。');
    if (bundle.workflow.externalEvents?.some(e => e.enabled)) questions.push('确认外部业务服务的输入、结果回写和失败处理。');
  }
  const sections = options.sections ?? [];
  const master = buildFieldMasterIndex(bundle, profile, views, sections);
  for (const field of master.fields) {
    field.requiredParts = [`必填：${clean(field.required) === '待确认' ? '待核实' : clean(field.required)}`];
    field.stageParts = [field.visibleStages.length ? `出现：${compactStages(field.stages)}` :
      `静态视图：${compactStages(field.stages)}；实际出现节点待核实`];
    field.sourceParts = [`来源：${clean(field.source || '待核实')}`];
    field.ruleParts = field.rules.length ? [...field.rules] : ['规则待核实'];
    if (!field.formSectionTitle || field.formSectionTitle === master.unlabelled)
      field.ruleParts.unshift('原始分组标题未显示，依据字段绑定位置归入未显示分组标题');
    field.descriptionParts = [...field.requiredParts, ...field.stageParts,
      ...field.sourceParts, ...field.ruleParts];
  }
  return {
    title, scope: [...(profile?.scope ?? [
      `本流程办理「${title}」。`,
      ...(!manualNodes.length ? ['申请与办理角色需补齐节点配置后确认。'] : []),
      ...roleSummary(manualNodes),
    ]), ...(entry ? ['办理范围包括申请前的说明页面。申请人先阅读办理说明，再进入申请。'] : [])],
    flow: [entryFlow, ...flow].filter(Boolean), approvals, approvers: profile?.approvers ?? [], returnNotes, requirements: [...new Set(requirements)],
    fields: master.groups, fieldMaster: master.fields, fieldById: master.fieldById,
    fieldPaths: master.paths, fieldRelations: master.relations, unlabelled: master.unlabelled,
    questions: [...new Set(questions)], views,
  };
}

function compactStages(values) {
  return [...new Set(values.map(clean).filter(Boolean))].join('、') || '待核实';
}

function simpleDecision(expression, edges, nodes, fields) {
  const [yes, no] = decisionFieldConditions(expression, edges, [...nodes.values()], fields);
  if (yes && no) return `「${yes.fieldName}」为「${yes.value}」时进入${yes.targetNodeName}，其余进入${no.targetNodeName}。`;
}

function roleSummary(nodes) {
  const groups = [...new Set(nodes.flatMap(node => clean(node.actor).split(/[；/]/))
    .map(role => role.replace(/^.+?_/u, ''))
    .filter(role => role && !role.includes('=') && !/^VAR_/.test(role)))];
  const sourceActors = nodes.filter(node => /_VAR_OWNER_ACCOUNT/.test(node.actor ?? ''))
    .flatMap(node => clean(node.actor).split('；')[0].split(' / ')).filter(Boolean);
  const applicant = [...new Set(sourceActors)];
  return [
    applicant.length ? `发起人办理环节的配置角色包括${applicant.join('、')}。` : '',
    groups.length ? `办理角色包括${groups.slice(0, 10).join('、')}${groups.length > 10 ? '等' : ''}。` : '',
  ].filter(Boolean);
}

// Compatibility wrapper kept for old callers; it no longer merges independent fields.
export function mergeEquivalentFields(rows) {
  return rows.map(row => [row[0], row[1], row[2]]);
}
