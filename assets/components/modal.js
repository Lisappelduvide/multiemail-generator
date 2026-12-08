/** 通用弹窗组件：负责显示/隐藏、关闭按钮、遮罩与 Esc */
const OVERLAY_CLOSE = new Set(['editorModal']);

export function open(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('hidden');
}

export function close(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('hidden');
}

export function isOpen(id) {
  const el = document.getElementById(id);
  return !!el && !el.classList.contains('hidden');
}

export function init() {
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => close(btn.dataset.close));
  });

  OVERLAY_CLOSE.forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('mousedown', (event) => {
      if (event.target === el) close(id);
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    OVERLAY_CLOSE.forEach(close);
    if (isOpen('confirmModal')) document.getElementById('confirmCancel')?.click();
    if (isOpen('importModal')) document.getElementById('importCancel')?.click();
  });
}
