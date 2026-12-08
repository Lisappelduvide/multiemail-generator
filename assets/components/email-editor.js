/**
 * 邮箱标签编辑器：支持增删、修改、粘贴识别与基本格式校验。
 * 每个字段独立维护，不与其他模板共享状态。
 */
import { isValidEmail, parseEmails, EMAIL_DELIMITERS_RE } from '../js/modules/template-engine.js';

const FIELDS = ['to', 'cc', 'bcc'];

function renderField(field, emails, errorBox) {
  const tagsBox = field.querySelector('.email-tags');
  tagsBox.textContent = '';
  emails.forEach((address, index) => {
    const tag = document.createElement('span');
    tag.className = 'email-tag' + (isValidEmail(address) ? '' : ' invalid');
    tag.title = isValidEmail(address) ? address : '邮箱格式可能不正确';

    const text = document.createElement('span');
    text.textContent = address;
    tag.appendChild(text);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'email-tag-remove';
    remove.textContent = '×';
    remove.title = '删除该邮箱';
    remove.addEventListener('click', () => {
      emails.splice(index, 1);
      renderField(field, emails, errorBox);
    });
    tag.appendChild(remove);
    tagsBox.appendChild(tag);
  });
}

export function initEmailEditor() {
  const editor = document.getElementById('emailEditor');
  const state = { to: [], cc: [], bcc: [] };

  FIELDS.forEach((key) => {
    const field = editor.querySelector(`.email-field[data-field="${key}"]`);
    const input = field.querySelector('.email-input');
    const errorBox = field.querySelector('.email-error');

    const add = (raw) => {
      const values = parseEmails(raw);
      const invalid = values.filter((v) => !isValidEmail(v));
      values.forEach((address) => {
        if (!state[key].includes(address)) state[key].push(address);
      });
      errorBox.textContent = invalid.length ? `格式可能有误：${invalid.join('、')}` : '';
      renderField(field, state[key], errorBox);
    };

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || [',', '，', ';', '；', '、'].includes(event.key)) {
        event.preventDefault();
        add(input.value);
        input.value = '';
      } else if (event.key === 'Backspace' && !input.value && state[key].length) {
        state[key].pop();
        renderField(field, state[key], errorBox);
      }
    });

    input.addEventListener('paste', (event) => {
      const text = (event.clipboardData || window.clipboardData).getData('text');
      if (text && EMAIL_DELIMITERS_RE.test(text)) {
        event.preventDefault();
        add(text);
        input.value = '';
      }
    });

    input.addEventListener('blur', () => {
      if (input.value.trim()) {
        add(input.value);
        input.value = '';
      }
    });
  });

  return {
    load(emails) {
      state.to = Array.isArray(emails && emails.to) ? emails.to.slice() : [];
      state.cc = Array.isArray(emails && emails.cc) ? emails.cc.slice() : [];
      state.bcc = Array.isArray(emails && emails.bcc) ? emails.bcc.slice() : [];
      FIELDS.forEach((key) => {
        const field = editor.querySelector(`.email-field[data-field="${key}"]`);
        field.querySelector('.email-input').value = '';
        field.querySelector('.email-error').textContent = '';
        renderField(field, state[key], field.querySelector('.email-error'));
      });
    },
    collect() {
      return { to: state.to.slice(), cc: state.cc.slice(), bcc: state.bcc.slice() };
    },
    invalidCount() {
      return FIELDS.reduce((sum, key) =>
        sum + state[key].filter((v) => !isValidEmail(v)).length, 0);
    }
  };
}
