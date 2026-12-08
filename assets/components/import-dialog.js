/** 导入方式选择弹窗，返回 Promise<'append' | 'replace' | null> */
import { open, close } from './modal.js';

export function importDialog(count) {
  return new Promise((resolve) => {
    document.getElementById('importMsg').textContent =
      `文件校验通过，共发现 ${count} 个有效模板。请选择导入方式：`;

    const done = (value) => {
      close('importModal');
      ['importAppend', 'importReplace', 'importCancel', 'importClose'].forEach((id) => {
        document.getElementById(id).onclick = null;
      });
      resolve(value);
    };
    document.getElementById('importAppend').onclick = () => done('append');
    document.getElementById('importReplace').onclick = () => done('replace');
    document.getElementById('importCancel').onclick = () => done(null);
    document.getElementById('importClose').onclick = () => done(null);
    open('importModal');
  });
}
