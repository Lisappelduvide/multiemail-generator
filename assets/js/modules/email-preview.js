/**
 * Email Preview：实时生成并展示当前邮件或整个模板组的邮件内容。
 */
import { on } from '../core/event-bus.js';
import * as store from '../core/store.js';
import { generate } from './template-engine.js';
import * as bundles from './bundle-manager.js';
import { copyText, setStatus } from './clipboard.js';
import { toast } from '../../components/toast.js';

/** 当前邮件生成结果，供复制功能使用 */
export function currentResult() {
  const tpl = store.getActiveTemplate();
  return tpl ? generate(tpl, bundles.valuesForMail(tpl)) : null;
}

/** 整组邮件生成结果，供批量复制使用 */
export function bundleResults() {
  const bundle = bundles.bundleForEdit();
  return bundle
    ? bundle.templates.map((tpl) => ({
      template: tpl,
      ...generate(tpl, bundles.valuesForMail(tpl))
    }))
    : [];
}

function emailList(template, key) {
  return (template.emails && Array.isArray(template.emails[key])) ? template.emails[key] : [];
}

/** 仅本次页面会话内保存用户选择的文件；不会持久化，也不代表已上传。 */
const selectedFiles = new Map();

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function fileNameOf(path) {
  const parts = String(path || '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
}

function formatFileSize(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** 渲染附件提醒、默认路径、已选文件与必填未完成状态 */
function appendAttachmentInfo(container, template, compact) {
  const attachment = template.attachment;
  if (!attachment || !attachment.enabled) return;
  const picked = selectedFiles.get(template.id) || [];
  const files = attachment.allowMultiple ? picked : picked.slice(0, 1);

  const box = makeEl('div', 'attachment-info' + (compact ? ' compact' : ''));
  box.dataset.attachmentFor = template.id;

  const head = makeEl('div', 'attachment-head');
  head.appendChild(makeEl('span',
    'attachment-badge' + (attachment.mandatory ? ' mandatory' : ''),
    attachment.mandatory ? '附件 · 必填' : '附件 · 选填'));
  head.appendChild(makeEl('span', 'attachment-head-hint', '需要上传附件'));
  box.appendChild(head);

  const desc = makeEl('div', 'attachment-desc' + (attachment.description ? '' : ' is-empty'),
    attachment.description || '未填写附件说明');
  box.appendChild(desc);

  if (attachment.defaultPath) {
    const pathBox = makeEl('div', 'attachment-path');
    pathBox.appendChild(makeEl('span', 'attachment-path-label', '默认路径'));
    pathBox.appendChild(makeEl('span', 'attachment-path-name', fileNameOf(attachment.defaultPath)));
    pathBox.appendChild(makeEl('div', 'attachment-path-full', attachment.defaultPath));
    box.appendChild(pathBox);
  }

  if (files.length) {
    const list = makeEl('div', 'attachment-files');
    list.appendChild(makeEl('div', 'attachment-files-title',
      `已选择 ${files.length} 个文件（尚未附加到邮件）`));
    files.forEach((file) => {
      list.appendChild(makeEl('span', 'attachment-file',
        `${file.name} · ${formatFileSize(file.size)}`));
    });
    box.appendChild(list);
  }

  /* const status = makeEl('div', 'attachment-status');
  if (attachment.mandatory && !files.length) {
    status.classList.add('missing');
    status.textContent = '必填附件尚未选择，邮件尚未准备完成。默认路径仅作提醒，不代表已附加。';
  } else if (files.length) {
    status.classList.add('ready');
    status.textContent = '已选择附件，请在邮件客户端中手动添加后再发送。';
  } else {
    status.classList.add('optional');
    status.textContent = '附件为选填；如需附件请选择本地文件。';
  }
  box.appendChild(status); */

  const actions = makeEl('div', 'attachment-actions');
  const input = document.createElement('input');
  input.type = 'file';
  input.className = 'attachment-input';
  input.hidden = true;
  input.multiple = !!attachment.allowMultiple;
  input.dataset.attachmentInput = template.id;
  input.addEventListener('change', () => {
    const values = Array.from(input.files || []);
    selectedFiles.set(template.id, attachment.allowMultiple ? values : values.slice(0, 1));
    render();
  });
  const pick = makeEl('button', 'attachment-pick', '选择本地文件');
  pick.type = 'button';
  pick.addEventListener('click', () => input.click());
  const clear = makeEl('button', 'attachment-clear', '清除选择');
  clear.type = 'button';
  clear.disabled = !files.length;
  clear.addEventListener('click', () => {
    selectedFiles.delete(template.id);
    render();
  });
  actions.append(input, pick, clear);
  box.appendChild(actions);

  //box.appendChild(makeEl('div', 'attachment-note', '仅记录本地选择，不会自动上传或发送。'));
  container.appendChild(box);
}

/** 渲染 To/CC/BCC 预览，每个字段带独立复制按钮 */
function appendEmailInfo(container, template) {
  const box = container.classList.contains('email-info')
    ? container
    : document.createElement('div');
  if (box !== container) box.className = 'email-info';
  box.classList.toggle('compact', container.id !== 'mailEmailInfo');
  box.textContent = '';

  [['to', 'To'], ['cc', 'CC'], ['bcc', 'BCC']].forEach(([key, label]) => {
    const list = emailList(template, key);
    const row = document.createElement('div');
    row.className = 'email-info-row';

    const labelEl = document.createElement('span');
    labelEl.className = 'email-info-label';
    labelEl.textContent = label;

    const valueEl = document.createElement('span');
    valueEl.className = 'email-info-value' + (list.length ? '' : ' is-empty');
    valueEl.textContent = list.length ? list.join(', ') : '未配置';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'email-copy-btn';
    btn.dataset.emailCopy = key;
    btn.dataset.id = template.id;
    btn.disabled = !list.length;
    btn.textContent = '复制';
    btn.title = `复制 ${label} 邮箱地址`;

    row.append(labelEl, valueEl, btn);
    box.appendChild(row);
  });

  const all = document.createElement('button');
  all.type = 'button';
  all.className = 'email-copy-btn all';
  all.dataset.emailCopy = 'all';
  all.dataset.id = template.id;
  /* all.textContent = '复制全部邮箱'; */
  // 仅当按钮有可见文案时才渲染底栏，避免出现无文字的空按钮
  if (all.textContent.trim()) {
    const foot = document.createElement('div');
    foot.className = 'email-info-foot';
    foot.appendChild(all);
    box.appendChild(foot);
  }

  if (box !== container) container.appendChild(box);
}

/** 构造要复制的邮箱文本 */
export function emailCopyText(template, key) {
  if (key === 'all') {
    return [
      ['To', template.emails.to], ['CC', template.emails.cc], ['BCC', template.emails.bcc]
    ].filter(([, list]) => list && list.length)
      .map(([label, list]) => `${label}: ${list.join(', ')}`)
      .join('\n');
  }
  return (template.emails[key] || []).join(', ');
}

function setCopyEnabled(enabled) {
  document.querySelectorAll('.copy-btn').forEach((btn) => { btn.disabled = !enabled; });
  const all = document.getElementById('btnCopyAll');
  if (all) all.disabled = !enabled;
}

function renderWarnings(result, target) {
  target.textContent = '';
  if (!result) return;
  if (result.undefinedKeys.length) {
    const line = document.createElement('div');
    line.className = 'warn-line';
    line.textContent = `未定义的占位符：${result.undefinedKeys.map((k) => `{{${k}}}`).join('、')}`;
    target.appendChild(line);
  }
  if (result.emptyRequired.length) {
    const line = document.createElement('div');
    line.className = 'warn-line';
    line.textContent = `必填参数未填写：${result.emptyRequired.join('、')}`;
    target.appendChild(line);
  }
}

function renderMailMode() {
  const subjectEl = document.getElementById('subjectPreview');
  const bodyEl = document.getElementById('bodyPreview');
  if (!subjectEl || !bodyEl) return;
  const result = currentResult();
  subjectEl.textContent = result ? result.subject : '';
  bodyEl.value = result ? result.body : '';
  const info = document.getElementById('mailEmailInfo');
  const attachmentBox = document.getElementById('mailAttachmentInfo');
  if (attachmentBox) attachmentBox.textContent = '';
  if (info) {
    info.textContent = '';
    const tpl = store.getActiveTemplate();
    if (tpl) {
      appendEmailInfo(info, tpl);
      if (attachmentBox) appendAttachmentInfo(attachmentBox, tpl, false);
    }
  }
  setWarnings(result);
  setCopyEnabled(!!result);
}

function renderBundleMode() {
  const box = document.getElementById('bundlePreview');
  box.textContent = '';
  const results = bundleResults();
  results.forEach((item) => {
    const card = document.createElement('div');
    card.className = 'mail-card' + (item.template.id === store.getActiveId() ? ' active-card' : '');

    const head = document.createElement('div');
    head.className = 'mail-card-head';
    const title = document.createElement('div');
    title.className = 'mail-card-title';
    title.textContent = item.template.name;
    head.appendChild(title);

    const actions = document.createElement('div');
    actions.className = 'mail-card-actions';
    [['subject', '复制标题'], ['body', '复制正文']].forEach(([kind, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'copy-btn';
      btn.dataset.bundleCopy = kind;
      btn.dataset.id = item.template.id;
      btn.textContent = label;
      actions.appendChild(btn);
    });
    head.appendChild(actions);
    card.appendChild(head);
    appendEmailInfo(card, item.template);
    appendAttachmentInfo(card, item.template, true);

    const subject = document.createElement('div');
    subject.className = 'mail-card-subject';
    subject.textContent = item.subject;
    card.appendChild(subject);

    const body = document.createElement('div');
    body.className = 'mail-card-body';
    body.textContent = item.body;
    card.appendChild(body);
    box.appendChild(card);
  });
  setBundleCopyEnabled(results.length > 0);
}

function setWarnings(result) {
  const warnings = document.getElementById('warnings');
  if (warnings) renderWarnings(result, warnings);
}

function setBundleCopyEnabled(enabled) {
  const btn = document.getElementById('btnCopyBundle');
  if (btn) btn.disabled = !enabled;
}

function render() {
  const bundle = bundles.bundleForEdit();
  const switcher = document.getElementById('previewModeSwitch');
  if (switcher) switcher.classList.toggle('hidden', !bundle);

  const mode = bundle ? bundles.getViewMode() : 'mail';
  const mailView = document.getElementById('mailPreview');
  const bundleView = document.getElementById('bundlePreview');
  const copyAll = document.getElementById('btnCopyAll');
  const copyBundle = document.getElementById('btnCopyBundle');
  if (mailView) mailView.classList.toggle('hidden', mode === 'bundle');
  if (bundleView) bundleView.classList.toggle('hidden', mode !== 'bundle');
  if (copyAll) copyAll.classList.toggle('hidden', mode === 'bundle');
  if (copyBundle) copyBundle.classList.toggle('hidden', mode !== 'bundle');

  if (mode === 'bundle') {
    renderBundleMode();
    setWarnings(currentResult());
  } else {
    renderMailMode();
  }
}

export function init() {
  render();
  [store.EVENTS.TEMPLATES, store.EVENTS.ACTIVE, store.EVENTS.VALUES,
    store.EVENTS.SHARED_VALUES].forEach((event) => on(event, render));

  document.getElementById('previewModeSwitch').addEventListener('click', (event) => {
    const btn = event.target.closest('.mode-btn');
    if (!btn) return;
    document.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('active', b === btn));
    bundles.setViewMode(btn.dataset.mode, render);
  });

  document.getElementById('bundlePreview').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-bundle-copy]');
    if (!btn) return;
    const tpl = store.getTemplate(btn.dataset.id);
    if (!tpl) return;
    const result = generate(tpl, bundles.valuesForMail(tpl));
    const text = btn.dataset.bundleCopy === 'subject' ? result.subject : result.body;
    const label = btn.dataset.bundleCopy === 'subject' ? '邮件标题' : '邮件正文';
    copyText(text).then((ok) => {
      setStatus(ok ? `${tpl.name}：${label}已复制` : '复制失败', ok ? 'ok' : 'err');
    });
  });

  // To/CC/BCC 独立复制；单封预览与整组预览共用同一委托
  document.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-email-copy]');
    if (!btn) return;
    const tpl = store.getTemplate(btn.dataset.id);
    if (!tpl) return;
    const key = btn.dataset.emailCopy;
    const text = emailCopyText(tpl, key);
    if (!text) return;
    const label = key === 'all' ? '全部邮箱' : key.toUpperCase();
    copyText(text).then((ok) => {
      setStatus(ok ? `${label}已复制` : '复制失败', ok ? 'ok' : 'err');
      toast(ok ? `${label}已复制` : '复制失败', ok ? 'success' : 'error');
    });
  });
}
