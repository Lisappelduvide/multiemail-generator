/**
 * 唯一的内存状态容器。
 * 外部模块只能通过这里暴露的读取/修改函数访问状态；
 * 修改函数会发出事件，由 App 统一驱动持久化和界面刷新。
 */
import { emit } from './event-bus.js';

const state = {
  templates: [],
  activeId: null,
  values: {},
  sharedValues: {},
  groupFilter: '__all__',
  editorId: null
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export const EVENTS = {
  TEMPLATES: 'templates:changed',
  ACTIVE: 'active:changed',
  VALUES: 'values:changed',
  SHARED_VALUES: 'shared-values:changed',
  FILTER: 'filter:changed'
};

export function getTemplates() {
  return clone(state.templates);
}

export function getTemplate(id) {
  const found = state.templates.find((t) => t.id === id);
  return found ? clone(found) : null;
}

export function getActiveTemplate() {
  return getTemplate(state.activeId);
}

export function getActiveId() {
  return state.activeId;
}

export function getValues(templateId) {
  return clone(state.values[templateId] || {});
}

export function getAllValues() {
  return clone(state.values);
}

export function getSharedValues() {
  return clone(state.sharedValues);
}

export function getSharedValuesFor(bundleId) {
  return clone(state.sharedValues[bundleId] || {});
}

export function getGroupFilter() {
  return state.groupFilter;
}

export function getEditorId() {
  return state.editorId;
}

export function setEditorId(id) {
  state.editorId = id || null;
}

/** 用持久化数据初始化状态（仅 App Initialization 调用） */
export function hydrate({ templates = [], values = {}, sharedValues = {}, groupFilter = '__all__', activeId = null }) {
  state.templates = clone(templates);
  state.values = clone(values);
  state.sharedValues = clone(sharedValues);
  state.groupFilter = groupFilter;
  state.activeId = state.templates.some((t) => t.id === activeId)
    ? activeId
    : (state.templates[0] ? state.templates[0].id : null);
  emit(EVENTS.TEMPLATES);
  emit(EVENTS.ACTIVE);
  emit(EVENTS.FILTER);
}

export function replaceTemplates(templates, activeId) {
  state.templates = clone(templates);
  state.values = {};
  state.activeId = state.templates.some((t) => t.id === activeId)
    ? activeId
    : (state.templates[0] ? state.templates[0].id : null);
  emit(EVENTS.TEMPLATES);
  emit(EVENTS.ACTIVE);
}

export function addTemplate(template, makeActive = true) {
  state.templates.push(clone(template));
  if (makeActive) state.activeId = template.id;
  emit(EVENTS.TEMPLATES);
  emit(EVENTS.ACTIVE);
}

export function updateTemplate(template) {
  const index = state.templates.findIndex((t) => t.id === template.id);
  if (index < 0) return;
  state.templates[index] = clone(template);
  state.activeId = template.id;
  emit(EVENTS.TEMPLATES);
  emit(EVENTS.ACTIVE);
}

export function removeTemplate(id) {
  const index = state.templates.findIndex((t) => t.id === id);
  if (index < 0) return;
  state.templates.splice(index, 1);
  delete state.values[id];
  if (state.activeId === id) {
    const next = state.templates[Math.min(index, state.templates.length - 1)];
    state.activeId = next ? next.id : null;
  }
  emit(EVENTS.TEMPLATES);
  emit(EVENTS.ACTIVE);
  emit(EVENTS.VALUES);
}

export function setActive(id) {
  if (!state.templates.some((t) => t.id === id)) return;
  if (state.activeId === id) return;
  state.activeId = id;
  emit(EVENTS.ACTIVE);
}

export function setParamValue(templateId, key, value) {
  if (!state.values[templateId]) state.values[templateId] = {};
  state.values[templateId][key] = String(value);
  emit(EVENTS.VALUES, { templateId, key });
}

export function clearValues(templateId) {
  delete state.values[templateId];
  emit(EVENTS.VALUES, { templateId, reset: true });
}

export function setSharedValue(bundleId, key, value) {
  if (!bundleId) return;
  if (!state.sharedValues[bundleId]) state.sharedValues[bundleId] = {};
  state.sharedValues[bundleId][key] = String(value);
  emit(EVENTS.SHARED_VALUES, { bundleId, key });
}

export function clearSharedValues(bundleId) {
  if (!bundleId) return;
  delete state.sharedValues[bundleId];
  emit(EVENTS.SHARED_VALUES, { bundleId, reset: true });
}

export function setGroupFilter(key) {
  if (state.groupFilter === key) return;
  state.groupFilter = key;
  emit(EVENTS.FILTER);
}
