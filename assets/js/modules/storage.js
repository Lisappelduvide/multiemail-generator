/**
 * 持久化唯一入口：所有数据通过 assets/js/api.js 读写 JSON 文件。
 * 仅在一次性迁移时读取旧 localStorage，迁移校验成功后才会清除旧数据。
 */
import * as api from '../api.js';
import {
  normalizeTemplate, enrichLegacyTemplate, applyFixedParamPolicy
} from './template-engine.js';

const LEGACY_KEYS = {
  templates: 'mt_email_generator.templates.v1',
  values: 'mt_email_generator.values.v1',
  sharedValues: 'mt_email_generator.sharedvalues.v1',
  ui: 'mt_email_generator.ui.v1',
  fixedPolicy: 'mt_email_generator.fixedpolicy.v1',
  bundlePolicy: 'mt_email_generator.bundlepolicy.v1'
};

let groups = { groups: [], bundles: [] };
let flags = { initialized: false, migratedFromLocalStorage: false };

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function legacyRead(key) {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    return null;
  }
}

function legacyRemoveAll() {
  try {
    Object.values(LEGACY_KEYS).forEach((key) => localStorage.removeItem(key));
  } catch (error) {
    console.warn('[storage] 无法清除旧数据', error);
  }
}

function legacyParseObject(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    return {};
  }
}

function normalizeGroups(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const clean = (list) => (Array.isArray(list) ? list : []).filter((item) =>
    item && typeof item === 'object' && typeof item.id === 'string' && item.id
  ).map((item) => ({
    id: item.id,
    name: String(item.name || item.id),
    order: Number.isInteger(item.order) ? item.order : 0
  }));
  return {
    groups: clean(source.groups),
    bundles: clean(source.bundles)
  };
}

function hashId(prefix, text) {
  let hash = 0;
  for (const char of String(text)) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  let id = `${prefix}_${hash.toString(36)}`;
  const taken = [...groups.groups.map((g) => g.id), ...groups.bundles.map((b) => b.id)];
  let suffix = 2;
  while (taken.includes(id)) id = `${prefix}_${hash.toString(36)}_${suffix++}`;
  return id;
}

function ensureGroup(name) {
  const clean = String(name || '').trim();
  if (!clean || clean === '未分组') return '';
  const found = groups.groups.find((g) => g.name === clean);
  if (found) return found.id;
  const id = hashId('grp', clean);
  groups.groups.push({ id, name: clean, order: groups.groups.length });
  return id;
}

function ensureBundle(id, name) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return '';
  const cleanName = String(name || '').trim() || cleanId;
  const found = groups.bundles.find((b) => b.id === cleanId);
  if (found) {
    if (found.name !== cleanName) found.name = cleanName;
  } else {
    groups.bundles.push({ id: cleanId, name: cleanName, order: groups.bundles.length });
  }
  return cleanId;
}

function groupNameOf(id) {
  if (!id) return '未分组';
  const found = groups.groups.find((g) => g.id === id);
  return found ? found.name : '未分组';
}

function bundleNameOf(id) {
  if (!id) return '';
  const found = groups.bundles.find((b) => b.id === id);
  return found ? found.name : id;
}

function deriveGroups(templates) {
  templates.forEach((t) => {
    ensureGroup(t.group);
    ensureBundle(t.bundleId, t.bundleName);
  });
}

function toDiskTemplates(templates) {
  return templates.map((t) => {
    const groupId = ensureGroup(t.group);
    ensureBundle(t.bundleId, t.bundleName);
    return {
      id: t.id,
      name: t.name,
      groupId,
      bundleId: t.bundleId || '',
      sourcePath: t.sourcePath || '',
      subject: t.subject,
      body: t.body,
      emails: t.emails,
      attachment: t.attachment,
      params: t.params
    };
  });
}

function toDiskState(snapshot) {
  return {
    templates: { version: 1, templates: toDiskTemplates(snapshot.templates) },
    groups: clone(groups),
    settings: {
      version: 1,
      initialized: true,
      migratedFromLocalStorage: !!flags.migratedFromLocalStorage,
      activeId: snapshot.activeId || '',
      groupFilter: snapshot.groupFilter || '__all__',
      values: snapshot.values || {},
      sharedValues: snapshot.sharedValues || {}
    }
  };
}

function readLegacyState(defaults) {
  const raw = legacyRead(LEGACY_KEYS.templates);
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return null;
  }
  if (!Array.isArray(parsed) || !parsed.length) return null;

  let templates = parsed
    .filter((t) => t && typeof t === 'object')
    .map(normalizeTemplate)
    .map((t) => enrichLegacyTemplate(t, defaults));
  if (!legacyRead(LEGACY_KEYS.fixedPolicy)) templates = templates.map(applyFixedParamPolicy);
  if (!legacyRead(LEGACY_KEYS.bundlePolicy)) {
    templates = templates.map((t) => {
      const seed = (defaults || []).find((s) => s.name === t.name);
      if (seed) {
        t.bundleId = seed.bundleId || '';
        t.bundleName = seed.bundleName || '';
      }
      return t;
    });
  }

  const ui = legacyParseObject(legacyRead(LEGACY_KEYS.ui));
  const values = legacyParseObject(legacyRead(LEGACY_KEYS.values));
  const sharedValues = legacyParseObject(legacyRead(LEGACY_KEYS.sharedValues));
  groups = normalizeGroups(null);
  deriveGroups(templates);
  const activeId = templates.some((t) => t.id === ui.activeId) ? ui.activeId : templates[0].id;
  const groupFilter = typeof ui.groupFilter === 'string' ? ui.groupFilter : '__all__';
  return {
    templates: { version: 1, templates: toDiskTemplates(templates) },
    groups: clone(groups),
    settings: {
      version: 1, initialized: true, migratedFromLocalStorage: true,
      activeId, groupFilter, values, sharedValues
    }
  };
}

function defaultState(defaults) {
  const templates = (Array.isArray(defaults) ? defaults : []).map(normalizeTemplate);
  groups = normalizeGroups(null);
  deriveGroups(templates);
  return {
    templates: { version: 1, templates: toDiskTemplates(templates) },
    groups: clone(groups),
    settings: {
      version: 1, initialized: true, migratedFromLocalStorage: false,
      activeId: templates.length ? templates[0].id : '',
      groupFilter: '__all__', values: {}, sharedValues: {}
    }
  };
}

/** 从 API 状态恢复内存数据；必要时执行一次性迁移或首次初始化。 */
export async function loadState(defaults) {
  let state = await api.getState();
  groups = normalizeGroups(state.groups);
  flags = {
    initialized: !!(state.settings && state.settings.initialized),
    migratedFromLocalStorage: !!(state.settings && state.settings.migratedFromLocalStorage)
  };

  const missingTemplates = state.templates === null;
  const rawTemplates = state.templates && Array.isArray(state.templates.templates)
    ? state.templates.templates : [];
  const needsInit = missingTemplates || (!flags.initialized && !rawTemplates.length);

  if (needsInit) {
    const legacy = flags.migratedFromLocalStorage ? null : readLegacyState(defaults);
    if (legacy) {
      const result = await api.migrate(legacy);
      if (result.alreadyMigrated) {
        state = result.state;
      } else {
        const verified = await api.getState();
        const saved = verified.templates && Array.isArray(verified.templates.templates)
          ? verified.templates.templates : [];
        const expectedIds = legacy.templates.templates.map((t) => t.id).sort().join('|');
        const savedIds = saved.map((t) => t.id).sort().join('|');
        if (saved.length !== legacy.templates.templates.length || savedIds !== expectedIds) {
          throw new Error('旧数据迁移完整性检查失败：模板数量或标识不一致，原数据已保留，请重试。');
        }
        legacyRemoveAll();
        state = verified;
      }
    } else {
      const payload = defaultState(defaults);
      await api.putState(payload);
      state = await api.getState();
    }
    groups = normalizeGroups(state.groups);
    flags = {
      initialized: !!(state.settings && state.settings.initialized),
      migratedFromLocalStorage: !!(state.settings && state.settings.migratedFromLocalStorage)
    };
  } else if (!state.groups || !Array.isArray(state.groups.groups)
    || (groups.groups.length === 0 && rawTemplates.some((t) => t.groupId || t.bundleId))) {
    // 分组定义文件缺失：按模板中已有的引用补全定义，不重复保存模板内容
    rawTemplates.forEach((t) => {
      const seed = (defaults || []).find((s) => s.name === t.name);
      if (t.groupId && !groups.groups.some((g) => g.id === t.groupId)) {
        groups.groups.push({
          id: t.groupId,
          name: (seed && seed.group) || t.groupId,
          order: groups.groups.length
        });
      }
      if (t.bundleId && !groups.bundles.some((b) => b.id === t.bundleId)) {
        groups.bundles.push({
          id: t.bundleId,
          name: (seed && seed.bundleName) || t.bundleName || t.bundleId,
          order: groups.bundles.length
        });
      }
    });
    await api.putState({
      templates: state.templates,
      groups: clone(groups),
      settings: state.settings || { version: 1, initialized: true, groupFilter: '__all__' }
    });
  }

  const finalTemplates = state.templates && Array.isArray(state.templates.templates)
    ? state.templates.templates : [];
  const templates = finalTemplates.map((raw) => normalizeTemplate({
    ...raw,
    group: groupNameOf(raw.groupId),
    bundleName: bundleNameOf(raw.bundleId)
  }));
  const settings = state.settings && typeof state.settings === 'object' ? state.settings : {};
  const values = settings.values && typeof settings.values === 'object' ? settings.values : {};
  const sharedValues = settings.sharedValues && typeof settings.sharedValues === 'object'
    ? settings.sharedValues : {};
  const activeId = templates.some((t) => t.id === settings.activeId)
    ? settings.activeId : (templates.length ? templates[0].id : null);
  const groupFilter = typeof settings.groupFilter === 'string' ? settings.groupFilter : '__all__';

  return { templates, values, sharedValues, groupFilter, activeId };
}

/** 将当前内存快照写入三个 JSON 文件。 */
export function saveState(snapshot) {
  return api.putState(toDiskState(snapshot)).then((result) => {
    flags.initialized = true;
    flags.migratedFromLocalStorage = flags.migratedFromLocalStorage || !!snapshot.migratedFromLocalStorage;
    return result;
  });
}

export function getGroupNames() {
  return groups.groups.slice()
    .sort((a, b) => a.order - b.order)
    .map((g) => g.name);
}

export function getBundleNames() {
  return groups.bundles.map((b) => ({ id: b.id, name: b.name }));
}
