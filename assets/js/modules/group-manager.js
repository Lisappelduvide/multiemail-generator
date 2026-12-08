/**
 * Group Manager：负责分组筛选控件与分组切换后的可见模板选择。
 */
import { on } from '../core/event-bus.js';
import { EVENTS, getTemplates, getGroupFilter, getActiveId, setGroupFilter, setActive } from '../core/store.js';

function visibleTemplates() {
  const filter = getGroupFilter();
  if (filter === '__all__') return getTemplates();
  if (filter === '__none__') return getTemplates().filter((t) => !t.group || t.group === '未分组');
  return getTemplates().filter((t) => t.group === filter);
}

function countFor(key) {
  if (key === '__all__') return getTemplates().length;
  if (key === '__none__') return getTemplates().filter((t) => !t.group || t.group === '未分组').length;
  return getTemplates().filter((t) => t.group === key).length;
}

function render() {
  const box = document.getElementById('groupFilter');
  if (!box) return;
  box.textContent = '';

  const groups = [];
  getTemplates().forEach((t) => {
    const key = t.group && t.group !== '未分组' ? t.group : '__none__';
    if (!groups.includes(key)) groups.push(key);
  });
  const order = { 'A组': 0, 'F组': 1, '其他': 2, '__none__': 99 };
  groups.sort((a, b) => {
    const oa = order[a] == null ? 50 : order[a];
    const ob = order[b] == null ? 50 : order[b];
    return oa - ob || a.localeCompare(b, 'zh-CN');
  });

  const entries = [{ key: '__all__', label: '全部' }].concat(
    groups.map((key) => ({ key, label: key === '__none__' ? '未分组' : key }))
  );

  entries.forEach((entry) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'group-chip' + (getGroupFilter() === entry.key ? ' active' : '');
    chip.dataset.filter = entry.key;
    chip.textContent = entry.label;
    const count = document.createElement('span');
    count.className = 'chip-count';
    count.textContent = countFor(entry.key);
    chip.appendChild(count);
    box.appendChild(chip);
  });
}

export function init() {
  render();
  on(EVENTS.TEMPLATES, render);
  on(EVENTS.FILTER, render);

  const box = document.getElementById('groupFilter');
  box.addEventListener('click', (event) => {
    const chip = event.target.closest('.group-chip');
    if (!chip) return;
    const key = chip.dataset.filter;
    setGroupFilter(key);
    const visible = visibleTemplates();
    if (visible.length && !visible.some((t) => t.id === getActiveId())) {
      setActive(visible[0].id);
    }
  });
}
