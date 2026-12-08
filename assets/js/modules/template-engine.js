/**
 * 模板引擎：只负责模板数据的规范化、占位符解析与生成，不接触 DOM 或存储。
 */
export const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PH_SOURCE = '\\{\\{\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*\\}\\}';
export const INPUT_TYPES = ['text', 'textarea', 'number', 'date', 'select'];

/**
 * 语义上属于固定内容的字段：国家、公司名、项目名、称呼、合作方、SFTP 位置等。
 * 这些字段不应出现在动态填写界面；其值来自模板参数中的 defaultValue。
 */
const FIXED_BY_VARIABLE = new Set([
  'company', 'country', 'project', 'partner', 'salutation', 'sftpAddress', 'sftpFolder'
]);

export function isFixedByVariable(variable) {
  return FIXED_BY_VARIABLE.has(String(variable || ''));
}

/** 将固定字段策略应用到模板（用于旧数据的一次性迁移） */
export function applyFixedParamPolicy(template) {
  template.params.forEach((param) => {
    if (isFixedByVariable(param.variable)) {
      param.type = 'fixed';
      param.required = false;
    }
  });
  return template;
}

export function placeholders(...texts) {
  const out = [];
  const re = new RegExp(PH_SOURCE, 'g');
  texts.forEach((text) => {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(String(text || ''))) !== null) {
      if (!out.includes(match[1])) out.push(match[1]);
    }
  });
  return out;
}

export function renderTemplate(text, resolver) {
  const re = new RegExp(PH_SOURCE, 'g');
  return String(text == null ? '' : text).replace(re, (full, key) => resolver(key, full));
}

/** 规范化模板数据；所有模块创建的模板都经过这里，保证字段一致 */
/** 邮箱格式校验：允许 name <addr> 或直接 addr */
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export function normalizeEmailList(value) {
  const raw = Array.isArray(value) ? value : [];
  const out = [];
  raw.forEach((item) => {
    const addr = String(item == null ? '' : item).trim();
    if (addr && !out.includes(addr)) out.push(addr);
  });
  return out;
}

export function isValidEmail(value) {
  const text = String(value || '').trim();
  const angle = text.match(/<([^<>]+)>/);
  return EMAIL_RE.test(angle ? angle[1] : text);
}

/** 邮箱地址分隔符：中英文逗号/分号、中文顿号、换行与空白 */
export const EMAIL_DELIMITERS_RE = /[,，;；、\n\r\s]+/u;

/** 从粘贴文本中解析邮箱：支持中英文逗号、分号、顿号、换行、空白分隔 */
export function parseEmails(text) {
  // 单行输入框会把换行转成空格，因此空白也作为分隔符
  return String(text || '')
    .split(EMAIL_DELIMITERS_RE)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 单封邮件的附件要求；旧模板缺少该字段时默认“不需要附件”。 */
export function normalizeAttachment(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: !!source.enabled,
    description: String(source.description || ''),
    defaultPath: String(source.defaultPath || ''),
    mandatory: !!source.mandatory,
    allowMultiple: !!source.allowMultiple
  };
}

export function normalizeTemplate(raw) {
  const source = raw || {};
  const emails = source.emails && typeof source.emails === 'object' ? source.emails : {};
  const params = (Array.isArray(source.params) ? source.params : []).map((p) => {
    const item = p || {};
    return {
      variable: String(item.variable || ''),
      label: String(item.label || ''),
      type: item.type === 'fixed' ? 'fixed' : 'dynamic',
      inputType: INPUT_TYPES.includes(item.inputType) ? item.inputType : 'text',
      defaultValue: item.defaultValue == null ? '' : String(item.defaultValue),
      required: !!item.required,
      options: Array.isArray(item.options) ? item.options.map(String) : []
    };
  });
  return {
    id: String(source.id || `tpl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`),
    name: String(source.name || '未命名模板'),
    group: String(source.group || '未分组'),
    bundleId: String(source.bundleId || ''),
    bundleName: String(source.bundleName || source.bundleId || ''),
    sourcePath: String(source.sourcePath || ''),
    subject: String(source.subject || ''),
    body: String(source.body || ''),
    emails: {
      to: normalizeEmailList(emails.to),
      cc: normalizeEmailList(emails.cc),
      bcc: normalizeEmailList(emails.bcc)
    },
    attachment: normalizeAttachment(source.attachment),
    params
  };
}

/**
 * 计算模板组的公共参数：组内每个模板都有、且默认值完全一致的动态参数。
 * 其余动态参数属于各邮件专有（例如密码、不同部门的称呼）。
 */
export function getBundleInfo(templates, bundleId) {
  if (!bundleId) return null;
  const members = templates.filter((t) => t.bundleId === bundleId);
  if (members.length < 2) return null;
  const maps = members.map((t) => {
    const map = Object.create(null);
    t.params.forEach((p) => {
      if (p.type === 'dynamic') map[p.variable] = p.defaultValue;
    });
    return map;
  });
  const common = Object.keys(maps[0]).filter((key) =>
    maps.every((map) => Object.prototype.hasOwnProperty.call(map, key))
  );
  const sharedKeys = common.filter((key) =>
    maps.every((map) => map[key] === maps[0][key])
  );
  return {
    id: bundleId,
    name: members[0].bundleName || bundleId,
    templates: members,
    sharedKeys,
    sharedParams: members[0].params.filter((p) => p.type === 'dynamic' && sharedKeys.includes(p.variable))
  };
}

/** 生成某封邮件时合并组级公共值与本邮件专有值 */
export function resolveValues(template, bundle, sharedValues, ownValues) {
  const values = Object.assign({}, ownValues || {});
  if (bundle) Object.assign(values, sharedValues || {});
  return values;
}

/** 生成邮件标题与正文，并报告未定义占位符和空的必填参数 */
export function generate(template, values) {
  const resolved = {};
  template.params.forEach((p) => {
    resolved[p.variable] = Object.prototype.hasOwnProperty.call(values, p.variable)
      ? String(values[p.variable])
      : p.defaultValue;
  });
  const resolver = (key, full) =>
    Object.prototype.hasOwnProperty.call(resolved, key) ? resolved[key] : full;

  return {
    subject: renderTemplate(template.subject, resolver),
    body: renderTemplate(template.body, resolver),
    undefinedKeys: placeholders(template.subject, template.body).filter(
      (key) => !template.params.some((p) => p.variable === key)
    ),
    emptyRequired: template.params
      .filter((p) => p.type === 'dynamic' && p.required && !String(resolved[p.variable] || '').trim())
      .map((p) => p.label || p.variable)
  };
}

/** 兼容旧数据：缺失分组/目录时按名称或客户代码补全 */
export function enrichLegacyTemplate(template, defaults) {
  if (template.sourcePath) return template;
  const seed = (defaults || []).find((s) => s.name === template.name);
  if (seed) {
    template.group = seed.group;
    template.sourcePath = seed.sourcePath;
    return template;
  }
  const match = String(template.name).match(/\b(A\d{3}[A-Z0-9]*|FT\d{2}|FB\d{2}|R\d{3}[A-Z0-9]*)\b/i);
  if (match) {
    const code = match[1].toUpperCase();
    const group = /^(FT|FB)/.test(code) ? 'F组' : (/^R/.test(code) ? '其他' : 'A组');
    template.group = group;
    template.sourcePath = [
      'D:\\数据中心\\SFTP管理及密钥\\数据传输流程',
      group,
      code
    ].join('\\');
  }
  return template;
}

/** 编辑保存前的校验；返回错误消息数组 */
export function validateTemplate({ name, subject, body, params }) {
  const errs = [];
  if (!name) errs.push('请填写模板名称。');
  if (!subject || !subject.trim()) errs.push('请填写邮件标题模板。');
  if (!body || !body.trim()) errs.push('请填写邮件正文模板。');

  const seen = Object.create(null);
  params.forEach((p, i) => {
    const tag = `第 ${i + 1} 个参数`;
    if (!p.variable) {
      errs.push(`${tag}缺少参数标识符。`);
    } else {
      if (!KEY_RE.test(p.variable)) {
        errs.push(`${tag}的标识符“${p.variable}”无效：只能使用字母、数字和下划线，且不能以数字开头。`);
      }
      if (seen[p.variable]) errs.push(`参数标识符重复：${p.variable}`);
      seen[p.variable] = true;
    }
    if (!p.label) p.label = p.variable;
    if (p.type === 'fixed') p.required = false;
    if (p.inputType === 'select' && !p.options.length) {
      errs.push(`参数“${p.variable}”为下拉选择，但未设置选项。`);
    }
  });

  const missing = placeholders(subject, body).filter(
    (key) => !params.some((p) => p.variable === key)
  );
  if (missing.length) {
    errs.push(
      `存在未定义占位符：${missing.map((k) => `{{${k}}}`).join('、')}。可点击“识别占位符”自动添加。`
    );
  }
  return errs;
}
