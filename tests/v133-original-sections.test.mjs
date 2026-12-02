import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { extractFormSections } from '../src/form-sections.mjs';
import { fieldWorkflowPaths } from '../src/workflow-order.mjs';
import { buildBusinessContent } from '../src/business-content.mjs';
import { readFormSections } from '../src/form-sections.mjs';
import { stageProfile } from '../src/stage-pages.mjs';
import { generateCustom } from '../src/generate-custom.mjs';

const xsl = `<table xmlns:xd="http://schemas.microsoft.com/office/infopath/2003">
<tr><td colspan="2" style="background-color:#d8d8d8"><strong>4 津贴与待遇</strong></td></tr>
<tr><td><span id="CTRL1" xd:binding="my:a">A</span></td><td>值</td></tr>
<tr><td><span id="CTRL2" xd:binding="my:b">B</span></td><td>值</td></tr>
<tr><td rowspan="2" style="background-color:#f2f2f2"><font>5 缴费信息</font></td><td><span id="CTRL3" xd:binding="my:c">C</span></td></tr>
<tr><td><span id="CTRL4" xd:binding="my:d">D</span></td></tr>
</table>`;

test('原始 XSL 标题和顺序被逐字保留', () => {
  const sections = extractFormSections(xsl, 'v1', 'view1.xsl');
  assert.deepEqual([...new Map(sections.map(item => [item.formSectionTitle, item.sectionOrder]))], [
    ['4 津贴与待遇', 1], ['5 缴费信息', 2],
  ]);
  assert.deepEqual(sections.map(item => item.fieldId), ['a', 'b', 'c', 'd']);
});

test('条件分支与汇合点按 parallel/condition/join 建模', () => {
  const paths = fieldWorkflowPaths({
    nodes: [
      { id: '1', name: '申请', type: '办理' }, { id: 'g', name: '分流', type: '分流' },
      { id: 'a', name: '行政审核', type: '办理' }, { id: 'b', name: '党委审核', type: '办理' },
      { id: 'j', name: '汇合', type: '合并' }, { id: 'end', name: '完成', type: '办理' },
    ],
    transitions: [
      { source: '1', target: 'g', name: '提交' }, { source: 'g', target: 'a', name: 'split2' },
      { source: 'g', target: 'b', name: 'split1' }, { source: 'a', target: 'j', name: '通过' },
      { source: 'b', target: 'j', name: '通过' }, { source: 'j', target: 'end', name: 'result' },
    ],
  });
  assert.equal(paths.forks.length, 1);
  assert.equal(paths.forks[0].parallel, true);
  assert.equal(paths.forks[0].joinId, 'j');
  assert.equal(paths.forks[0].paths.length, 2);
  assert.ok(paths.forks[0].paths.every(p => p.condition === '并行办理'));
});

test('Z1775 第五章保持 95 个字段并保留真实标题与同名异 ID', async () => {
  const root = path.resolve('output/Z1775workbuddy');
  const bundlePath = path.join(root, 'normalized/bundle.json');
  if (!fs.existsSync(bundlePath)) return;
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  const sections = await readFormSections(root, bundle.views);
  const content = buildBusinessContent(bundle, await stageProfile(bundle.project), { sections });
  assert.equal(content.fieldMaster.length, 95);
  assert.equal(new Set(content.fieldMaster.map(field => field.fieldId)).size, 95);
  assert.deepEqual(content.fieldMaster.filter(field => field.fieldName === '单位').map(field => field.fieldId).sort(),
    ['fieldWorkSpace', 'fieldTZXXdw'].sort());
  assert.ok(sections.some(item => item.formSectionTitle === '团组成员（包括团长）'));
  assert.ok(content.fields.some(group => group.name === '基本信息'));
  assert.ok(content.fieldMaster.every(field => field.firstNodeOrder !== undefined &&
    field.branchCondition !== undefined && field.formSectionTitle && field.sourceView !== undefined));
});

test('实际 DOCX 使用三列表、重复原始标题并保留字段原子性', async () => {
  const root = path.resolve('output/Z1775workbuddy');
  const bundlePath = path.join(root, 'normalized/bundle.json');
  if (!fs.existsSync(bundlePath)) return;
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'infoplus-v133-'));
  try {
    for (const name of ['workflow-original.png', 'workflow-original.svg', 'workflow-original.json']) {
      await fs.promises.copyFile(path.join(root, name), path.join(dir, name));
    }
    await fs.promises.mkdir(path.join(dir, 'views'), { recursive: true });
    for (const view of bundle.views ?? []) {
      for (const panel of view.packageViews ?? []) {
        if (!panel.file || panel.file.includes('/') || panel.file.includes('\\')) continue;
        const from = path.join(root, 'views', view.id, 'source', panel.file);
        const to = path.join(dir, 'views', view.id, 'source', panel.file);
        if (fs.existsSync(from)) {
          await fs.promises.mkdir(path.dirname(to), { recursive: true });
          await fs.promises.copyFile(from, to);
        }
      }
    }
    const { docxPath } = await generateCustom(bundle, dir, undefined, { wordOnly: true });
    const inspected = path.join(dir, 'rendered');
    execFileSync(process.execPath, ['scripts/inspect-docx.mjs', docxPath, inspected], { stdio: 'pipe' });
    const report = JSON.parse(fs.readFileSync(path.join(inspected, 'report.json'), 'utf8'));
    const fieldTables = report.fieldTables;
    assert.ok(fieldTables.length >= 4);
    assert.ok(fieldTables.every(table => JSON.stringify(table.headers) === JSON.stringify(['字段名称', '字段类型', '字段说明'])));
    assert.ok(fieldTables.every(table => table.headerRepeats));
    const names = fieldTables.flatMap(table => table.rows.map(row => row[0]));
    assert.equal(names.length, 95);
    assert.equal(new Set(names).size, 92);
    assert.ok(!fieldTables.some(table => table.rows.some(row => /[、；;]/.test(row[0]) && row[0].includes('字段'))));
    assert.ok(!fs.existsSync(path.join(dir, 'requirements_custom.md')));
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});
