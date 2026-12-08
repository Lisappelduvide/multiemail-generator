/**
 * App Initialization：加载默认数据、装配模块、绑定持久化与全局操作。
 */
import { on } from './core/event-bus.js';
import * as api from './api.js';
import * as store from './core/store.js';
import * as storage from './modules/storage.js';
import { generate } from './modules/template-engine.js';
import * as modal from '../components/modal.js';
import { toast } from '../components/toast.js';
import * as groupManager from './modules/group-manager.js';
import * as templateManager from './modules/template-manager.js';
import * as folderManager from './modules/folder-manager.js';
import * as parameterForm from './modules/parameter-form.js';
import * as emailPreview from './modules/email-preview.js';
import * as clipboard from './modules/clipboard.js';
import * as importExport from './modules/import-export.js';
import * as bundleManager from './modules/bundle-manager.js';
import * as docxImport from './modules/docx-import.js';

function showBootError(error) {
  const layer = document.createElement('div');
  layer.className = 'boot-error';
  const card = document.createElement('div');
  card.className = 'card';
  const title = document.createElement('h2');
  const message = document.createElement('p');
  const hint = document.createElement('p');

  if (error && error.file) {
    title.textContent = '数据文件需要修复';
    message.textContent = error.message || `无法读取 ${error.file}。`;
    hint.textContent = '请双击 start.bat 重新启动；也可以先手动修正 JSON 文件，或使用下面的重建按钮。';
  } else if (location.protocol === 'file:') {
    title.textContent = '请通过本地服务启动';
    message.textContent = '浏览器不允许从 file:// 直接加载模块，也不允许访问本地 JSON 数据。';
    hint.textContent = '请双击项目根目录下的 start.bat，它会自动启动本地服务并打开页面。';
  } else {
    title.textContent = '无法加载本地数据';
    message.textContent = (error && error.message) || '未知错误。';
    hint.textContent = '请确认 start.bat 启动的本地服务仍在运行，然后刷新页面。';
  }
  card.append(title, message, hint);

  if (error && error.file) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn danger';
    btn.textContent = `重建 ${error.file} 为初始数据`;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api.recover(error.file);
        location.reload();
      } catch (recoverError) {
        btn.disabled = false;
        toast(`重建失败：${recoverError.message}`, 'error');
      }
    });
    card.appendChild(btn);
    const note = document.createElement('p');
    note.textContent = '重建仅覆盖该损坏文件，不会自动清除其他数据。';
    card.appendChild(note);
  }
  layer.appendChild(card);
  document.body.appendChild(layer);
}

let saveChain = Promise.resolve();
let saveTimer = null;
const pendingKinds = new Set();

function setSaveStatus(kind, text) {
  const el = document.getElementById('saveStatus');
  if (el) {
    el.className = `save-status ${kind || ''}`;
    el.textContent = text;
  }
  const retry = document.getElementById('btnRetrySave');
  if (retry) retry.classList.toggle('hidden', kind !== 'err');
}

function stateSnapshot() {
  return {
    templates: store.getTemplates(),
    values: store.getAllValues(),
    sharedValues: store.getSharedValues(),
    groupFilter: store.getGroupFilter(),
    activeId: store.getActiveId()
  };
}

/** 合并短时间内的连续修改；失败时保留内存状态并给出明确提示。 */
function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const kinds = [...pendingKinds];
  pendingKinds.clear();
  setSaveStatus('saving', '正在保存…');
  const task = saveChain.catch(() => {}).then(() => storage.saveState(stateSnapshot()));
  saveChain = task.then(() => {
    const time = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    setSaveStatus('ok', `已保存 ${time}`);
  }).catch((error) => {
    setSaveStatus('err', `保存失败：${error.message}`);
    toast(`保存失败：${error.message}`, 'error');
  });
  return saveChain;
}

function requestSave(kind = 'data', immediate = false) {
  pendingKinds.add(kind);
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, immediate ? 0 : 400);
}

function bindPersistence() {
  on(store.EVENTS.TEMPLATES, () => requestSave('templates', true));
  on(store.EVENTS.ACTIVE, () => requestSave('ui'));
  on(store.EVENTS.VALUES, () => requestSave('values'));
  on(store.EVENTS.SHARED_VALUES, () => requestSave('values'));
  on(store.EVENTS.FILTER, () => requestSave('ui'));
}

function bindCopyActions() {
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const result = emailPreview.currentResult();
      if (!result) return;
      const isSubject = btn.dataset.copy === 'subject';
      const text = isSubject ? result.subject : result.body;
      const label = isSubject ? '邮件标题' : '邮件正文';
      clipboard.copyText(text).then((ok) => {
        toast(ok ? `${label}已复制` : '复制失败，请手动选择预览内容复制', ok ? 'success' : 'error');
        clipboard.setStatus(ok ? `${label}已复制` : '复制失败', ok ? 'ok' : 'err');
      });
    });
  });

  document.getElementById('btnCopyAll').addEventListener('click', () => {
    const result = emailPreview.currentResult();
    const tpl = store.getActiveTemplate();
    if (!result || !tpl) return;
    const lines = [];
    if (tpl.emails.to.length) lines.push(`To: ${tpl.emails.to.join(', ')}`);
    if (tpl.emails.cc.length) lines.push(`CC: ${tpl.emails.cc.join(', ')}`);
    if (tpl.emails.bcc.length) lines.push(`BCC: ${tpl.emails.bcc.join(', ')}`);
    if (lines.length) lines.push('');
    const text = lines.join('\n') + `Subject: ${result.subject}\n\n${result.body}`;
    clipboard.copyText(text).then((ok) => {
      toast(ok ? '完整邮件已复制' : '复制失败，请手动选择预览内容复制', ok ? 'success' : 'error');
      clipboard.setStatus(ok ? '完整邮件已复制' : '复制失败', ok ? 'ok' : 'err');
    });
  });

  document.getElementById('btnCopyBundle').addEventListener('click', () => {
    const results = emailPreview.bundleResults();
    if (!results.length) return;
    const text = results.map((item) =>
      `Subject: ${item.subject}\n\n${item.body}`
    ).join('\n\n' + '-'.repeat(40) + '\n\n');
    clipboard.copyText(text).then((ok) => {
      toast(ok ? `已复制 ${results.length} 封邮件` : '复制失败，请手动选择预览内容复制', ok ? 'success' : 'error');
      clipboard.setStatus(ok ? `已复制 ${results.length} 封邮件` : '复制失败', ok ? 'ok' : 'err');
    });
  });
}

function exposeTestApi() {
  window.__emailGeneratorTest = {
    getState: () => ({
      templates: store.getTemplates(),
      activeId: store.getActiveId(),
      values: store.getAllValues(),
      sharedValues: store.getSharedValues(),
      groupFilter: store.getGroupFilter()
    }),
    generate: (id) => {
      const tpl = store.getTemplate(id);
      return tpl ? generate(tpl, store.getValues(id)) : null;
    },
    validateImportData: importExport.validateImportData,
    toFileUrl: folderManager.toFileUrl,
    getBundle: bundleManager.getBundle,
    bundleResults: emailPreview.bundleResults,
    saveNow: () => flushSave(),
    saveStatus: () => document.getElementById('saveStatus').textContent
  };
}

async function init() {
  if (location.protocol === 'file:') {
    showBootError(new Error('浏览器不允许从 file:// 直接加载模块和本地数据。'));
    return;
  }

  modal.init();

  let defaults = [];
  try {
    const response = await fetch('./data/default-templates.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    defaults = Array.isArray(data.templates) ? data.templates : [];
  } catch (error) {
    console.error('[app] failed to load default templates', error);
    toast('默认模板数据加载失败', 'error');
  }

  try {
    const loaded = await storage.loadState(defaults);
    store.hydrate(loaded);
  } catch (error) {
    console.error('[app] failed to load local data', error);
    showBootError(error);
    return;
  }

  bindPersistence();
  groupManager.init();
  templateManager.init();
  folderManager.init();
  parameterForm.init();
  emailPreview.init();
  importExport.init();
  docxImport.init();
  bindCopyActions();
  exposeTestApi();
  document.getElementById('btnRetrySave').addEventListener('click', () => flushSave());
  setSaveStatus('ok', '已读取本地数据');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
