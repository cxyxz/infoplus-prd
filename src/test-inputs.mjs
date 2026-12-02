import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sensitiveContact = /phone|mobile|tel|手机|联系电话|联系方式|电话|短信/i;
const sensitiveIdentity = /身份证|证件号|护照号|工号/i;
const sensitiveNotify = /邮箱|email|mail|通知/i;
const operatorContact = /经办人|jbr|owner\s*phone|authorized person|本人联系电话|本人手机/i;

export function inputSensitivity(name = '', label = '') {
  const text = `${name} ${label}`;
  if (sensitiveContact.test(text)) return 'sensitive-contact';
  if (sensitiveIdentity.test(text)) return 'sensitive-identity';
  if (sensitiveNotify.test(text)) return 'sensitive-notify';
  return 'ordinary';
}

const anotherPerson = /母亲|父亲|配偶|子女|邀请|亲属|家人|紧急/;

export function usesIdentityContact(name = '', label = '') {
  if (inputSensitivity(name, label) !== 'sensitive-contact' || anotherPerson.test(`${name} ${label}`)) return false;
  return operatorContact.test(`${name} ${label}`) || /出访人|申请人|联系电话|电话号码|cellphone|phone number|手机号码/.test(`${name} ${label}`);
}

export function nonRoutableEmailFor(name = '', label = '') {
  if (inputSensitivity(name, label) !== 'sensitive-notify' || anotherPerson.test(`${name} ${label}`)) return '';
  if (!/出访人|经办人|本人|申请人/.test(`${name} ${label}`)) return '';
  return 'infoplus-debug@example.invalid';
}

export function describeMissingInput(name = '', label = '') {
  const sensitivity = inputSensitivity(name, label);
  if (sensitivity === 'ordinary') return { reason: 'requires-authorized-test-value', sensitivity };
  const purpose = sensitivity === 'sensitive-contact'
    ? '该字段会按手机号格式校验，可能触发短信或电话，只能使用已授权的测试号码。'
    : '该字段涉及真实个人信息或通知，只能使用已授权的测试数据。';
  return { reason: 'missing-authorized-input', sensitivity, purpose };
}

export function readAuthorizedTestConfig(project, directory) {
  const values = {};
  const files = [
    join(directory, 'raw', 'authorized-test-values.json'),
    join(fileURLToPath(new URL('..', import.meta.url)), 'config', 'workflow-inputs', `${project.code}-test.json`),
  ];
  for (const file of files) {
    let parsed;
    try { parsed = JSON.parse(readFileSync(file, 'utf8')); }
    catch { continue; }
    if (parsed.version && parsed.version !== project.version) continue;
    if (parsed.definitionId && parsed.definitionId !== project.workflowDefinitionId) continue;
    for (const [fieldId, item] of Object.entries(parsed.values ?? {})) {
      if (item?.authorized === true && typeof item.value === 'string' && item.value.trim())
        values[fieldId] = item.value.trim();
    }
  }
  if (process.env.INFOPLUS_TEST_PHONE) values.__platformPhone = process.env.INFOPLUS_TEST_PHONE.trim();
  return values;
}

export function valueForField(name, label, options = {}) {
  const configured = options.authorizedValues?.[name] ||
    (inputSensitivity(name, label) === 'sensitive-contact' ? options.authorizedValues?.__platformPhone : '');
  if (configured) return { value: configured, source: 'authorized-config' };
  const identityPhone = String(options.identity?.ownerPhone || '').trim();
  if (usesIdentityContact(name, label) && identityPhone)
    return { value: identityPhone, source: 'identity-profile' };
  const identityEmail = String(options.identity?.ownerEmail || '').trim();
  if (inputSensitivity(name, label) === 'sensitive-notify' && /出访人|经办人|本人|申请人/.test(`${name} ${label}`) && !anotherPerson.test(`${name} ${label}`))
    return identityEmail ? { value: identityEmail, source: 'identity-profile' } : { value: nonRoutableEmailFor(name, label), source: 'non-routable-test-email' };
  const reused = options.reusedValues?.[name];
  if (typeof reused === 'string' && reused.trim()) return { value: reused.trim(), source: 'existing-debug-input' };
  const current = options.currentValues?.[name];
  if (typeof current === 'string' && current.trim()) return { value: current.trim(), source: 'form-default' };
  return { value: '', ...describeMissingInput(name, label) };
}

export function missingAuthorizedBlock(errors = [], skipped = []) {
  const missing = skipped.filter(item => item.reason === 'missing-authorized-input');
  if (!missing.length) return null;
  const keys = new Set(missing.map(item => item.key));
  const others = errors.filter(item => item.visible && item.msg && !item.satisfied && !keys.has(item.key));
  if (others.length) return null;
  return missing.map(item => ({ fieldId: item.fieldId, label: item.label, purpose: item.purpose, sensitivity: item.sensitivity }));
}
