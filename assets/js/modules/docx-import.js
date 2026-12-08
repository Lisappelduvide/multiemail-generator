/**
 * DOCX 模板导入：上传 Word 文档 → 服务端解析 → 预览编辑 → 确认保存。
 *
 * 职责边界：
 * - 解析全部在服务端完成（/api/import-docx），本模块只做展示、编辑与提交。
 * - 保存复用现有 normalizeTemplate / validateTemplate / store.addTemplate
 *   流程，不建立第二套模板机制；确认前不写入任何正式数据。
 */
import * as api from '../api.js';
import * as store from '../core/store.js';
import * as storage from './storage.js';
import {
  normalizeTemplate, validateTemplate, placeholders,
  parseEmails, isValidEmail, KEY_RE
} from './template-engine.js';
import { toast } from '../../components/toast.js';
import { open as openModal, close as closeModal, isOpen } from '../../components/modal.js';
import { confirmDialog } from '../../components/confirm-dialog.js';

const STATUS_META = {
  auto: { text: '自动识别', cls: 'ok' },
  inferred: { text: '推断待确认', cls: 'warn' },
  unknown: { text: '未识别', cls: 'err' },
  dynamic: { text: '动态内容', cls: 'dyn' }
};

let parsed = null; // 最近一次服务端解析结果

function existingGroupNames() {
  return storage.getGroupNames()
    .concat(store.getTemplates().map((t) => t.group))
    .filter((g, i, arr) => g && g !== '未分组' && arr.indexOf(g) === i);
}

function fillGroupSuggestions(selected) {
  const datalist = document.getElementById('docxGroupSuggestions');
  datalist.textContent = '';
  const names = existingGroupNames();
  if (selected && !names.includes(selected)) names.unshift(selected);
  names.forEach((name) => {
    const option = document.createElement('option');
    option.value = name;
    datalist.appendChild(option);
  });
}

function showValidation(errs) {
  const box = document.getElementById('docxValidation');
  box.textContent = '';
  errs.forEach((msg) => {
    const div = document.createElement('div');
    div.className = 'err';
    div.textContent = msg;
    box.appendChild(div);
  });
  box.classList.add('has-errors');
}

function clearValidation() {
  const box = document.getElementById('docxValidation');
  box.textContent = '';
  box.classList.remove('has-errors');
}

function renderWarnings(list) {
  const box = document.getElementById('docxWarnings');
  box.textContent = '';
  (list || []).forEach((msg) => {
    const div = document.createElement('div');
    div.className = 'warn-line';
    div.textContent = msg;
    box.appendChild(div);
  });
}

function statusBadge(status) {
  const meta = STATUS_META[status] || STATUS_META.unknown;
  const badge = document.createElement('span');
  badge.className = `dxp-status dxp-${meta.cls}`;
  badge.textContent = meta.text;
  return badge;
}

function renderParams(params) {
  const box = document.getElementById('docxParamRows');
  box.textContent = '';
  (params || []).forEach((param) => {
    const row = document.createElement('div');
    row.className = 'dxp-row';

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'dxp-input dxp-label';
    labelInput.value = param.label || param.variable;
    labelInput.title = '参数显示名称（可编辑）';
    row.appendChild(labelInput);

    const varInput = document.createElement('input');
    varInput.type = 'text';
    varInput.className = 'dxp-input dxp-var';
    varInput.value = param.variable;
    varInput.title = '占位符标识符（可编辑；修改后需同步标题/正文）';
    row.appendChild(varInput);

    const loc = document.createElement('div');
    loc.className = 'dxp-loc';
    loc.textContent = (param.locations || []).map((l) => (l === 'subject' ? '标题' : '正文')).join('、') || '—';
    row.appendChild(loc);

    row.appendChild(statusBadge(param.status));

    const desc = document.createElement('div');
    desc.className = 'dxp-desc';
    desc.textContent = param.description || '—';
    desc.title = desc.textContent;
    row.appendChild(desc);

    box.appendChild(row);
  });
}

function renderEmailExtra(result) {
  const box = document.getElementById('docxEmailExtra');
  box.textContent = '';
  const lines = [];
  if (result.sender) {
    lines.push(`发件人（仅供核对）：${result.sender}。当前模板数据结构只保存 To/CC/BCC，发件人不写入模板。`);
  }
  if ((result.unclassifiedEmails || []).length) {
    lines.push(`未归类邮箱（待确认，未加入收件人）：${result.unclassifiedEmails.join('、')}`);
  }
  lines.forEach((text) => {
    const div = document.createElement('div');
    div.className = 'warn-line';
    div.textContent = text;
    box.appendChild(div);
  });
}

function render(result) {
  parsed = result;
  renderWarnings(result.warnings);
  renderEmailExtra(result);

  document.getElementById('docxTplName').value = result.name || '';
  document.getElementById('docxTplGroup').value = result.group || '';
  document.getElementById('docxTplSourcePath').value = result.sourcePath || '';
  document.getElementById('docxEmailTo').value = (result.emails.to || []).join('\n');
  document.getElementById('docxEmailCc').value = (result.emails.cc || []).join('\n');
  document.getElementById('docxEmailBcc').value = (result.emails.bcc || []).join('\n');
  document.getElementById('docxTplSubject').value = result.subject || '';
  document.getElementById('docxTplBody').value = result.body || '';

  fillGroupSuggestions(result.group);
  renderParams(result.params);
  clearValidation();
  openModal('docxImportModal');
}

/** 读取预览表单，转换为系统模板数据结构；返回 {template, errors} */
function collectTemplate() {
  const errors = [];
  const name = document.getElementById('docxTplName').value.trim();
  const group = document.getElementById('docxTplGroup').value.trim();
  const sourcePath = document.getElementById('docxTplSourcePath').value.trim();
  const subject = document.getElementById('docxTplSubject').value;
  const body = document.getElementById('docxTplBody').value;

  if (!name) errors.push('模板名称不能为空。');
  if (!subject.trim()) errors.push('邮件标题模板不能为空（文档中未识别到时请手动填写）。');
  if (!body.trim()) errors.push('邮件正文模板不能为空（文档中未识别到时请手动填写）。');

  const emails = {
    to: parseEmails(document.getElementById('docxEmailTo').value),
    cc: parseEmails(document.getElementById('docxEmailCc').value),
    bcc: parseEmails(document.getElementById('docxEmailBcc').value)
  };
  Object.entries(emails).forEach(([key, list]) => {
    const invalid = list.filter((v) => !isValidEmail(v));
    if (invalid.length) errors.push(`${key.toUpperCase()} 中存在格式不正确的邮箱：${invalid.join('、')}`);
  });

  // 参数表：用户可编辑的显示名称与标识符
  const seen = Object.create(null);
  const params = [];
  document.querySelectorAll('#docxParamRows .dxp-row').forEach((row, index) => {
    const variable = row.querySelector('.dxp-var').value.trim();
    const label = row.querySelector('.dxp-label').value.trim();
    if (!variable) {
      errors.push(`第 ${index + 1} 个参数缺少标识符。`);
      return;
    }
    if (!KEY_RE.test(variable)) {
      errors.push(`参数标识符“${variable}”无效：只能使用字母、数字和下划线，且不能以数字开头。`);
      return;
    }
    if (seen[variable]) {
      errors.push(`参数标识符重复：${variable}`);
      return;
    }
    seen[variable] = true;

    const source = (parsed.params || []).find((p) => p.label === label || p.variable === variable) || {};
    const isDynamic = source.status === 'dynamic' || source.kind === 'dynamic';
    params.push({
      variable,
      label: label || variable,
      type: 'dynamic',
      inputType: isDynamic ? 'textarea' : 'text',
      defaultValue: isDynamic ? '[Attach screenshot here]' : '',
      required: !isDynamic && (source.status === 'auto' || source.status === 'inferred'),
      options: []
    });
  });

  // 占位符与参数定义的一致性
  const missing = placeholders(subject, body).filter((key) => !seen[key]);
  if (missing.length) {
    errors.push(`存在未定义占位符：${missing.map((k) => `{{${k}}}`).join('、')}。请在参数列表中补充或修改正文。`);
  }

  const template = normalizeTemplate({
    name,
    group: group || '未分组',
    sourcePath,
    subject,
    body,
    emails,
    attachment: { enabled: false },
    params
  });
  return { template, errors };
}

async function confirmImport() {
  const { template, errors } = collectTemplate();
  if (errors.length) {
    showValidation(errors);
    toast(`无法导入：${errors[0]}`, 'error');
    return;
  }

  // 分组不存在 → 明确确认后才创建
  const group = template.group;
  if (group && group !== '未分组' && !existingGroupNames().includes(group)) {
    const ok = await confirmDialog({
      title: '创建新分组',
      message: `分组「${group}」当前不存在。确认导入后将自动创建该分组。`,
      okText: '确认创建'
    });
    if (!ok) return;
  }

  // 模板重名 → 自动改名，绝不覆盖已有模板
  let finalName = template.name;
  const names = new Set(store.getTemplates().map((t) => t.name));
  if (names.has(finalName)) {
    let i = 2;
    while (names.has(`${template.name}（导入${i}）`)) i++;
    const newName = `${template.name}（导入${i}）`;
    const ok = await confirmDialog({
      title: '模板名称重复',
      message: `已存在同名模板“${template.name}”。为避免覆盖，本次导入将保存为“${newName}”。`,
      okText: '确认导入'
    });
    if (!ok) return;
    finalName = newName;
  }
  template.name = finalName;

  store.setGroupFilter('__all__');
  store.addTemplate(template);
  closeModal('docxImportModal');
  toast(`模板“${finalName}”已导入`, 'success');
}

function pickFile(file) {
  if (!file) return;
  if (!/\.docx$/i.test(file.name)) {
    toast('仅支持导入 .docx 格式的 Word 文档，请重新选择。', 'error');
    return;
  }
  toast('正在解析 DOCX 文档…');
  api.importDocx(file)
    .then((data) => {
      const result = data && data.result;
      if (!result) throw new Error('服务端返回的解析结果为空。');
      render(result);
      toast(`解析完成：识别到 ${result.params.length} 个参数`, 'success');
    })
    .catch((error) => {
      toast(`导入失败：${error.message}`, 'error');
    });
}

export function init() {
  const button = document.getElementById('btnImportDocx');
  const input = document.getElementById('fileImportDocx');
  if (!button || !input) return;

  button.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    pickFile(input.files && input.files[0]);
    input.value = '';
  });
  document.getElementById('btnDocxConfirm').addEventListener('click', confirmImport);

  // 弹窗自身支持 Esc 关闭（modal.js 的 Esc 白名单不含本弹窗）
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen('docxImportModal')) closeModal('docxImportModal');
  });
}
