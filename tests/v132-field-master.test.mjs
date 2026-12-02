import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildFieldMasterIndex,
  fieldReferencesForNode,
} from '../src/field-master-index.mjs';
import { buildBusinessContent } from '../src/business-content.mjs';
import { stageProfile } from '../src/stage-pages.mjs';

const baseWorkflow = {
  nodes: [
    { id: '1', name: '申请人填写', type: '办理' },
    { id: '2', name: '部门审核', type: '办理' },
  ],
  transitions: [{ source: '1', target: '2', name: '提交' }],
};

test('同一 field ID 跨视图只生成一条主索引并保留阶段差异', () => {
  const bundle = {
    workflow: baseWorkflow,
    views: [{ id: 'v1', name: '01申请视图' }, { id: 'v2', name: '02审核视图' }],
    fields: [
      { id: 'f1', name: '处理意见', view: '01申请视图', required: true, usages: [{ kind: 'RichText' }] },
      { id: 'f1', name: '处理意见', view: '02审核视图', required: false, readOnly: true, usages: [{ kind: 'RichText' }] },
    ],
    debug: { runtime: { stages: [
      { state: { name: '申请人填写', nodeId: 1 }, fields: [
        { id: 'f1', name: '处理意见', required: true, visible: true, readOnly: false, permission: 'rw', type: 'string' },
      ] },
      { state: { name: '部门审核', nodeId: 2 }, fields: [
        { id: 'f1', name: '处理意见', required: false, visible: true, readOnly: true, permission: 'r', type: 'string' },
      ] },
    ] } },
  };
  const master = buildFieldMasterIndex(bundle, null, bundle.views);
  assert.equal(master.fields.length, 1);
  assert.deepEqual(master.fields[0].stageStates.map(state => [state.stage, state.required, state.editable]), [
    ['申请人填写', true, true],
    ['部门审核', false, false],
  ]);
  assert.equal(master.fields[0].required, '条件必填');
});

test('同名字段 ID 不同时分别保留，分组不改变字段数量', () => {
  const bundle = {
    workflow: baseWorkflow,
    views: [{ id: 'v1', name: '01流程视图' }],
    fields: [
      { id: 'a', name: '单位', view: '01流程视图', usages: [{ kind: 'Organize' }] },
      { id: 'b', name: '单位', view: '01流程视图', usages: [{ kind: 'Organize' }] },
      { id: 'c', name: '处理意见', view: '01流程视图', usages: [{ kind: 'RichText' }] },
    ],
  };
  const master = buildFieldMasterIndex(bundle, null, bundle.views);
  assert.equal(master.fields.length, 3);
  assert.deepEqual(master.groups.map(group => [group.name, group.fields.length]), [['未显示分组标题', 3]]);
  assert.deepEqual(master.fields.filter(field => field.fieldName === '单位').map(field => field.fieldId), ['a', 'b']);
});

test('只有已复核等价映射才可合并字段 ID，并保留全部原 ID', () => {
  const bundle = {
    workflow: baseWorkflow,
    views: [{ id: 'v1', name: '01申请视图' }],
    fields: [
      { id: 'source', name: '出访起止日期', view: '01申请视图', usages: [{ kind: 'DatePicker' }] },
      { id: 'display', name: '出访起止日期', view: '01申请视图', usages: [{ kind: 'DatePicker' }] },
    ],
  };
  const unreviewed = buildFieldMasterIndex(bundle, {
    equivalentFieldGroups: [{ primary: 'source', fieldIds: ['source', 'display'] }],
  }, bundle.views);
  assert.equal(unreviewed.fields.length, 2);
  const reviewed = buildFieldMasterIndex(bundle, {
    equivalentFieldGroups: [{ primary: 'source', fieldIds: ['source', 'display'], reviewed: true }],
  }, bundle.views);
  assert.equal(reviewed.fields.length, 1);
  assert.deepEqual(reviewed.fields[0].originalIds, ['source', 'display']);
  assert.equal(reviewed.fieldById.get('display').fieldId, 'source');
});

test('技术视图名不会成为业务分组，未知字段进入待归类', () => {
  const bundle = {
    workflow: baseWorkflow,
    views: [{ id: 'v1', name: '回国流程-（流程视图）' }],
    fields: [
      { id: 'known', name: '单位', view: '回国流程-（流程视图）', usages: [{ kind: 'Organize' }] },
      { id: 'unknown', name: '抽象业务值', view: '回国流程-（流程视图）', usages: [{ kind: 'PlainText' }] },
    ],
  };
  const master = buildFieldMasterIndex(bundle, null, bundle.views);
  assert.ok(master.fields.every(field => field.groupName !== '回国流程-（流程视图）'));
  assert.equal(master.fields.find(field => field.fieldId === 'unknown').groupName, '未显示分组标题');
});

test('节点引用只引用主索引，不复制字段定义', () => {
  const bundle = {
    workflow: baseWorkflow,
    views: [{ id: 'v1', name: '01申请视图' }],
    fields: [
      { id: 'a', name: '申请人姓名', view: '01申请视图', usages: [{ kind: 'User' }] },
      { id: 'b', name: '审核意见', view: '01申请视图', usages: [{ kind: 'RichText' }] },
    ],
    debug: { runtime: { stages: [
      { state: { name: '申请人填写', nodeId: 1 }, fields: [
        { id: 'a', name: '申请人姓名', required: true, visible: true, readOnly: false, permission: 'rw', type: 'User' },
      ] },
      { state: { name: '部门审核', nodeId: 2 }, fields: [
        { id: 'b', name: '审核意见', required: true, visible: true, readOnly: false, permission: 'rw', type: 'string' },
      ] },
    ] } },
  };
  const master = buildFieldMasterIndex(bundle, null, bundle.views);
  const refs = fieldReferencesForNode(master.fields, '部门审核', ['a', 'b']);
  assert.equal(refs.relatedCount, 2);
  assert.deepEqual(refs.focus.map(item => item.fieldName), ['审核意见']);
  assert.ok(refs.focus.every(item => /^F\d{2}$/.test(item.reference)));
});

test('Z1775 缓存生成 95 个唯一业务字段并完成证据支持的业务分组', async () => {
  const bundlePath = path.resolve('output/Z1775workbuddy/normalized/bundle.json');
  if (!fs.existsSync(bundlePath)) return;
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  const profile = await stageProfile(bundle.project);
  const content = buildBusinessContent(bundle, profile);
  assert.equal(content.fieldMaster.length, 95);
  assert.equal(new Set(content.fieldMaster.map(field => field.fieldId)).size, 95);
  assert.equal(new Set(content.fieldMaster.map(field => field.fieldName)).size, 92);
  assert.equal(content.fieldMaster.filter(field => field.groupName === '待归类字段').length, 0);
  assert.equal(content.fieldMaster.some(field => /流程视图/.test(field.groupName)), false);
  assert.deepEqual(
    content.fieldMaster.filter(field => field.fieldName === '证照信息页').map(field => field.fieldId).sort(),
    ['fieldSCZZXXYYGZZ', 'fieldSCZZXXY'].sort(),
  );
  assert.deepEqual(
    content.fieldMaster.filter(field => field.fieldName === '已公示网站链接').map(field => field.fieldId).sort(),
    ['fieldGSURL', 'fieldGSURLZS'].sort(),
  );
  assert.deepEqual(
    content.fieldMaster.filter(field => field.fieldName === '单位').map(field => field.fieldId).sort(),
    ['fieldWorkSpace', 'fieldTZXXdw'].sort(),
  );
});
