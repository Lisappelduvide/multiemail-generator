/** 通用轻提示组件 */
let timer = null;

export function toast(message, type = '') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.className = `toast show${type ? ' ' + type : ''}`;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { el.className = 'toast'; }, 2800);
}
