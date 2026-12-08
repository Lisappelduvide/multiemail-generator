/**
 * Import / Export：模板配置的 JSON 校验、导出与导入。
 */
import * as store from '../core/store.js';
import {
  placeholders, normalizeTemplate, KEY_RE, INPUT_TYPES, isFixedByVariable
} from './template-engine.js';
import { toast } from '../../components/toast.js';
import { importDialog } from '../../components/import-dialog.js';
import { confirmDialog } from '../../components/confirm-dialog.js';

/** 校验导入数据，返回规范化模板数组；失败时抛出可读错误 */
export function validateImportData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('JSON 根节点必须是对象。');
  }
  const arr = data.templates;
  if (!Array.isArray(arr)) throw new Error('缺少 templates 数组。');
  if (!arr.length) throw new Error('templates 数组为空。');

  return arr.map((raw, i) => {
    const tag = `第 ${i + 1} 个模板`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${tag}格式无效。`);
    if (typeof raw.name !== 'string' || !raw.name.trim()) throw new Error(`${tag}缺少模板名称。`);
    if (typeof raw.subject !== 'string' || !raw.subject.trim()) throw new Error(`${tag}缺少邮件标题模板。`);
    if (typeof raw.body !== 'string' || !raw.body.trim()) throw new Error(`${tag}缺少邮件正文模板。`);

    const rawParams = raw.params === undefined ? [] : raw.params;
    if (!Array.isArray(rawParams)) throw new Error(`${tag}的 params 必须是数组。`);

    const seen = Object.create(null);
    const params = rawParams.map((p, j) => {
      const tag2 = `${tag}的第 ${j + 1} 个参数`;
      if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error(`${tag2}格式无效。`);
      const variable = String(p.variable || p.key || '');
      if (!KEY_RE.test(variable)) throw new Error(`${tag2}的标识符无效：${variable}`);
      if (seen[variable]) throw new Error(`${tag2}标识符重复：${variable}`);
      seen[variable] = true;
      const inputType = INPUT_TYPES.includes(p.inputType) ? p.inputType : 'text';
      if (inputType === 'select' && (!Array.isArray(p.options) || !p.options.length)) {
        throw new Error(`${tag2}为下拉选择但缺少 options。`);
      }
      return {
        variable,
        label: p.label == null || String(p.label) === '' ? variable : String(p.label),
        type: isFixedByVariable(variable) ? 'fixed' : (p.type === 'fixed' ? 'fixed' : 'dynamic'),
        inputType,
        defaultValue: p.defaultValue == null ? '' : String(p.defaultValue),
        required: isFixedByVariable(variable) ? false : !!p.required,
        options: Array.isArray(p.options) ? p.options.map(String) : []
      };
    });

    const missing = placeholders(raw.subject, raw.body).filter(
      (key) => !params.some((p) => p.variable === key)
    );
    if (missing.length) {
      throw new Error(`${tag}存在未定义占位符：${missing.map((k) => `{{${k}}}`).join('、')}`);
    }

    return normalizeTemplate({
      name: raw.name.trim(),
      group: raw.group == null ? '未分组' : String(raw.group),
      bundleId: raw.bundleId == null ? '' : String(raw.bundleId),
      bundleName: raw.bundleName == null ? '' : String(raw.bundleName),
      sourcePath: raw.sourcePath == null ? '' : String(raw.sourcePath),
      subject: raw.subject, body: raw.body,
      emails: raw.emails && typeof raw.emails === 'object' ? raw.emails : { to: [], cc: [], bcc: [] },
      attachment: raw.attachment && typeof raw.attachment === 'object' ? raw.attachment : {},
      params
    });
  });
}

export function exportConfig() {
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    templates: store.getTemplates().map((t) => ({
      name: t.name, group: t.group, bundleId: t.bundleId, bundleName: t.bundleName,
      sourcePath: t.sourcePath, subject: t.subject, body: t.body, emails: t.emails,
      attachment: t.attachment,
      params: t.params.map((p) => ({
        variable: p.variable, label: p.label, type: p.type, inputType: p.inputType,
        defaultValue: p.defaultValue, required: p.required, options: p.options
      }))
    }))
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  anchor.href = url;
  anchor.download = `邮件模板配置_${stamp}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`已导出 ${store.getTemplates().length} 个模板`, 'success');
}

function applyImport(templates) {
  importDialog(templates.length).then((mode) => {
    if (!mode) return;

    if (mode === 'replace') {
      confirmDialog({
        title: '确认替换全部模板',
        message: `当前 ${store.getTemplates().length} 个模板将被永久删除，并导入 ${templates.length} 个新模板。此操作不可撤销。`,
        okText: '确认替换',
        danger: true
      }).then((ok) => {
        if (!ok) return;
        store.setGroupFilter('__all__');
        store.replaceTemplates(templates, templates[0].id);
        toast(`已替换全部模板，共 ${templates.length} 个`, 'success');
      });
      return;
    }

    store.setGroupFilter('__all__');
    const names = Object.create(null);
    store.getTemplates().forEach((t) => { names[t.name] = true; });
    templates.forEach((template) => {
      let name = template.name;
      let i = 1;
      while (names[name]) {
        name = `${template.name}（导入${i}）`;
        i++;
      }
      names[name] = true;
      store.addTemplate(Object.assign({}, template, { name }), false);
    });
    store.setActive(templates[templates.length - 1].id);
    toast(`已追加导入 ${templates.length} 个模板`, 'success');
  });
}

function readImportFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let data;
    try {
      data = JSON.parse(String(reader.result));
    } catch (e) {
      toast('导入失败：文件不是有效的 JSON', 'error');
      return;
    }
    try {
      applyImport(validateImportData(data));
    } catch (e) {
      toast(`导入失败：${e.message}`, 'error');
    }
  };
  reader.onerror = () => toast('导入失败：无法读取文件', 'error');
  reader.readAsText(file, 'utf-8');
}

export function init() {
  document.getElementById('btnExport').addEventListener('click', exportConfig);
  document.getElementById('btnImport').addEventListener('click', () => {
    document.getElementById('fileImport').click();
  });
  document.getElementById('fileImport').addEventListener('change', (event) => {
    readImportFile(event.target.files && event.target.files[0]);
    event.target.value = '';
  });
}
