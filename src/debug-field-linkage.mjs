import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isSuggest } from './option-evidence.mjs';
import { compareFieldStates } from './field-relations.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const equals = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Raw values stay in memory for comparisons and restoration. Never serialize this snapshot.
export function readLinkageForm({ expected }) {
  const form = window.$$?.entity;
  const step = form?.step;
  if (!step || String(step.flowStepId) !== String(expected.flowStepId) || step.instanceId !== expected.instanceId ||
      step.definitionId !== expected.definitionId || step.entryRelease !== false || step.status !== 1 ||
      form?.permission?.executable !== true) throw new Error('Debug step changed');
  const holder = document.querySelector('#form_holder') ?? document;
  const named = [...holder.querySelectorAll('[name], .infoplus_fileControl[id]')];
  const visible = control => !!control.getClientRects().length && getComputedStyle(control).visibility === 'visible';
  const rows = [];
  for (const [key, field] of Object.entries(form.fields ?? {})) {
    const id = field.name || key;
    if (!field.bound || !/^(?!_VAR_)[\w.-]{1,128}$/i.test(id)) continue;
    const controls = named.filter(el => [id, `radioList-${id}`].includes(el.getAttribute('name')) ||
      el.getAttribute('name')?.startsWith(`${id}_`) || el.id === `file_${id}`);
    const ui = el => el.tagName === 'SELECT' && el.nextElementSibling?.matches('.select2') ? el.nextElementSibling : el;
    const displayed = controls.filter(el => visible(ui(el)));
    const writable = el => !el.disabled && !el.readOnly && ui(el).getAttribute('aria-disabled') !== 'true' &&
      el.getAttribute('aria-readonly') !== 'true' && !el.closest('.infoplus_readonly, .infoplus_labelControlContainer');
    const permission = typeof field.permission === 'string' ? field.permission.includes('w') : null;
    const editable = displayed.length ? permission !== false && displayed.some(writable) : null;
    const validation = displayed.flatMap(el => {
      const key = el.id && CSS.escape(`${el.id}formError`);
      return key && document.querySelector(`.${key}`)?.getClientRects().length ? ['invalid'] : [];
    });
    const required = displayed.length ? field.notNull === true || displayed.some(el =>
      el.required || el.getAttribute('aria-required') === 'true' || /validate\[[^\]]*\brequired\b/.test(String(el.className))) : null;
    const inputs = controls.filter(el => el.matches('select,textarea,input:not([type=hidden],[type=file],[type=password],[type=button],[type=submit])'));
    const select = inputs.length === 1 && inputs[0].tagName === 'SELECT' ? inputs[0] : null;
    const radios = inputs.length > 0 && inputs.every(el => el.type === 'radio' && (el.name === `radioList-${id}` || el.name === id));
    const checkbox = inputs.length === 1 && inputs[0].type === 'checkbox' ? inputs[0] : null;
    const scalar = inputs.length === 1 && inputs[0].matches('input[type=date],input[type=number],input[type=range]') ? inputs[0] : null;
    const labelOf = el => el.labels?.[0]?.textContent?.trim() || el.getAttribute('aria-label') ||
      (el.nextSibling?.nodeType === 3 ? el.nextSibling.nodeValue.trim() : '');
    const checkboxGroup = inputs.length > 1 && inputs.every(el => el.type === 'checkbox' && el.name === id);
    const options = select ? [...select.options].filter(option => !option.disabled && !option.parentElement?.disabled)
      .map(option => ({ value: option.value, label: option.textContent.trim() })) :
      radios || checkboxGroup ? inputs.filter(writable).map(el => ({ value: el.value, label: labelOf(el) })) :
      checkbox ? [{ value: 'false', label: '未勾选' }, { value: 'true', label: '勾选' }] : null;
    const publicOptions = !/^(?:User|Organi[sz]e|Department|Person)/i.test(field.type ?? '') &&
      !/人员|成员|部门|单位|工号|证件|账号|联系方式|姓名/i.test(field.label ?? '');
    const dataValue = form.data?.[id];
    // Bound model values matter for label-only controls and controls not yet rendered.
    const value = inputs.length ? inputs.flatMap(el => {
      if (el.type === 'radio' || el.type === 'checkbox') return el.checked ? [el.value] : [];
      if (el.multiple) return [...el.selectedOptions].map(option => option.value);
      return [el.value];
    }) : [dataValue == null ? '' : typeof dataValue === 'object' ? JSON.stringify(dataValue) : String(dataValue)];
    const multi = Boolean(checkboxGroup || select?.multiple);
    const selected = multi ? [...value].sort() : checkbox ? String(checkbox.checked) :
      radios ? inputs.find(el => el.checked)?.value : select ? select.value : scalar?.value;
    const exactNative = select && select.name === id && ui(select) === select ||
      checkbox && checkbox.name === id || scalar && scalar.name === id || checkboxGroup || radios;
    const driver = exactNative && editable && selected != null && (options || (scalar && selected !== ''));
    const attachment = field.type === 'File' || controls.some(el => el.classList.contains('infoplus_fileControl'));
    const repeated = Number(field.repeatDepth) > 0;
    rows.push({ id, name: field.label || field.description || id, type: field.type, visible: displayed.length > 0,
      required, editable, options, value, defaultValue: field.initialValue == null ? null : String(field.initialValue),
      attachmentRequirement: attachment ? required : null, rowCount: repeated ? inputs.length : null, validation,
      driver: !!driver && !repeated, blockedDriver: !!(select && ui(select) !== select && editable && !repeated), selected, multi, inputType: scalar?.type, fieldChanging: field.fieldChanging === true,
      publicOptions, eventHint: inputs.some(el => el.hasAttribute('onchange') || el.hasAttribute('onblur')),
    });
  }
  return { rows, serviceWorker: !!navigator.serviceWorker?.controller, dialog: !!document.querySelector('.dialog.display') };
}

export function planFieldTrials(rows, hints = [], limit = 4) {
  const drivers = new Map(rows.filter(row => row.driver && row.visible).map(row => [row.id, row]));
  const single = (row, option) => ({ fieldId: row.id, fieldName: row.name, operator: '=', value: option.value,
    label: row.publicOptions ? (option.label || option.value) : '测试候选（已脱敏）', publicValue: row.publicOptions });
  const trials = new Map();
  const add = conditions => {
    if (!conditions.some(item => !equals(drivers.get(item.fieldId).selected, item.value))) return;
    const key = JSON.stringify(conditions.map(item => [item.fieldId, item.value]).sort());
    if (!trials.has(key)) trials.set(key, conditions);
  };
  for (const hint of hints) {
    const conditions = hint.triggerCondition ?? [];
    if (new Set(conditions.map(item => item.fieldId)).size !== conditions.length) continue;
    const test = conditions.map(item => {
      const row = drivers.get(item.fieldId);
      if (!row || row.multi) return;
      const match = item.operator === '!=' ? option => option.value !== String(item.value) :
        option => option.value === String(item.value);
      const option = row.options?.find(match) ?? (!row.options && item.operator === '=' &&
        (/^-?\d+(?:\.\d+)?$/.test(String(item.value)) || /^\d{4}-\d{2}-\d{2}$/.test(String(item.value))) ?
        { value: String(item.value) } : null);
      return option && single(row, option);
    });
    if (test.length && test.every(Boolean)) {
      add(test);
      // Check representative controls against the baseline as well as the combination.
      if (test.length > 1) for (const candidate of test) add([candidate]);
    }
  }
  const ordered = [...drivers.values()].sort((a, b) =>
    Number(b.fieldChanging || b.eventHint) - Number(a.fieldChanging || a.eventHint));
  for (const row of ordered) {
    if (!row.publicOptions && !row.fieldChanging && !row.eventHint) continue;
    if (row.multi) {
      const option = row.options?.find(item => item.value && !row.selected.includes(item.value));
      if (option) {
        const values = [...row.selected, option.value].sort();
        const label = row.options.filter(item => values.includes(item.value)).map(item => item.label || item.value).join('、');
        add([single(row, { value: values, label })]);
      }
      continue;
    }
    const alternative = row.options?.find(option => option.value && option.value !== row.selected);
    if (alternative) add([single(row, alternative)]);
  }
  return [...trials.values()].slice(0, limit);
}

export async function stableFieldSnapshot(read, activity, { timeoutMs = 4000, quietMs = 600, pollMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let signature, stableAt;
  while (Date.now() < deadline) {
    const value = await read();
    const next = JSON.stringify(value);
    const network = activity();
    if (signature !== next || network.pending) stableAt = Date.now();
    signature = next;
    if (!network.pending && Date.now() - Math.max(stableAt, network.last) >= quietMs) return value;
    await delay(pollMs);
  }
  throw new Error('动态表单未在时限内稳定');
}

export function classifyLinkageProbe({ hints = [], driverCount = 0, blockedDriverCount = 0, plan = [], trials = [], relations = [] } = {}) {
  if (relations.length) return 'confirmed';
  if (trials.some(item => item.status === 'no-observed-change')) return 'tested-no-change';
  if (trials.some(item => item.status === 'unverified' || item.status === 'restore-failed')) return 'candidate-not-operable';
  if (hints.length && !plan.length) return 'static-rules-untested';
  if ((driverCount || blockedDriverCount) && !plan.length) return 'candidate-not-operable';
  if (!hints.length && !driverCount && !blockedDriverCount) return 'no-candidate-identified';
  return 'no-safe-candidate';
}

export async function performFieldTrials(adapter, hints, context) {
  const baseline = await adapter.stable();
  if (baseline.serviceWorker || baseline.dialog) return { status: 'unsupported-page-state', restored: true, relations: [], trials: [] };
  const plan = planFieldTrials(baseline.rows, hints);
  const relations = [], trials = [];
  for (const [index, conditions] of plan.entries()) {
    const safeConditions = conditions.map(({ publicValue, ...condition }) =>
      publicValue ? condition : { ...condition, value: '已脱敏' });
    const attempt = { conditions: safeConditions, status: 'not-observed' };
    trials.push(attempt);
    let beforeImage, afterImage, observed, network, mark;
    let touched = false;
    try {
      beforeImage = await adapter.image();
      mark = adapter.mark();
      for (const condition of conditions) {
        if (equals(baseline.rows.find(row => row.id === condition.fieldId).selected, condition.value)) continue;
        touched = true;
        await adapter.set(condition.fieldId, condition.value);
      }
      const after = await adapter.stable();
      if (after.dialog || !conditions.every(item => after.rows.some(row => row.id === item.fieldId && equals(row.selected, item.value))))
        throw new Error('条件未生效');
      network = adapter.network(mark);
      if (network.blocked) throw new Error('联动期间有请求未获准执行');
      if (network.failed) throw new Error('选项请求未获成功响应');
      observed = compareFieldStates(baseline.rows, after.rows, safeConditions, context);
      if (observed.length) afterImage = await adapter.image();
      attempt.status = observed.length ? 'observed' : 'no-observed-change';
    } catch (error) {
      attempt.status = 'unverified';
      attempt.reason = String(error?.message || 'unknown').slice(0, 160);
    } finally {
      if (touched) {
        try {
          const after = await adapter.stable();
          for (const item of conditions.slice().reverse()) {
            const original = baseline.rows.find(row => row.id === item.fieldId).selected;
            if (!after.rows.some(row => row.id === item.fieldId && equals(row.selected, original)))
              await adapter.set(item.fieldId, original);
          }
          const firstRestore = await adapter.stable();
          // A cleared dependent choice can be restored when its baseline option returns.
          for (const row of baseline.rows.filter(row => row.driver)) {
            const now = firstRestore.rows.find(item => item.id === row.id);
            if (now?.driver && !equals(now.selected, row.selected)) await adapter.set(row.id, row.selected);
          }
          const restored = await adapter.stable();
          if (!equals(restored.rows, baseline.rows) || restored.dialog) throw new Error('基准状态变化');
        } catch {
          attempt.status = 'restore-failed';
          return { status: 'restore-failed', restored: false, relations: [], trials };
        }
      }
    }
    if (attempt.status !== 'observed') continue;
    const evidence = { ...context.evidence, sourceFieldIds: safeConditions.map(item => item.fieldId),
      targetFieldIds: [...new Set(observed.map(item => item.targetFieldId))], network: network.responses };
    if (beforeImage && afterImage) {
      try { Object.assign(evidence, await adapter.saveImages(index, beforeImage, afterImage)); }
      catch { attempt.screenshot = 'unavailable'; }
    }
    relations.push(...observed.map(item => ({ ...item, evidence, verified: true,
      verificationMethod: 'debug-state-comparison' })));
  }
  const driverCount = baseline.rows.filter(row => row.driver && row.visible).length;
  const blockedDriverCount = baseline.rows.filter(row => row.blockedDriver && row.visible).length;
  const classification = classifyLinkageProbe({ hints, driverCount, blockedDriverCount, plan, trials, relations });
  return { status: plan.length ? 'tested' : classification, classification, restored: true, relations, trials,
    staticHintCount: hints.length, driverCount, blockedDriverCount };
}


export async function probeDebugFieldLinkage(page, directory, state, hints, branchIds = []) {
  const origin = new URL(page.url()).origin;
  const requests = new Set(), trace = [];
  let last = Date.now(), blocked = 0, nativeDialog = 0, failed = 0;
  const observeRequest = request => {
    if (['xhr', 'fetch'].includes(request.resourceType())) { requests.add(request); last = Date.now(); }
  };
  const finishRequest = request => { if (requests.delete(request)) last = Date.now(); };
  const failRequest = request => {
    if (requests.has(request)) failed++;
    finishRequest(request);
  };
  const onDialog = dialog => { nativeDialog++; return dialog.dismiss().catch(() => {}); };
  const observeResponse = response => {
    const url = URL.parse(response.url());
    if (url?.origin === origin && isSuggest(url)) trace.push({ endpoint: url.pathname, http: response.status() });
  };
  const guard = route => {
    const request = route.request(), url = URL.parse(request.url()), method = request.method();
    const read = url?.origin === origin && (isSuggest(url) && ['GET', 'POST'].includes(method) ||
      ['GET', 'HEAD'].includes(method) && /\/(?:listCodes|getFormFields|getFormControls)\/*$/i.test(url.pathname));
    const asset = ['stylesheet', 'image', 'font', 'script'].includes(request.resourceType()) &&
      url?.origin === origin && method === 'GET' && /\.(?:css|m?js|woff2?|ttf|png|svg|jpe?g|gif|webp)$/i.test(url.pathname);
    if (read || asset) return route.fallback();
    blocked++;
    return route.abort();
  };
  const adapter = {
    stable: () => stableFieldSnapshot(() => page.evaluate(readLinkageForm, { expected: state }),
      () => ({ pending: requests.size, last })),
    async set(id, value) {
      // Each trial writes only a uniquely bound control already present in the verified template.
      const from = page.locator(`input[type="radio"][name="radioList-${id}"], input[type="radio"][name="${id}"]`).filter({ visible: true });
      if (await from.count()) {
        const choices = await from.all();
        for (const choice of choices) {
          if (await choice.getAttribute('value') !== value) continue;
          await choice.check({ timeout: 2000 });
          await choice.evaluate((el, next) => {
            const control = window.jQuery?.(el).data('controlObject');
            if (typeof control?.setValue === 'function') control.setValue(next);
            window.jQuery?.(el).trigger('change');
          }, value).catch(() => {});
          return;
        }
        throw new Error('未找到明确的单选项');
      }
      const control = page.locator(`select[name="${id}"],input[name="${id}"]`).filter({ visible: true });
      if (Array.isArray(value) && await control.count() > 1) {
        for (const option of await control.all()) {
          if (await option.getAttribute('type') !== 'checkbox') throw new Error('复选组控件不匹配');
          await option.setChecked(value.includes(await option.inputValue()), { timeout: 2000 });
        }
        return;
      }
      if (await control.count() !== 1 || !await control.isEnabled()) throw new Error('控件不唯一或不可编辑');
      const kind = await control.evaluate(el => el.tagName === 'SELECT' ? 'select' : el.type);
      if (kind === 'select') await control.selectOption((Array.isArray(value) ? value : [value]).map(item => ({ value: item })), { timeout: 2000 });
      else if (kind === 'checkbox') await control.setChecked(value === 'true', { timeout: 2000 });
      else if (['date', 'number', 'range'].includes(kind)) {
        await control.fill(value, { timeout: 2000 });
        await control.blur({ timeout: 2000 });
      } else throw new Error('该控件不支持可恢复探测');
    },
    mark: () => ({ blocked, nativeDialog, failed, responses: trace.length }),
    network: mark => ({ blocked: blocked !== mark.blocked || nativeDialog !== mark.nativeDialog, responses: trace.slice(mark.responses),
      failed: failed !== mark.failed || trace.slice(mark.responses).some(row => row.http >= 400) }),
    image: () => {
      const masks = page.locator('input:not([type=radio],[type=checkbox]), textarea, select, .select2-selection__rendered, .infoplus_labelControlContainer, .infoplus_labelControl, .infoplus_fileControl, #command_holder, .commandBar_helper, [id*=entrust], [id*=history], [id*=History], [id*=user], [id*=User], .form_remark_title, .color_b2');
      return page.screenshot({ fullPage: true, animations: 'disabled', mask: [masks], maskColor: '#dce3eb', timeout: 3500 })
        .catch(() => undefined);
    },
    async saveImages(index, before, after) {
      const folder = `debug-evidence/${state.nodeId}/field-linkage`;
      if (!/^[\w-][\w.-]*$/.test(String(state.nodeId)) || !/^\d+$/.test(String(state.flowStepId))) throw new Error('节点编号无效');
      await mkdir(join(directory, folder), { recursive: true });
      const base = `${folder}/${state.flowStepId}-${index + 1}`;
      const beforeImage = `${base}-before.png`, afterImage = `${base}-after.png`;
      await writeFile(join(directory, beforeImage), before);
      await writeFile(join(directory, afterImage), after);
      return { beforeImage, afterImage };
    },
  };
  await page.route('**/*', guard);
  page.on('request', observeRequest);
  page.on('requestfinished', finishRequest);
  page.on('requestfailed', failRequest);
  page.on('response', observeResponse);
  page.on('dialog', onDialog);
  try {
    return await performFieldTrials(adapter, hints, { nodeId: String(state.nodeId), viewId: state.viewId,
      branchIds, branchId: branchIds.at(-1) ?? null,
      evidence: { instanceId: state.instanceId, flowStepId: state.flowStepId, source: '后台 Debug 字段切换前后对比' } });
  } finally {
    page.off('request', observeRequest);
    page.off('requestfinished', finishRequest);
    page.off('requestfailed', failRequest);
    page.off('response', observeResponse);
    page.off('dialog', onDialog);
    await page.unroute('**/*', guard);
  }
}
