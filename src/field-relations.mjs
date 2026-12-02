const fieldId = value => typeof value === 'string' && /^(?!_VAR_)[\w.-]{1,128}$/i.test(value);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const measured = (a, b) => a != null && b != null && !equal(a, b);
const choiceText = value => String(value ?? '').replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|\d{5,}/g, '（已脱敏）');

function relation(conditions, target, data) {
  const sources = [...new Set(conditions.map(item => item.fieldId))];
  return { sourceFieldId: sources[0], sourceFieldIds: sources, sourceFieldName: conditions[0].fieldName,
    triggerCondition: conditions, targetFieldId: target.id, targetFieldName: target.name, ...data };
}

// Raw control values are compared in process and deliberately excluded from evidence.
export function compareFieldStates(before, after, conditions, context = {}) {
  if (!conditions.length || conditions.some(item => !fieldId(item.fieldId))) return [];
  const drivers = new Set(conditions.map(item => item.fieldId));
  const prior = new Map(before.map(item => [item.id, item]));
  return after.flatMap(next => {
    const old = prior.get(next.id);
    // A missing binding is not evidence of a hidden control.
    if (!old || !fieldId(next.id) || drivers.has(next.id)) return [];
    const properties = [
      ['visible', 'visibility'], ['required', 'required'], ['editable', 'editable'],
      ['options', 'options'], ['defaultValue', 'defaultValue'], ['attachmentRequirement', 'attachmentRequirement'],
      ['rowCount', 'subtable'], ['validation', 'validation'],
    ];
    if (measured(old.value, next.value)) {
      const filled = value => Array.isArray(value) ? value.some(filled) : value !== '' && value != null;
      const populated = filled(next.value);
      properties.push(['value', populated ? 'autoAssign' : 'clearOrReset']);
    }
    return properties.filter(([key]) => measured(old[key], next[key]) ||
      (key === 'required' || key === 'attachmentRequirement') && old.visible === false &&
      next.visible === true && old[key] == null && next[key] === true).map(([key, relationType]) => {
      const summarize = value => {
        if (key === 'value' || key === 'defaultValue') return (Array.isArray(value) ? value.some(Boolean) : value !== '') ? '有值' : '无值';
        if (key === 'validation') return '提示状态已记录';
        if (key === 'options') return { count: value.length, ...(next.publicOptions ? { options: value.map(option =>
          ({ value: choiceText(option.value), label: choiceText(option.label) })) } : {}) };
        return value;
      };
      return relation(conditions, next, { relationType, beforeState: summarize(old[key]), afterState: summarize(next[key]),
        ...context });
    });
  });
}

// Only literal, ID-bound conditions can become candidates or business statements.
// Unsupported XPath/script remains in the original evidence.
export function staticFieldRelations(fields = []) {
  const ids = new Map(fields.map(field => [field.id, field]));
  const relations = [];
  for (const field of fields) {
    if (!fieldId(field.id)) continue;
    const emit = (when, relationType, afterState, source) => {
      if (!source || !Array.isArray(when) || !when.length ||
        when.some(item => !fieldId(item.fieldId) || !ids.has(item.fieldId) || !['=', '!='].includes(item.operator)
          || item.value == null || item.fieldId === field.id)) return;
      const conditions = when.map(item => {
        const sourceField = ids.get(item.fieldId);
        const label = sourceField.optionSets?.flatMap(set => set.options ?? [])
          .find(option => String(option.value) === String(item.value))?.label;
        return { fieldId: item.fieldId, fieldName: sourceField.name, operator: item.operator,
          value: choiceText(item.value), ...(label ? { label: choiceText(label) } : {}) };
      });
      relations.push(relation(conditions, field, { relationType, afterState, viewId: field.viewId,
        evidence: { source }, verified: false, verificationMethod: 'static-configuration' }));
    };
    for (const dependency of field.dependencies ?? []) {
      if (dependency.kind !== 'template-visibility') continue;
      for (const when of dependency.alternatives ?? []) emit(when, 'visibility', true, dependency.source);
    }
    for (const set of field.optionSets ?? []) {
      if (set.kind !== 'xsn') continue;
      emit(set.when, 'options', { count: set.options?.length ?? 0 }, set.source);
    }
    for (const rule of field.conditionalStates ?? []) {
      if (typeof rule.required === 'boolean') emit(rule.when, 'required', rule.required, rule.source);
      if (typeof rule.readOnly === 'boolean') emit(rule.when, 'editable', !rule.readOnly, rule.source);
    }
  }
  return uniqueFieldRelations(relations);
}

export function uniqueFieldRelations(relations) {
  return [...new Map(relations.map(item => [JSON.stringify([item.nodeId, item.viewId, item.sourceFieldIds,
    item.triggerCondition?.map(({ fieldId, operator, value }) => [fieldId, operator, value]), item.targetFieldId,
    item.relationType, item.beforeState, item.afterState, item.verified, item.evidence?.instanceId]), item])).values()];
}

export function observedFieldRelations(data) {
  return uniqueFieldRelations((data?.runs ?? []).filter(run => run.origin === 'automatic-debug').flatMap(run =>
    run.events.filter(event => event.kind === 'field-linkage' && event.restored === true).flatMap(event =>
      (event.relations ?? []).filter(item => item.evidence?.instanceId === run.instanceId &&
        item.verificationMethod === 'debug-state-comparison' && item.verified === true))));
}

export function fieldRelationSummary(item, { outgoing = false, nodeName, fieldById } = {}) {
  const conditions = item.triggerCondition.map(({ fieldId, fieldName, operator, label, value }) =>
    `「${fieldById?.get(fieldId)?.fieldName || fieldName}」${operator === '!=' ? '不等于' : '为'}「${label ?? value}」`).join('且');
  const target = `「${fieldById?.get(item.targetFieldId)?.fieldName || item.targetFieldName}」`;
  const outcomes = {
    visibility: item.afterState ? '显示' : '隐藏', required: item.afterState ?
      (item.beforeState == null ? '显示时为必填' : '变为必填') : '取消必填',
    editable: item.afterState ? '可编辑' : '变为只读', options: '候选选项改变',
    defaultValue: '默认值改变', autoAssign: '由系统赋值或重算', clearOrReset: '清空原值',
    attachmentRequirement: item.afterState ? '要求上传附件' : '取消附件要求',
    subtable: '子表行数变化', validation: '校验提示变化',
  };
  if (!conditions || !outcomes[item.relationType]) return '';
  const evidence = item.verified === true ? 'Debug 已实测' : '配置确认，未实测';
  return `${nodeName ? `${nodeName}中，` : ''}当${conditions}时${outgoing ? target : '本字段'}${outcomes[item.relationType]}（${evidence}）`;
}
