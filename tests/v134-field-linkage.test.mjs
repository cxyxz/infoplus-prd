import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { compareFieldStates, observedFieldRelations, staticFieldRelations } from '../src/field-relations.mjs';
import { performFieldTrials, planFieldTrials, probeDebugFieldLinkage } from '../src/debug-field-linkage.mjs';
import { enrichField, extractStaticControls } from '../src/field-options.mjs';
import { fieldReferencesForNode } from '../src/field-master-index.mjs';
import { generateCustom } from '../src/generate-custom.mjs';
import { linkageScreenshots } from '../src/screenshot-evidence.mjs';

const choice = (id, extra = {}) => ({ id, name: id, driver: true, visible: true, publicOptions: true, selected: '0',
  options: [{ value: '0', label: '否' }, { value: '1', label: '是' }], ...extra });
const when = (id, value = '1') => ({ fieldId: id, fieldName: id, operator: '=', value, label: '是' });

test('静态 XSN 的 AND 条件保留所有真实 ID，含 and 的选项值不被拆开，OR 不推断', () => {
  const xml = `<div xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:xd="http://schemas.microsoft.com/office/infopath/2003">
     <input xd:binding="my:choiceA"/><input xd:binding="my:choiceB"/>
     <xsl:if test="my:choiceA='1' and my:choiceB='A and B'"><input xd:binding="my:target" required="required"/></xsl:if>
     <xsl:if test="my:choiceA='1' or my:choiceB='1'"><input xd:binding="my:unknown"/></xsl:if>
    </div>`;
  const source = 'views/v1/source/view.xsl';
  const panels = [{ name: '实际视图', source, controls: extractStaticControls(xml, source) }];
  const fields = ['choiceA', 'choiceB', 'target', 'unknown'].map(id => enrichField({ id, name: id, viewId: 'v1' }, { panels, runtime: [] }));
  const relations = staticFieldRelations(fields);
  assert.deepEqual(relations.map(item => item.relationType).sort(), ['required', 'visibility']);
  for (const item of relations) {
    assert.equal(item.targetFieldId, 'target');
    assert.deepEqual(item.sourceFieldIds, ['choiceA', 'choiceB']);
    assert.equal(item.triggerCondition[1].value, 'A and B');
    assert.equal(item.verified, false);
    assert.equal(item.evidence.source, source);
  }
});

test('一个试验发现多目标、多种变化，同名字段仍按 ID 匹配，个人原值不进入证据', () => {
  const before = [{ id: 'target', name: '负责人', visible: false, required: null, editable: false, options: [],
    defaultValue: '', value: [''], attachmentRequirement: false, rowCount: 1, validation: [] },
  { id: 'sameName', name: '负责人', value: ['private@example.com'] },
  { id: 'unchanged', name: '负责人', value: ['same'] }];
  const after = [{ ...before[0], visible: true, required: true, editable: true,
    options: [{ value: 'new', label: '新增字典项' }], publicOptions: true, defaultValue: 'test',
    value: ['personal-data'], attachmentRequirement: true, rowCount: 2, validation: ['invalid'] },
  { ...before[1], value: [''] }, before[2]];
  const changes = compareFieldStates(before, after, [when('driver1'), when('driver2')]);
  assert.deepEqual(new Set(changes.map(item => item.relationType)), new Set([
    'visibility','required','editable','options','defaultValue','autoAssign','attachmentRequirement','subtable','validation','clearOrReset',
  ]));
  assert.equal(changes.find(item => item.relationType === 'clearOrReset').targetFieldId, 'sameName');
  assert.equal(changes.find(item => item.relationType === 'required').beforeState, null);
  assert.ok(changes.every(item => item.sourceFieldIds.length === 2 && item.targetFieldId !== 'unchanged'));
  assert.doesNotMatch(JSON.stringify(changes), /private@example|personal-data/);
  assert.equal(compareFieldStates([], after, [when('driver1')]).length, 0);
});

test('探测先尝试双条件，再分别核对单条件，原生多选只改变一个候选项', () => {
  const hints = [{ triggerCondition: [when('a'), when('b')] }];
  const rows = [choice('a'), choice('b'), choice('multi', { multi: true, selected: ['0'] })];
  const cases = planFieldTrials(rows, hints);
  assert.deepEqual(cases.map(items => items.map(item => item.fieldId)), [['a', 'b'], ['a'], ['b'], ['multi']]);
  assert.deepEqual(cases[3][0].value, ['0','1']);
});

test('恢复失败后停止其他试验，未恢复、前台或人工记录不计 Debug 实测', async () => {
  let source = '0', dependent = '', touched = 0;
  const adapter = {
    stable: async () => ({ rows: [choice('a', { selected: source }), choice('b'), { id:'target', value:[dependent] }] }),
    set: async (id, value) => { assert.equal(id, 'a'); source = value; if (value === '1') dependent = 'unrestorable'; touched++; },
    mark: () => 0, network: () => ({ responses: [] }), image: async () => null,
  };
  const result = await performFieldTrials(adapter, [], {});
  assert.equal(result.status, 'restore-failed');
  assert.equal(result.restored, false);
  assert.equal(touched, 2);
  assert.equal(result.trials.length, 1);
  assert.deepEqual(result.relations, []);
  const relation = { verified: true, evidence: { instanceId: 'test-id' }, verificationMethod: 'debug-state-comparison' };
  const event = { kind: 'field-linkage', restored: true, relations: [relation] };
  assert.deepEqual(observedFieldRelations({ runs: [
    { origin: 'manual-debug', instanceId: 'test-id', events: [event] },
    { origin: 'automatic-debug', instanceId: 'test-id', events: [{ ...event, restored: false }] },
    { origin: 'automatic-debug', instanceId: 'other-id', events: [event] },
    { origin: 'automatic-debug', instanceId: 'test-id', events: [event] },
  ] }), [relation]);
});

const chromePath = process.env.INFOPLUS_TEST_CHROME || (process.platform === 'win32'
  ? join(process.env.ProgramFiles ?? 'C:/Program Files', 'Google/Chrome/Application/chrome.exe')
  : ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync));
test('真实本地浏览器切换单选，等待异步 suggest、采集前后图、恢复并拦截写请求', {
  skip: !chromePath || !existsSync(chromePath), timeout: 22000,
}, async () => {
  const state = { instanceId: 'test-debug-instance', flowStepId: 20, nodeId: 'A', viewId: 'v1', definitionId: 'target-def' };
  const html = `<meta charset="utf-8">
   <div id="form_holder">
     <label><input type=radio name=radioList-want value=0 checked>否</label>
     <label><input type=radio name=radioList-want value=1>是</label>
     <label id=target hidden>审批负责人<input name=approver></label>
     <select name=course><option value=old>原选项</option></select>
     <label><input type=checkbox name=wouldSave>引发提交</label>
   </div>
   <script>
    window.$$={entity:{step:${JSON.stringify({ ...state, entryRelease: false, status: 1 })}, permission:{executable:true}, fields:{
     want:{bound:true,label:'是否需要审核',permission:'w',fieldChanging:true},
     approver:{bound:true,label:'审批负责人',permission:'w'},
     course:{bound:true,label:'类别',permission:'w',type:'Code'},
     wouldSave:{bound:true,label:'引发提交',permission:'w'},
    }}};
    const radios=document.querySelectorAll('input[type=radio]');
    const target=document.querySelector('#target');
    const approver=target.querySelector('input');
    const course=document.querySelector('select');
    for(const radio of radios) radio.onchange=async () => {
      const enabled=radio.value==='1';
      const payload=await fetch('/infoplus/interface/suggest?enabled='+enabled).then(res=>res.json());
      target.hidden=!enabled;
      approver.required=enabled;
      course.replaceChildren(new Option(payload.label,payload.value));
    };
    document.querySelector('[name=wouldSave]').onchange=()=>fetch('/infoplus/interface/doAction',{method:'POST'}).catch(()=>{});
   </script>`;
  let writes = 0, suggest = 0;
  const root = await mkdtemp(join(tmpdir(), 'infoplus-v134-browser-'));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: chromePath, headless: true, timeout: 6000 });
    const context = await browser.newContext();
    await context.route('**/*', async route => {
      const req = route.request();
      if (new URL(req.url()).pathname === '/infoplus/interface/suggest') {
        suggest++;
        const enabled = req.url().includes('true');
        await new Promise(resolve => setTimeout(resolve, 750));
        return route.fulfill({ json: enabled ? { value:'new', label:'异步新选项' } : { value:'old', label:'原选项' } });
      }
      if (req.method() === 'POST') { writes++; return route.fulfill({ status: 200 }); }
      return route.fulfill({ body: html, contentType: 'text/html; charset=utf-8' });
    });
    const page = await context.newPage();
    await page.goto('https://infoplus-fixture.invalid/infoplus/form/20/render');
    const report = await probeDebugFieldLinkage(page, root, state, [], ['fork:A']);
    assert.equal(report.restored, true);
    assert.equal(report.trials.find(attempt => attempt.conditions[0].fieldId === 'wouldSave').status, 'unverified');
    assert.equal(writes, 0);
    assert.equal(suggest, 2);
    assert.equal(await page.locator('input[value="0"]').isChecked(), true);
    assert.equal(await page.locator('#target').isVisible(), false);
    assert.equal(await page.locator('select').inputValue(), 'old');
    assert.deepEqual(report.relations.filter(item => item.targetFieldId === 'approver').map(item => item.relationType),
      ['visibility', 'required']);
    const candidates = report.relations.find(item => item.targetFieldId === 'course' && item.relationType === 'options');
    assert.equal(candidates.afterState.options[0].label, '异步新选项');
    assert.equal(candidates.branchId, 'fork:A');
    assert.equal(candidates.evidence.network[0].endpoint, '/infoplus/interface/suggest');
    const pairs = linkageScreenshots(report.relations);
    assert.equal(pairs.length, 1);
    assert.deepEqual(pairs[0].sourceFieldIds, ['want']);
    assert.deepEqual(pairs[0].targetFieldIds, ['approver','course']);
    assert.notDeepEqual(await readFile(join(root, pairs[0].beforeImage)), await readFile(join(root, pairs[0].afterImage)));
  } finally {
    await browser?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('字段名本身作为单选 name 时也能切换并恢复', { skip: !chromePath || !existsSync(chromePath), timeout: 22000 }, async () => {
  const state = { instanceId: 'test-debug-instance', flowStepId: 20, nodeId: 'A', viewId: 'v1', definitionId: 'target-def' };
  const html = `<meta charset="utf-8"><div id="form_holder">
    <label><input type=radio name=fieldGRXXSFBSH value="否" checked>否</label>
    <label><input type=radio name=fieldGRXXSFBSH value="是">是</label>
    <label id=extra hidden>补充说明<input name=fieldExtra></label></div>
    <script>
     window.$$={entity:{step:${JSON.stringify({ ...state, entryRelease:false, status:1 })}, permission:{executable:true}, fields:{
      fieldGRXXSFBSH:{bound:true,label:'是否博士后',permission:'w',fieldChanging:true},
      fieldExtra:{bound:true,label:'补充说明',permission:'w'}
     }}};
     for (const radio of document.querySelectorAll('input[type=radio]')) radio.onchange=()=>{
       document.querySelector('#extra').hidden = radio.value!=='是' || !radio.checked;
     };
    </script>`;
  const root = await mkdtemp(join(tmpdir(), 'infoplus-v20-radio-'));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: chromePath, headless: true, timeout: 6000 });
    const context = await browser.newContext();
    await context.route('**/*', route => route.fulfill({ body: html, contentType: 'text/html; charset=utf-8' }));
    const page = await context.newPage();
    await page.goto('https://infoplus-fixture.invalid/infoplus/form/20/render');
    const report = await probeDebugFieldLinkage(page, root, state, [], []);
    assert.equal(report.restored, true);
    assert.equal(report.classification, 'confirmed');
    assert.equal(report.relations.some(item => item.targetFieldId === 'fieldExtra' && item.relationType === 'visibility'), true);
    assert.equal(await page.locator('input[value="否"]').isChecked(), true);
    assert.equal(await page.locator('#extra').isVisible(), false);
  } finally {
    await browser?.close();
    await rm(root, { recursive: true, force: true });
  }
});
test('临时 DOCX 按节点、同级分支和真实标题组织三列表，保留唯一编号和联动说明', async () => {
  const root = await mkdtemp(join(tmpdir(), 'infoplus-v134-word-'));
  const node = (id, name, type = '办理') => ({ id, name, type, view: `v${id}`, actor: '办理人' });
  const edge = (source, target, name = '提交') => ({ id: `${source}-${target}`, source, target, name });
  const field = (id, name, v) => ({ id, name, viewId: v, view: v, usages: [{ kind: 'Text' }] });
  const rows = [
    field('driver', '是否需要审核', 'vstart'), field('target', '审核负责人', 'vstart'),
    field('left', '意见', 'va'), field('right', '意见', 'vb'), field('done', '办结说明', 'vend'),
    field('ambiguous', '未确认字段', 'shared'),
  ];
  const bundle = {
    project: { code: 'ZTEST', name: '临时联动验证', version: 'v1' },
    workflow: { nodes: [node('start','申请'), node('f','单位分流','分流'), node('a','同名审核'),
      node('b','同名审核'), node('j','审核汇合','合并'), node('end','办结')],
    transitions: [edge('start','f'),edge('f','a','党委'),edge('f','b','行政'),edge('a','j'),edge('b','j'),edge('j','end')] },
    views: ['vstart','va','vb','vend','shared'].map(id => ({ id, name: id, packageViews: [{ file: 'view.xsl' }] })),
    fields: rows, rules: [],
    fieldRelations: [{ ...compareFieldStates([{ id:'target', name:'审核负责人', visible:false }],
      [{ id:'target', name:'审核负责人', visible:true }], [when('driver')])[0],
      verified: true, verificationMethod: 'debug-state-comparison', nodeId:'start' }],
    debug: { runtime: { completedNodes: [], stages: [{ state:{ nodeId:'a', name:'同名审核' }, fields: [{ id:'driver', name:'是否需要审核',
      visible:true, permission:'w' }] }, { state:{ nodeId:'start', name:'申请' }, fields: [{ id:'driver', name:'是否需要审核',
        visible:true, permission:'w' }] }] } },
  };
  try {
    for (const view of bundle.views) {
      const dir = join(root,'views',view.id,'source');
      await mkdir(dir, { recursive:true });
      await writeFile(join(dir,'view.xsl'), `<table xmlns:xd="http://schemas.microsoft.com/office/infopath/2003">
        <tr><td colspan="2" style="background-color:#d8d8d8"><strong>1 原始标题</strong></td></tr>
        ${rows.filter(item => item.viewId === view.id).map(item => `<tr><td><span xd:binding="my:${item.id}">${item.name}</span></td><td>值</td></tr>`).join('')}
        </table>`);
    }
    const { docxPath } = await generateCustom(bundle, root);
    execFileSync(process.execPath, ['scripts/inspect-docx.mjs',docxPath,join(root,'inspected')], { stdio: 'pipe' });
    const report = JSON.parse(await readFile(join(root,'inspected','report.json'),'utf8'));
    const markdown = await readFile(join(root,'requirements_custom.md'),'utf8');
    assert.match(markdown, /节点：申请[\s\S]*?1 原始标题[\s\S]*?并行路径：单位分流[\s\S]*?同级路径：[\s\S]*?同级路径：[\s\S]*?审核汇合[\s\S]*?节点：办结[\s\S]*?节点归属待核实/);
    assert.ok(report.fieldTables.every(table => table.headers.length === 3 && table.headerRepeats));
    const startIndex = report.headings.findIndex(row => row.text === '节点：申请');
    assert.ok(startIndex >= 0);
    assert.equal(report.headings[startIndex + 1].level, report.headings[startIndex].level + 1);
    assert.match(report.headings[startIndex + 1].text, /^1 原始标题/);
    const lanes = report.headings.filter(row => row.text.startsWith('同级路径：'));
    assert.equal(lanes.length, 2);
    assert.equal(lanes[0].level, lanes[1].level);
    const fields = report.fieldTables.flatMap(table => table.rows);
    assert.equal(fields.length, rows.length);
    assert.equal(new Set(fields.map(row => row[2].split('；')[0])).size, rows.length);
    assert.equal(fields.filter(row => row[0] === '是否需要审核').length, 1);
    assert.equal(fields.filter(row => row[0] === '意见').length, 2);
    assert.match(fields.find(row => row[0] === '审核负责人')[2], /「是否需要审核」为「是」时本字段显示（Debug 已实测）/);
    const { buildBusinessContent } = await import('../src/business-content.mjs');
    const content = buildBusinessContent(bundle);
    assert.equal(fieldReferencesForNode(content.fieldMaster, '同名审核', [], 'a').relatedCount, 1);
    assert.equal(fieldReferencesForNode(content.fieldMaster, '同名审核', [], 'b').relatedCount, 0);
    assert.ok(!existsSync(join(root,'requirements.docx')));
  } finally {
    await rm(root, { recursive:true, force:true });
  }
});
