/**
 * Bundle Manager：模板组的查询与取值逻辑。
 * 公共参数由组统一保存，专有参数按模板独立保存。
 */
import { on } from '../core/event-bus.js';
import * as store from '../core/store.js';
import { getBundleInfo, resolveValues } from './template-engine.js';

let viewMode = 'mail'; // 'mail' | 'bundle'

export function getBundle(templateId = store.getActiveId()) {
  const tpl = store.getTemplate(templateId);
  return tpl ? getBundleInfo(store.getTemplates(), tpl.bundleId) : null;
}

export function getViewMode() {
  return viewMode;
}

export function setViewMode(mode, onChange) {
  if (!['mail', 'bundle'].includes(mode)) return;
  viewMode = mode;
  if (onChange) onChange();
}

export function bundleForEdit() {
  const bundle = getBundle();
  return bundle && bundle.templates.length > 1 ? bundle : null;
}

/** 取某封邮件用于生成的完整参数值（公共 + 专有 + 默认值） */
export function valuesForMail(template) {
  const bundle = getBundle(template.id);
  const shared = bundle ? store.getSharedValuesFor(bundle.id) : {};
  const own = store.getValues(template.id);
  return resolveValues(template, bundle, shared, own);
}

export function isSharedKey(bundle, key) {
  return !!bundle && bundle.sharedKeys.includes(key);
}

export function sharedValue(bundle, param) {
  const saved = store.getSharedValuesFor(bundle.id);
  return Object.prototype.hasOwnProperty.call(saved, param.variable)
    ? String(saved[param.variable])
    : param.defaultValue;
}

export function ownValue(template, param) {
  const values = store.getValues(template.id);
  return Object.prototype.hasOwnProperty.call(values, param.variable)
    ? String(values[param.variable])
    : param.defaultValue;
}

export function resetAll() {
  const bundle = bundleForEdit();
  if (bundle) store.clearSharedValues(bundle.id);
  const tpl = store.getActiveTemplate();
  if (tpl) store.clearValues(tpl.id);
}
