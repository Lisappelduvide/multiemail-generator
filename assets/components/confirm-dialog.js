/** 通用确认弹窗，返回 Promise<boolean> */
import { open, close } from './modal.js';

export function confirmDialog({ title = '请确认', message = '', okText = '确认', danger = false }) {
  return new Promise((resolve) => {
    const modal = document.getElementById('confirmModal');
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMsg').textContent = message;
    const ok = document.getElementById('confirmOk');
    ok.textContent = okText;
    ok.className = `btn ${danger ? 'danger' : 'primary'}`;

    const done = (value) => {
      close('confirmModal');
      ok.onclick = null;
      document.getElementById('confirmCancel').onclick = null;
      document.getElementById('confirmClose').onclick = null;
      resolve(value);
    };
    ok.onclick = () => done(true);
    document.getElementById('confirmCancel').onclick = () => done(false);
    document.getElementById('confirmClose').onclick = () => done(false);
    open('confirmModal');
  });
}
