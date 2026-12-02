import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assertWorkflowIdentity } from '../src/project-input.mjs';
import { classifyLinkageProbe } from '../src/debug-field-linkage.mjs';
import { describeMissingInput, missingAuthorizedBlock, valueForField } from '../src/test-inputs.mjs';
import { testValueFor } from '../src/form-autofill.mjs';

const project = { code:'Z2029', name:'Z2029:外籍教职工因公临时出国、赴港澳审批', version:'20251128-112441', workflowDefinitionId:'def' };

test('拒绝把 Z2029 写入另一个流程目录', () => {
  assert.throws(() => assertWorkflowIdentity({ directory:'E:/infoplus/output/Z1778', project, query:'Z2029' }), /不一致/);
  assert.equal(assertWorkflowIdentity({ directory:'E:/infoplus/output/Z2029', project, query:'Z2029：外籍' }).code, 'Z2029');
});

test('电话没有授权值时只记缺口，普通文本仍可生成测试值', () => {
  const phone = valueForField('fieldJBRLXDH', '经办人联系电话');
  assert.equal(phone.value, '');
  assert.equal(phone.reason, 'missing-authorized-input');
  const fromIdentity = valueForField('fieldJBRLXDH', '经办人联系电话', { identity:{ ownerPhone:'13800000000' } });
  assert.equal(fromIdentity.source, 'identity-profile');
  assert.equal(fromIdentity.value, '13800000000');
  assert.equal(testValueFor('fieldJBRLXDH', '经办人联系电话', { identity:{ ownerPhone:'13800000000' } }), '13800000000');
  assert.equal(valueForField('fieldMQDH', '母亲电话', { identity:{ ownerPhone:'13800000000' } }).value, '');
  assert.equal(valueForField('fieldCGRLXDH', '出访人联系方式 Cellphone', { identity:{ ownerPhone:'13800000000' } }).source, 'identity-profile');
  assert.equal(valueForField('fieldGRXXYXDZ', '出访人联系邮箱').source, 'non-routable-test-email');
  assert.equal(testValueFor('fieldTZXXJFZE', '本次出访经费总额(万元)'), '1');
  const allowed = valueForField('fieldJBRLXDH', '经办人联系电话', { authorizedValues:{ fieldJBRLXDH:'13800000000' } });
  assert.equal(allowed.source, 'authorized-config');
  assert.equal(describeMissingInput('fieldRemark', '备注').sensitivity, 'ordinary');
  const missing = missingAuthorizedBlock(
    [{ key:'phone', visible:true, msg:'必填', satisfied:false }],
    [{ key:'phone', fieldId:'fieldJBRLXDH', label:'经办人联系电话', reason:'missing-authorized-input', purpose:'需要授权号码', sensitivity:'sensitive-contact' }],
  );
  assert.equal(missing[0].fieldId, 'fieldJBRLXDH');
});

test('静态联动规则不会被记成不存在', () => {
  assert.equal(classifyLinkageProbe({ hints:[{}], driverCount:0, plan:[], trials:[], relations:[] }), 'static-rules-untested');
  assert.equal(classifyLinkageProbe({ hints:[], driverCount:0, plan:[], trials:[], relations:[] }), 'no-candidate-identified');
  assert.equal(classifyLinkageProbe({ hints:[], driverCount:1, plan:[], trials:[], relations:[] }), 'candidate-not-operable');
  assert.equal(classifyLinkageProbe({ hints:[], driverCount:1, plan:[{}], trials:[{status:'no-observed-change'}], relations:[] }), 'tested-no-change');
  assert.equal(classifyLinkageProbe({ relations:[{}] }), 'confirmed');
});

test('生成器不再把 requirements.docx 写成正式成果', async () => {
  const source = await readFile('src/generate.mjs','utf8');
  assert.doesNotMatch(source, /requirements\.docx/);
  const writer = await readFile('scripts/v12-generate-workbuddy-words.mjs','utf8');
  assert.match(writer, /正式成果不能再使用 requirements\.docx/);
});
