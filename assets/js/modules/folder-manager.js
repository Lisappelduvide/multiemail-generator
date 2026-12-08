/**
 * Folder Manager：本地目录打开与路径复制。
 *
 * 浏览器禁止 HTTP 页面直接打开 file:// 链接，因此“打开目录”通过
 * 本地服务的 /open-folder 端点调用 Windows 资源管理器；若服务不支持
 * 该端点（例如用户手动启动普通 http.server），自动降级为复制路径。
 */
import { copyText } from './clipboard.js';
import { toast } from '../../components/toast.js';

/** Windows 路径 → file:// URL，作为展示与兼容用途 */
export function toFileUrl(path) {
  const raw = String(path || '').trim();
  if (!raw) return '';
  if (/^file:\/\//i.test(raw)) return raw;
  let normalized = raw.replace(/\\/g, '/');
  if (normalized.charAt(0) !== '/') normalized = `/${normalized}`;
  return 'file://' + normalized.split('/').map((segment, index) =>
    index === 1 && /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment)
  ).join('/');
}

async function openFolder(folder) {
  try {
    const response = await fetch(`/open-folder?path=${encodeURIComponent(folder)}`, {
      headers: { 'X-Local-App': '1' }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    toast('已在资源管理器中打开该目录', 'success');
  } catch (e) {
    const copied = await copyText(folder);
    toast(copied
      ? '本地服务不支持直接打开，路径已复制，请粘贴到资源管理器地址栏'
      : '打开失败，且路径复制失败，请手动复制模板中的目录路径', 'warn');
  }
}

export function init() {
  document.getElementById('templateList').addEventListener('click', (event) => {
    const openButton = event.target.closest('.tpl-open');
    if (openButton) {
      event.stopPropagation();
      openFolder(openButton.dataset.path);
      return;
    }
    const copyButton = event.target.closest('.tpl-copy-path');
    if (copyButton) {
      event.stopPropagation();
      copyText(copyButton.dataset.path).then((ok) => {
        toast(ok ? '本地目录路径已复制' : '路径复制失败', ok ? 'success' : 'error');
      });
    }
  });
}
