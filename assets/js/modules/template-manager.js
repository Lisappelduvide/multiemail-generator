/**
 * Template Manager：模板列表、模板增删改以及模板编辑表单。
 */
import { on } from '../core/event-bus.js';
import * as store from '../core/store.js';
import * as storage from './storage.js';
import * as api from '../api.js';
import {
  placeholders, normalizeTemplate, validateTemplate, INPUT_TYPES, isFixedByVariable
} from './template-engine.js';
import { toast } from '../../components/toast.js';
import { open as openModal, close as closeModal } from '../../components/modal.js';
import { confirmDialog } from '../../components/confirm-dialog.js';
import { initEmailEditor } from '../../components/email-editor.js';

const emailEditor = initEmailEditor();

const TYPE_OPTIONS = [['dynamic', '动态输入'], ['fixed', '固定值']];
const INPUT_OPTIONS = [
  ['text', '文本框'], ['textarea', '多行文本'], ['number', '数字'], ['date', '日期'], ['select', '下拉选择']
];

function visibleTemplates() {
  const filter = store.getGroupFilter();
  const all = store.getTemplates();
  if (filter === '__all__') return all;
  if (filter === '__none__') return all.filter((t) => !t.group || t.group === '未分组');
  return all.filter((t) => t.group === filter);
}

function renderList() {
  const box = document.getElementById('templateList');
  if (!box) return;
  box.textContent = '';

  const visible = visibleTemplates();
  const count = document.getElementById('templateCount');
  if (count) {
    count.textContent = store.getGroupFilter() === '__all__'
      ? `${store.getTemplates().length} 个模板`
      : `显示 ${visible.length} / ${store.getTemplates().length} 个模板`;
  }

  if (!store.getTemplates().length) {
    box.innerHTML = '<div class="empty">暂无模板，请点击右上角“新建模板”。</div>';
    return;
  }
  if (!visible.length) {
    box.innerHTML = '<div class="empty">当前分组下没有模板。</div>';
    return;
  }

  visible.forEach((tpl) => {
    const item = document.createElement('div');
    item.className = 'tpl-item' + (tpl.id === store.getActiveId() ? ' active' : '');
    item.dataset.id = tpl.id;
    item.setAttribute('role', 'button');
    item.tabIndex = 0;

    const main = document.createElement('div');
    main.className = 'tpl-main';
    const name = document.createElement('div');
    name.className = 'tpl-name';
    name.textContent = tpl.name;
    const meta = document.createElement('div');
    meta.className = 'tpl-meta';
    const badge = document.createElement('span');
    badge.className = 'tpl-badge';
    badge.textContent = tpl.group || '未分组';
    meta.appendChild(badge);
    if (tpl.bundleId) {
      const bundleBadge = document.createElement('span');
      bundleBadge.className = 'tpl-badge bundle-badge';
      bundleBadge.textContent = '组';
      bundleBadge.title = tpl.bundleName || tpl.bundleId;
      meta.appendChild(bundleBadge);
    }
    const detail = document.createElement('span');
    const dynamic = tpl.params.filter((p) => p.type === 'dynamic').length;
    detail.textContent = `${dynamic} 动 / ${tpl.params.length - dynamic} 固`;
    meta.appendChild(detail);
    main.append(name, meta);
    item.appendChild(main);

    const links = document.createElement('div');
    links.className = 'tpl-links';
    if (tpl.sourcePath) {
      const openButton = document.createElement('button');
      openButton.type = 'button';
      openButton.className = 'tpl-open';
      openButton.dataset.path = tpl.sourcePath;
      openButton.textContent = '打开目录';
      openButton.title = `${tpl.sourcePath}\n（通过本地服务在 Windows 资源管理器中打开）`;
      links.appendChild(openButton);

      /* const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'tpl-copy-path';
      copy.dataset.path = tpl.sourcePath;
      copy.textContent = '复制路径';
      copy.title = '复制本地目录路径，便于粘贴到资源管理器地址栏';
      links.appendChild(copy); */
    }
    item.appendChild(links);
    box.appendChild(item);
  });
}

function attachmentEnabled() {
  const checked = document.querySelector('input[name="tplAttachmentEnabled"]:checked');
  return !!checked && checked.value === 'yes';
}

function syncAttachmentFields() {
  const fields = document.getElementById('attachmentFields');
  if (fields) fields.classList.toggle('hidden', !attachmentEnabled());
}

function loadAttachment(attachment) {
  const data = attachment || {};
  document.querySelectorAll('input[name="tplAttachmentEnabled"]').forEach((radio) => {
    radio.checked = radio.value === (data.enabled ? 'yes' : 'no');
  });
  document.getElementById('tplAttachmentDesc').value = data.description || '';
  document.getElementById('tplAttachmentPath').value = data.defaultPath || '';
  document.querySelectorAll('input[name="tplAttachmentMandatory"]').forEach((radio) => {
    radio.checked = radio.value === (data.mandatory ? 'yes' : 'no');
  });
  document.getElementById('tplAttachmentMultiple').checked = !!data.allowMultiple;
  syncAttachmentFields();
}

/** 浏览器可能把反斜杠规范成斜杠，这里统一为 Windows 路径分隔符 */
function normalizeLocalPath(value) {
  const text = String(value || '').trim();
  if (!text || !/^([A-Za-z]:[\\/]|[\\/]{1,2})/.test(text)) return text;
  const unc = /^[\\/]{2}/.test(text);
  const normalized = text.replace(/[\\/]+/g, '\\');
  return unc ? `\\${normalized}` : normalized;
}

function collectAttachment() {
  const mandatory = document.querySelector('input[name="tplAttachmentMandatory"]:checked');
  return {
    enabled: attachmentEnabled(),
    description: document.getElementById('tplAttachmentDesc').value.trim(),
    defaultPath: normalizeLocalPath(document.getElementById('tplAttachmentPath').value),
    mandatory: !!mandatory && mandatory.value === 'yes',
    allowMultiple: document.getElementById('tplAttachmentMultiple').checked
  };
}

function makeSelect(cls, options, value) {
  const sel = document.createElement('select');
  sel.className = cls;
  options.forEach(([v, label]) => {
    const op = document.createElement('option');
    op.value = v;
    op.textContent = label;
    sel.appendChild(op);
  });
  sel.value = value;
  return sel;
}

function makeText(cls, value, placeholder) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = cls;
  input.value = value == null ? '' : String(value);
  if (placeholder) input.placeholder = placeholder;
  return input;
}

function createParamRow(data) {
  const d = data || { variable: '', label: '', type: 'dynamic', inputType: 'text', defaultValue: '', required: false, options: [] };
  const row = document.createElement('div');
  row.className = 'pe-row';
  row.appendChild(makeText('pe-name', d.label, '例如：客户名称'));
  row.appendChild(makeText('pe-var', d.variable, '例如：customer'));
  row.appendChild(makeSelect('pe-type', TYPE_OPTIONS, d.type));
  row.appendChild(makeSelect('pe-inputType', INPUT_OPTIONS, d.inputType));

  const checkWrap = document.createElement('div');
  checkWrap.className = 'pe-check';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.className = 'pe-required';
  checkbox.checked = !!d.required;
  checkWrap.appendChild(checkbox);
  row.appendChild(checkWrap);

  row.appendChild(makeText('pe-default', d.defaultValue, '默认值'));
  row.appendChild(makeText('pe-options', (d.options || []).join(', '), '仅下拉选择使用，逗号分隔'));

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'pe-del';
  del.textContent = '删除';
  del.addEventListener('click', () => {
    const variable = row.querySelector('.pe-var').value.trim();
    row.remove();
    if (variable && placeholders(
      document.getElementById('tplSubject').value,
      document.getElementById('tplBody').value
    ).includes(variable)) {
      toast(`参数 {{${variable}}} 仍被模板引用，保存前需补回或移除引用`, 'warn');
    }
    clearEditorErrors();
  });
  row.appendChild(del);

  const typeSel = row.querySelector('.pe-type');
  const sync = () => {
    checkbox.disabled = typeSel.value === 'fixed';
    if (checkbox.disabled) checkbox.checked = false;
  };
  typeSel.addEventListener('change', sync);
  sync();
  return row;
}

function collectParams() {
  return Array.from(document.querySelectorAll('#paramEditor .pe-row')).map((row) => ({
    variable: row.querySelector('.pe-var').value.trim(),
    label: row.querySelector('.pe-name').value.trim(),
    type: row.querySelector('.pe-type').value,
    inputType: row.querySelector('.pe-inputType').value,
    defaultValue: row.querySelector('.pe-default').value,
    required: row.querySelector('.pe-required').checked,
    options: row.querySelector('.pe-options').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
  })).filter((p) => p.variable || p.label || p.defaultValue);
}

function clearEditorErrors() {
  const box = document.getElementById('editorValidation');
  if (!box) return;
  box.textContent = '';
  box.classList.remove('has-errors');
}

function showEditorErrors(errs) {
  const box = document.getElementById('editorValidation');
  box.textContent = '';
  errs.forEach((msg) => {
    const div = document.createElement('div');
    div.className = 'err';
    div.textContent = msg;
    box.appendChild(div);
  });
  box.classList.add('has-errors');
  toast(`保存失败：${errs[0]}`, 'error');
}

export function openEditor(id) {
  store.setEditorId(id || null);
  const tpl = id ? store.getTemplate(id) : null;
  document.getElementById('editorTitle').textContent = tpl ? `编辑模板 - ${tpl.name}` : '新建模板';
  document.getElementById('tplName').value = tpl ? tpl.name : '';
  document.getElementById('tplGroup').value = tpl && tpl.group !== '未分组' ? tpl.group : '';
  document.getElementById('tplSourcePath').value = tpl ? tpl.sourcePath : '';
  document.getElementById('tplBundleId').value = tpl ? tpl.bundleId : '';
  document.getElementById('tplBundleName').value = tpl ? tpl.bundleName : '';
  document.getElementById('tplSubject').value = tpl ? tpl.subject : '';
  document.getElementById('tplBody').value = tpl ? tpl.body : '';
  emailEditor.load(tpl ? tpl.emails : { to: [], cc: [], bcc: [] });
  loadAttachment(tpl ? tpl.attachment : null);

  const bundleList = document.getElementById('bundleSuggestions');
  bundleList.textContent = '';
  const bundlePairs = storage.getBundleNames();
  store.getTemplates().forEach((t) => {
    if (t.bundleId && !bundlePairs.some((b) => b.id === t.bundleId)) {
      bundlePairs.push({ id: t.bundleId, name: t.bundleName || t.bundleId });
    }
  });
  bundlePairs.forEach((bundle) => {
    const option = document.createElement('option');
    option.value = bundle.id;
    option.textContent = bundle.name;
    bundleList.appendChild(option);
  });

  const datalist = document.getElementById('groupSuggestions');
  datalist.textContent = '';
  storage.getGroupNames()
    .concat(store.getTemplates().map((t) => t.group))
    .filter((g, i, arr) => g && g !== '未分组' && arr.indexOf(g) === i)
    .forEach((g) => {
      const option = document.createElement('option');
      option.value = g;
      datalist.appendChild(option);
    });

  const box = document.getElementById('paramEditor');
  box.textContent = '';
  if (tpl) tpl.params.forEach((p) => box.appendChild(createParamRow(p)));
  clearEditorErrors();
  openModal('editorModal');
  document.getElementById('tplName').focus();
}

function detectPlaceholders() {
  const used = placeholders(
    document.getElementById('tplSubject').value,
    document.getElementById('tplBody').value
  );
  const existing = collectParams().map((p) => p.variable);
  const missing = used.filter((k) => !existing.includes(k));
  const box = document.getElementById('paramEditor');
  missing.forEach((k) => {
    const fixed = isFixedByVariable(k);
    box.appendChild(createParamRow({
      variable: k, label: k, type: fixed ? 'fixed' : 'dynamic',
      inputType: 'text', defaultValue: '', required: !fixed, options: []
    }));
  });
  clearEditorErrors();
  toast(missing.length ? `已添加 ${missing.length} 个缺失参数` : '所有占位符均已定义',
    missing.length ? 'success' : 'warn');
}

async function inferFromExamples() {
  const subjectInput = document.getElementById('tplSubject');
  const bodyInput = document.getElementById('tplBody');
  const subject = subjectInput.value;
  const body = bodyInput.value;
  if (!subject.trim() && !body.trim()) {
    toast('请先在邮件标题或正文里填入示例内容', 'warn');
    return;
  }

  const button = document.getElementById('btnInfer');
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = '推断中…';
  try {
    const data = await api.inferPlaceholders(subject, body);
    const result = data && data.result ? data.result : null;
    if (!result) throw new Error('服务端未返回推断结果');

    subjectInput.value = result.subject || '';
    bodyInput.value = result.body || '';

    const existing = collectParams().map((p) => p.variable);
    const box = document.getElementById('paramEditor');
    let added = 0;
    let inferred = 0;
    (Array.isArray(result.params) ? result.params : []).forEach((param) => {
      if (!param || !param.variable || existing.includes(param.variable)) return;
      const fixed = isFixedByVariable(param.variable);
      box.appendChild(createParamRow({
        variable: param.variable,
        label: param.label || param.variable,
        type: fixed ? 'fixed' : 'dynamic',
        inputType: 'text',
        defaultValue: param.example || '',
        required: !fixed,
        options: []
      }));
      existing.push(param.variable);
      added += 1;
      if (param.status === 'inferred' || param.status === 'unknown') inferred += 1;
    });

    clearEditorErrors();
    const hint = inferred ? `；其中 ${inferred} 个为推断值，请核对` : '';
    toast(`已改写标题/正文，新增 ${added} 个参数${hint}`, 'success');
  } catch (error) {
    toast(`推断失败：${error.message || error}`, 'error');
  } finally {
    button.disabled = false;
    button.textContent = '从示例推断占位符';
  }
}

function saveTemplate() {
  const name = document.getElementById('tplName').value.trim();
  const subject = document.getElementById('tplSubject').value;
  const body = document.getElementById('tplBody').value;
  const params = collectParams();
  const emails = emailEditor.collect();
  const errs = validateTemplate({ name, subject, body, params });
  if (emailEditor.invalidCount()) {
    errs.push(`邮箱配置中有 ${emailEditor.invalidCount()} 个地址格式不正确，请修正或删除。`);
  }
  if (errs.length) {
    showEditorErrors(errs);
    return;
  }

  const isEdit = !!store.getEditorId();
  const data = normalizeTemplate({
    id: isEdit ? store.getEditorId() : undefined,
    name,
    group: document.getElementById('tplGroup').value.trim() || '未分组',
    sourcePath: document.getElementById('tplSourcePath').value.trim(),
    bundleId: document.getElementById('tplBundleId').value.trim(),
    bundleName: document.getElementById('tplBundleName').value.trim(),
    subject, body, emails,
    attachment: collectAttachment(),
    params
  });

  if (isEdit) store.updateTemplate(data);
  else store.addTemplate(data);
  store.setEditorId(null);

  const visible = visibleTemplates();
  if (!visible.some((t) => t.id === data.id)) store.setGroupFilter('__all__');
  closeModal('editorModal');
  toast(isEdit ? '模板已更新' : '模板已创建', 'success');
}

function deleteTemplate() {
  const tpl = store.getActiveTemplate();
  if (!tpl) {
    toast('请先选择要删除的模板', 'warn');
    return;
  }
  confirmDialog({
    title: '删除模板',
    message: `确定删除模板“${tpl.name}”吗？该模板及其填写内容将被移除，此操作不可撤销。`,
    okText: '确认删除',
    danger: true
  }).then((ok) => {
    if (!ok) return;
    store.removeTemplate(tpl.id);
    toast('模板已删除', 'success');
  });
}

export function init() {
  renderList();
  on(store.EVENTS.TEMPLATES, renderList);
  on(store.EVENTS.ACTIVE, renderList);
  on(store.EVENTS.FILTER, renderList);

  document.getElementById('btnNew').addEventListener('click', () => openEditor(null));
  document.getElementById('btnEdit').addEventListener('click', () => {
    const tpl = store.getActiveTemplate();
    if (!tpl) { toast('请先创建并选择一个模板', 'warn'); return; }
    openEditor(tpl.id);
  });
  document.getElementById('btnDelete').addEventListener('click', deleteTemplate);
  document.getElementById('btnAddParam').addEventListener('click', () => {
    document.getElementById('paramEditor').appendChild(createParamRow(null));
  });
  document.getElementById('btnDetect').addEventListener('click', detectPlaceholders);
  document.getElementById('btnInfer').addEventListener('click', inferFromExamples);
  document.getElementById('btnSaveTemplate').addEventListener('click', saveTemplate);
  document.querySelectorAll('input[name="tplAttachmentEnabled"]').forEach((radio) => {
    radio.addEventListener('change', syncAttachmentFields);
  });

  const list = document.getElementById('templateList');
  list.addEventListener('click', (event) => {
    if (event.target.closest('.tpl-open, .tpl-copy-path')) return;
    const item = event.target.closest('.tpl-item');
    if (item) store.setActive(item.dataset.id);
  });
  list.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const item = event.target.closest('.tpl-item');
    if (!item || event.target.closest('.tpl-open, .tpl-copy-path')) return;
    event.preventDefault();
    store.setActive(item.dataset.id);
  });
}
