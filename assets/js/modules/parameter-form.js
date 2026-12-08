/**
 * Parameter Form：按模板组渲染“公共参数”与“本邮件专有参数”。
 */
import { on } from '../core/event-bus.js';
import * as store from '../core/store.js';
import * as bundles from './bundle-manager.js';
import { toast } from '../../components/toast.js';

function buildInput(param, value, key, bundleId) {
  const row = document.createElement('div');
  row.className = 'param-row';

  const label = document.createElement('label');
  label.className = 'param-label';
  label.textContent = param.label || param.variable;
  if (param.required) {
    const star = document.createElement('span');
    star.className = 'req';
    star.textContent = ' *';
    label.appendChild(star);
  }
  const tag = document.createElement('span');
  tag.className = 'param-key';
  tag.textContent = `{{${param.variable}}}`;
  label.appendChild(tag);
  row.appendChild(label);

  let input;
  if (param.inputType === 'textarea') {
    input = document.createElement('textarea');
    input.rows = 3;
  } else if (param.inputType === 'select') {
    input = document.createElement('select');
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '请选择';
    input.appendChild(placeholder);
    param.options.forEach((option) => {
      const op = document.createElement('option');
      op.value = option;
      op.textContent = option;
      input.appendChild(op);
    });
  } else {
    input = document.createElement('input');
    input.type = ['number', 'date'].includes(param.inputType) ? param.inputType : 'text';
  }
  input.className = 'param-input';
  input.dataset.key = key;
  input.dataset.bundle = bundleId || '';
  input.value = value;
  row.appendChild(input);
  return row;
}

function render() {
  const box = document.getElementById('paramForm');
  if (!box) return;
  box.textContent = '';
  const tpl = store.getActiveTemplate();

  if (!tpl) {
    box.innerHTML = '<div class="empty">请先创建并选择一个模板。</div>';
    return;
  }

  const bundle = bundles.bundleForEdit();
  const dynamic = tpl.params.filter((p) => p.type === 'dynamic');
  if (!dynamic.length) {
    box.innerHTML = '<div class="empty">该模板没有动态参数，预览结果可直接复制。</div>';
    return;
  }

  const sharedParams = bundle ? bundle.sharedParams : [];
  const ownParams = bundle
    ? dynamic.filter((p) => !bundles.isSharedKey(bundle, p.variable))
    : dynamic;

  if (bundle) {
    const hint = document.createElement('div');
    hint.className = 'param-section-hint';
    hint.textContent = `以下 ${sharedParams.length} 个参数为「${bundle.name}」公共参数，填写一次即用于组内 ${bundle.templates.length} 封邮件。`;
    box.appendChild(hint);
  }

  sharedParams.forEach((param) => {
    box.appendChild(buildInput(param, bundles.sharedValue(bundle, param), param.variable, bundle.id));
  });

  if (bundle && ownParams.length) {
    const hint = document.createElement('div');
    hint.className = 'param-section-hint sub';
    hint.textContent = '以下参数仅用于当前这封邮件：';
    box.appendChild(hint);
  }

  ownParams.forEach((param) => {
    box.appendChild(buildInput(param, bundles.ownValue(tpl, param), param.variable, ''));
  });
}

export function init() {
  render();
  on(store.EVENTS.TEMPLATES, render);
  on(store.EVENTS.ACTIVE, render);
  on(store.EVENTS.SHARED_VALUES, render);

  document.getElementById('paramForm').addEventListener('input', (event) => {
    const input = event.target.closest('.param-input');
    if (!input) return;
    if (input.dataset.bundle) {
      store.setSharedValue(input.dataset.bundle, input.dataset.key, input.value);
      return;
    }
    const tpl = store.getActiveTemplate();
    if (!tpl) return;
    store.setParamValue(tpl.id, input.dataset.key, input.value);
  });

  document.getElementById('btnResetValues').addEventListener('click', () => {
    const tpl = store.getActiveTemplate();
    if (!tpl) { toast('请先选择一个模板', 'warn'); return; }
    bundles.resetAll();
    render();
    toast(bundles.bundleForEdit() ? '已恢复公共参数与当前邮件参数的默认值' : '已恢复该模板的默认参数值', 'success');
  });
}
