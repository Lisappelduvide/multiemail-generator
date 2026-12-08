"""本地静态服务 + JSON 数据 API（Python 3 标准库，零外部依赖）。

用法：python server/server.py [port]
      Windows 下推荐双击 start.bat，用 pythonw.exe 在后台静默运行。
仅监听 127.0.0.1；API 需要 X-Local-App: 1 头，且只允许本机同源页面调用。
数据文件：data/templates.json、data/groups.json、data/settings.json
运行日志：server.log（UTF-8；只记事件与错误类型，不记录邮件正文和邮箱地址）
进程标识：data/server.pid（供 stop.bat 精确停止本项目服务）
"""
import json
import logging
import os
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from contextlib import contextmanager
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from logging.handlers import RotatingFileHandler

import docx_import

try:
    import msvcrt
except ImportError:  # 非 Windows 环境仅使用进程内锁
    msvcrt = None

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, 'data')
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765

LOG_PATH = os.path.join(ROOT, 'server.log')
PID_PATH = os.path.join(DATA_DIR, 'server.pid')
STOP_FLAG = os.path.join(DATA_DIR, '.stop-request')
LOG_FORMAT = '%(asctime)s [%(levelname)s] %(message)s'
LOG_DATE_FORMAT = '%Y-%m-%d %H:%M:%S'

log = logging.getLogger('mailserver')


def setup_logging():
    """日志写入项目根目录 server.log（UTF-8，滚动 2MB x 4）。

    日志不可用时只降级、不阻断服务；pythonw.exe 下没有控制台也不会报错。
    """
    if log.handlers:
        return log
    log.setLevel(logging.INFO)
    log.propagate = False
    handler = None
    try:
        handler = RotatingFileHandler(LOG_PATH, maxBytes=2 * 1024 * 1024, backupCount=3,
                                      encoding='utf-8', delay=True)
    except OSError as exc:
        print(f'警告：无法创建日志文件 {LOG_PATH}（{exc}），本次运行不写日志。')
    if handler is not None:
        handler.setFormatter(logging.Formatter(LOG_FORMAT, LOG_DATE_FORMAT))
        log.addHandler(handler)
    return log


def write_pid_file():
    """记录当前服务进程 PID（第一行 PID，第二行端口），供 stop.bat 精确停止。"""
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        with open(PID_PATH, 'w', encoding='utf-8', newline='\n') as handle:
            handle.write(f'{os.getpid()}\n')
            handle.write(f'{PORT}\n')
        return True
    except OSError as exc:
        log.warning('PID 文件写入失败 path=%s error=%s', PID_PATH, exc)
        return False


def remove_pid_file():
    """只删除属于当前进程的 PID 文件，避免误删其他实例的记录。"""
    try:
        if not os.path.isfile(PID_PATH):
            return
        with open(PID_PATH, 'r', encoding='utf-8') as handle:
            recorded = handle.readline().strip()
        if recorded and recorded != str(os.getpid()):
            return
        os.remove(PID_PATH)
    except OSError as exc:
        log.warning('PID 文件清理失败 path=%s error=%s', PID_PATH, exc)


def install_signal_handlers():
    """Ctrl+C / 关闭控制台 / 终止信号时走正常退出流程，确保记录停止时间。"""
    def _stop(signum, _frame):
        log.info('收到信号 %s，准备停止服务。', signum)
        raise KeyboardInterrupt

    for name in ('SIGINT', 'SIGTERM', 'SIGBREAK'):
        sig = getattr(signal, name, None)
        if sig is None:
            continue
        try:
            signal.signal(sig, _stop)
        except (OSError, ValueError, RuntimeError):
            pass


def start_stop_watcher(server):
    """轮询停止标记文件，让 stop.bat 能优雅停止 pythonw 后台进程。

    pythonw.exe 没有控制台，外部无法发送 Ctrl+C，强制结束又无法记录停止时间，
    因此用 data/.stop-request 作为停止信号：stop.bat 创建它，本线程消费后退出。
    """
    def _watch():
        while True:
            time.sleep(0.4)
            if not os.path.isfile(STOP_FLAG):
                continue
            try:
                os.remove(STOP_FLAG)
            except OSError:
                pass
            log.info('收到停止请求（data/.stop-request），服务即将退出。')
            server.shutdown()
            return

    threading.Thread(target=_watch, name='stop-watcher', daemon=True).start()


DATA_FILES = ('templates.json', 'groups.json', 'settings.json')
EMPTY = {
    'templates.json': {'version': 1, 'templates': []},
    'groups.json': {'version': 1, 'groups': [], 'bundles': []},
    'settings.json': {'version': 1, 'initialized': False, 'migratedFromLocalStorage': False,
                      'activeId': '', 'groupFilter': '__all__', 'values': {}, 'sharedValues': {}}
}
ALLOWED_INPUT_TYPES = {'text', 'textarea', 'number', 'date', 'select'}
VAR_RE = re.compile(r'^[A-Za-z_][A-Za-z0-9_]*$')
MAX_TEMPLATES = 500
MAX_PARAMS = 200
MAX_EMAILS = 100
MAX_TEXT = 200000
MAX_BODY_BYTES = 12 * 1024 * 1024
MAX_DOCX_BYTES = 20 * 1024 * 1024  # DOCX 导入文件大小上限

_write_lock = threading.RLock()


class DataError(Exception):
    def __init__(self, message, status=400, file=None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.file = file


def data_path(name):
    """只允许访问固定的三个数据文件，杜绝路径穿越。"""
    if name not in DATA_FILES:
        raise DataError('不允许访问该数据文件。', 400, name)
    return os.path.join(DATA_DIR, name)


@contextmanager
def data_lock():
    """进程内互斥 + 跨进程文件锁，避免并发写入互相覆盖。"""
    with _write_lock:
        lock_path = os.path.join(DATA_DIR, '.lock')
        with open(lock_path, 'a+b') as handle:
            locked = False
            if msvcrt is not None:  # Windows
                deadline = time.time() + 5
                while True:
                    try:
                        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                        locked = True
                        break
                    except OSError:
                        if time.time() >= deadline:
                            raise DataError('数据文件正被其他进程占用，请稍后重试。', 503)
                        time.sleep(0.05)
            try:
                yield
            finally:
                if locked:
                    try:
                        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                    except OSError:
                        pass


def read_json(name, required=False):
    """返回 (数据, 是否存在)。JSON 损坏时抛出可显示的错误。"""
    path = data_path(name)
    if not os.path.isfile(path):
        if required:
            raise DataError(f'{name} 不存在。', 409, name)
        return None, False
    try:
        with open(path, 'r', encoding='utf-8') as handle:
            return json.load(handle), True
    except json.JSONDecodeError as exc:
        log.error('JSON 读取失败 file=%s 位置=%s行%s列 原因=%s', name, exc.lineno, exc.colno, exc.msg)
        raise DataError(
            f'{name} 格式错误（第 {exc.lineno} 行第 {exc.colno} 列）：{exc.msg}。请修复文件或使用重建功能。',
            409, name
        )
    except UnicodeDecodeError as exc:
        log.error('JSON 读取失败 file=%s 编码错误=%s', name, exc.reason)
        raise DataError(f'{name} 不是有效的 UTF-8 文件：{exc.reason}。', 409, name)
    except OSError as exc:
        log.error('JSON 读取失败 file=%s 系统错误=%s', name, exc)
        raise DataError(f'{name} 读取失败：{exc.strerror or exc}。', 500, name)


def atomic_write_many(items):
    """所有文件先写临时文件，再统一原子替换；失败时清理临时文件。"""
    names = ','.join(name for name, _ in items)
    try:
        with data_lock():
            prepared = []
            try:
                for name, obj in items:
                    path = data_path(name)
                    fd, tmp = tempfile.mkstemp(prefix='.tmp-', suffix='.json', dir=DATA_DIR)
                    with os.fdopen(fd, 'w', encoding='utf-8', newline='\n') as handle:
                        json.dump(obj, handle, ensure_ascii=False, indent=2)
                        handle.write('\n')
                        handle.flush()
                        os.fsync(handle.fileno())
                    prepared.append((tmp, path))
                for tmp, path in prepared:
                    os.replace(tmp, path)
                prepared = []
            finally:
                for tmp, _ in prepared:
                    try:
                        os.remove(tmp)
                    except OSError:
                        pass
    except DataError as exc:
        log.error('JSON 写入失败 files=%s 原因=%s', names, exc.message)
        raise
    except OSError as exc:
        log.error('JSON 写入失败 files=%s 系统错误=%s', names, exc)
        raise DataError(f'数据写入失败：{exc.strerror or exc}。', 500)
    except Exception as exc:  # noqa: BLE001 - 任何异常都要落日志并告知前端
        log.exception('JSON 写入失败 files=%s', names)
        raise DataError(f'数据写入失败：{exc}。', 500)


def as_text(value, field, maxlen=MAX_TEXT, allow_empty=True):
    if value is None:
        return ''
    if not isinstance(value, str):
        raise DataError(f'{field} 必须是字符串。')
    text = value.replace('\x00', '')[:maxlen]
    if not allow_empty and not text.strip():
        raise DataError(f'{field} 不能为空。')
    return text


def as_bool(value):
    return value is True


def as_object(value, field):
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise DataError(f'{field} 必须是对象。')
    return value


def normalize_template(raw, index):
    tag = f'第 {index + 1} 个模板'
    if not isinstance(raw, dict):
        raise DataError(f'{tag}格式无效。')
    template_id = as_text(raw.get('id'), f'{tag}的 id', 200, allow_empty=False)
    name = as_text(raw.get('name'), f'{tag}的名称', 300, allow_empty=False)
    emails = as_object(raw.get('emails'), f'{tag}的 emails')
    email_out = {}
    for key in ('to', 'cc', 'bcc'):
        values = emails.get(key, [])
        if not isinstance(values, list):
            raise DataError(f'{tag}的 emails.{key} 必须是数组。')
        items = [as_text(v, f'{tag}的邮箱地址', 300) for v in values[:MAX_EMAILS]]
        email_out[key] = list(dict.fromkeys(v for v in items if v))
    attachment = as_object(raw.get('attachment'), f'{tag}的 attachment')
    raw_params = raw.get('params', [])
    if not isinstance(raw_params, list):
        raise DataError(f'{tag}的 params 必须是数组。')
    params = []
    seen = set()
    for p in raw_params[:MAX_PARAMS]:
        if not isinstance(p, dict):
            raise DataError(f'{tag}的参数格式无效。')
        variable = as_text(p.get('variable'), f'{tag}的参数标识符', 100, allow_empty=False)
        if not VAR_RE.fullmatch(variable):
            raise DataError(f'{tag}的参数标识符无效：{variable}')
        if variable in seen:
            raise DataError(f'{tag}的参数标识符重复：{variable}')
        seen.add(variable)
        input_type = as_text(p.get('inputType'), f'{tag}的 inputType', 30)
        options = p.get('options', [])
        params.append({
            'variable': variable,
            'label': as_text(p.get('label'), f'{tag}的参数名称', 200) or variable,
            'type': 'fixed' if p.get('type') == 'fixed' else 'dynamic',
            'inputType': input_type if input_type in ALLOWED_INPUT_TYPES else 'text',
            'defaultValue': as_text(p.get('defaultValue'), f'{tag}的默认值'),
            'required': as_bool(p.get('required')),
            'options': [as_text(o, f'{tag}的选项', 300) for o in options[:100]]
                       if isinstance(options, list) else []
        })
    return {
        'id': template_id,
        'name': name,
        'groupId': as_text(raw.get('groupId'), f'{tag}的 groupId', 200),
        'bundleId': as_text(raw.get('bundleId'), f'{tag}的 bundleId', 200),
        'sourcePath': as_text(raw.get('sourcePath'), f'{tag}的 sourcePath', 1000),
        'subject': as_text(raw.get('subject'), f'{tag}的标题模板', MAX_TEXT),
        'body': as_text(raw.get('body'), f'{tag}的正文模板', MAX_TEXT),
        'emails': email_out,
        'attachment': {
            'enabled': as_bool(attachment.get('enabled')),
            'description': as_text(attachment.get('description'), f'{tag}的附件说明', 2000),
            'defaultPath': as_text(attachment.get('defaultPath'), f'{tag}的默认附件路径', 2000),
            'mandatory': as_bool(attachment.get('mandatory')),
            'allowMultiple': as_bool(attachment.get('allowMultiple'))
        },
        'params': params
    }


def normalize_definitions(raw, key):
    items = raw.get(key, []) if isinstance(raw, dict) else (raw or [])
    if not isinstance(items, list):
        raise DataError(f'{key} 必须是数组。')
    out = []
    seen = set()
    for item in items[:500]:
        if not isinstance(item, dict):
            raise DataError(f'{key} 中存在无效条目。')
        ident = as_text(item.get('id'), f'{key} 的 id', 200, allow_empty=False)
        if ident in seen:
            continue
        seen.add(ident)
        order = item.get('order', 0)
        if isinstance(order, bool) or not isinstance(order, int):
            order = 0
        out.append({'id': ident, 'name': as_text(item.get('name'), f'{key} 的 name', 300) or ident,
                    'order': order})
    return out


def normalize_string_map(value, field):
    outer = as_object(value, field)
    out = {}
    for key, inner in outer.items():
        key = as_text(key, f'{field} 的键', 300)
        if not key or not isinstance(inner, dict):
            continue
        out[key] = {as_text(k, f'{field} 的参数名', 200): as_text(v, f'{field} 的值', MAX_TEXT)
                    for k, v in inner.items() if isinstance(k, str)}
    return out


def normalize_state(payload, migration=False):
    if not isinstance(payload, dict):
        raise DataError('提交的数据根节点必须是对象。')
    raw_templates = as_object(payload.get('templates'), 'templates')
    templates = raw_templates.get('templates', [])
    if not isinstance(templates, list):
        raise DataError('templates.templates 必须是数组。')
    if len(templates) > MAX_TEMPLATES:
        raise DataError(f'模板数量超过上限 {MAX_TEMPLATES}。')

    raw_groups = as_object(payload.get('groups'), 'groups')
    raw_settings = as_object(payload.get('settings'), 'settings')

    settings = {
        'version': 1,
        'initialized': as_bool(raw_settings.get('initialized', True)),
        'migratedFromLocalStorage': as_bool(raw_settings.get('migratedFromLocalStorage')) or migration,
        'activeId': as_text(raw_settings.get('activeId'), 'activeId', 200),
        'groupFilter': as_text(raw_settings.get('groupFilter'), 'groupFilter', 300) or '__all__',
        'values': normalize_string_map(raw_settings.get('values'), 'values'),
        'sharedValues': normalize_string_map(raw_settings.get('sharedValues'), 'sharedValues')
    }
    return {
        'templates.json': {'version': 1, 'templates': [normalize_template(t, i) for i, t in enumerate(templates)]},
        'groups.json': {'version': 1, 'groups': normalize_definitions(raw_groups, 'groups'),
                        'bundles': normalize_definitions(raw_groups, 'bundles')},
        'settings.json': settings
    }


class LocalServer(ThreadingHTTPServer):
    # Windows 下 SO_REUSEADDR 会允许重复绑定同一端口，必须关闭以保证单实例
    allow_reuse_address = False
    daemon_threads = True


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        # 静态页面与 ES 模块一律不缓存，避免功能改版后浏览器仍使用旧文件
        if not self.path.startswith('/api/'):
            self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, fmt, *args):
        pass

    def _send_json(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def _api_authorized(self):
        if self.headers.get('X-Local-App') != '1':
            return False
        origin = self.headers.get('Origin')
        if origin:
            parsed = urllib.parse.urlparse(origin)
            return parsed.scheme == 'http' and parsed.netloc in (
                f'127.0.0.1:{PORT}', f'localhost:{PORT}'
            )
        return True

    def _read_json(self):
        if self.headers.get('Content-Type', '').split(';')[0].strip() != 'application/json':
            raise DataError('请求必须使用 application/json。', 415)
        try:
            length = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            raise DataError('Content-Length 无效。', 400)
        if length <= 0 or length > MAX_BODY_BYTES:
            raise DataError('请求体为空或过大。', 413)
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode('utf-8'))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise DataError(f'请求体不是有效的 UTF-8 JSON：{exc}', 400)

    def _load_state(self):
        result = {'templates': None, 'groups': None, 'settings': None, 'missing': []}
        for name, key in (('templates.json', 'templates'), ('groups.json', 'groups'),
                          ('settings.json', 'settings')):
            data, exists = read_json(name)
            if not exists:
                result['missing'].append(name)
                result[key] = None
            else:
                result[key] = data
        return result

    def _read_bytes(self, max_bytes):
        """读取原始二进制请求体（用于 DOCX 上传），超限直接拒绝。"""
        try:
            length = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            raise DataError('Content-Length 无效。', 400)
        if length <= 0 or length > max_bytes:
            raise DataError('请求体为空或超过大小限制。', 413)
        return self.rfile.read(length)

    def _handle_docx_import(self):
        """DOCX 模板导入：接收原始字节，内存解析后返回识别结果。

        安全约束：仅本机同源页面可调用（_api_authorized）；只允许 .docx
        扩展名与 ZIP 魔数；文件内容仅在内存中解析，从不写入磁盘；
        日志只记录文件名与大小，不记录解析出的业务内容。
        """
        parsed = urllib.parse.urlparse(self.path)
        query = urllib.parse.parse_qs(parsed.query)
        filename = (query.get('name', [''])[0] or '').strip()
        if not filename.lower().endswith('.docx'):
            raise DataError('仅支持导入 .docx 格式的 Word 文档。', 415)
        raw = self._read_bytes(MAX_DOCX_BYTES)
        if raw[:2] != b'PK':
            raise DataError('文件内容不是有效的 DOCX（ZIP）格式。', 400)
        result = docx_import.parse_docx_bytes(raw, filename)
        log.info('DOCX 导入解析成功 file=%s size=%d', filename, len(raw))
        self._send_json(200, {'ok': True, 'result': result})

    def _handle_infer_placeholders(self):
        """编辑器「从示例推断占位符」：接收标题/正文文本，复用导入替换规则。

        仅本机同源页面可调用；文本长度受 MAX_TEXT 限制；不写日志正文。
        """
        payload = self._read_json()
        if not isinstance(payload, dict):
            raise DataError('请求体必须是 JSON 对象。')
        subject = payload.get('subject', '')
        body = payload.get('body', '')
        if not isinstance(subject, str) or not isinstance(body, str):
            raise DataError('标题与正文必须是文本。')
        if not subject.strip() and not body.strip():
            raise DataError('请先填写邮件标题或正文示例。')
        try:
            result = docx_import.infer_placeholders(subject, body)
        except ValueError as exc:
            raise DataError(str(exc))
        log.info('占位符推断成功 subjectLen=%d bodyLen=%d params=%d',
                 len(subject), len(body), len(result.get('params', [])))
        self._send_json(200, {'ok': True, 'result': result})

    def _handle_api(self, method):
        if not self._api_authorized():
            self._send_json(403, {'error': '仅允许本机应用页面访问 API。'})
            return
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        try:
            if method == 'GET' and path == '/api/state':
                self._send_json(200, self._load_state())
                return
            if method == 'PUT' and path == '/api/state':
                state = normalize_state(self._read_json())
                atomic_write_many(list(state.items()))
                self._send_json(200, {'ok': True, 'savedAt': datetime.now(timezone.utc).isoformat()})
                return
            if method == 'POST' and path == '/api/migrate':
                payload = self._read_json()
                with data_lock():
                    existing, exists = read_json('settings.json')
                    if exists and isinstance(existing, dict) and existing.get('migratedFromLocalStorage') is True:
                        self._send_json(200, {'alreadyMigrated': True, 'state': self._load_state()})
                        return
                state = normalize_state(payload, migration=True)
                atomic_write_many(list(state.items()))
                self._send_json(200, {'ok': True, 'state': self._load_state()})
                return
            if method == 'POST' and path == '/api/recover':
                body = self._read_json()
                name = body.get('file') if isinstance(body, dict) else None
                if name not in DATA_FILES:
                    raise DataError('请指定要重建的数据文件。')
                items = [(name, json.loads(json.dumps(EMPTY[name], ensure_ascii=False)))]
                if name == 'templates.json':
                    settings, exists = read_json('settings.json')
                    if not exists or not isinstance(settings, dict):
                        settings = json.loads(json.dumps(EMPTY['settings.json'], ensure_ascii=False))
                    settings['initialized'] = False
                    items.append(('settings.json', settings))
                atomic_write_many(items)
                self._send_json(200, {'ok': True, 'state': self._load_state()})
                return
            if method == 'POST' and path == '/api/import-docx':
                self._handle_docx_import()
                return
            if method == 'POST' and path == '/api/infer-placeholders':
                self._handle_infer_placeholders()
                return
            self._send_json(404, {'error': 'API 路径不存在。'})
        except DataError as exc:
            if exc.status >= 500:
                log.error('API 失败 %s %s -> %s %s', method, path, exc.status, exc.message)
            else:
                log.warning('API 拒绝 %s %s -> %s %s', method, path, exc.status, exc.message)
            self._send_json(exc.status, {'error': exc.message, 'file': exc.file})
        except Exception as exc:  # noqa: BLE001 - 明确告知前端，避免静默失败
            log.exception('API 未处理异常 %s %s', method, path)
            self._send_json(500, {'error': f'服务器处理失败：{exc}'})

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.startswith('/api/'):
            self._handle_api('GET')
            return
        # 运行时数据只能通过 API 访问，禁止静态直读或目录列表
        # 先解码并规范化路径，避免 /x/../data/... 之类的绕过
        safe_path = os.path.normpath(urllib.parse.unquote(parsed.path)).replace('\\', '/')
        if safe_path in ('/data', '/data/') or safe_path.startswith('/server/'):
            self.send_error(404, 'Not Found')
            return
        # 日志与批处理脚本不对页面暴露
        if safe_path.startswith('/server.log') or safe_path.endswith(('/start.bat', '/stop.bat')):
            self.send_error(404, 'Not Found')
            return
        if safe_path.startswith('/data/') and os.path.basename(safe_path) in DATA_FILES + (
                '.lock', 'server.pid', '.stop-request'):
            self.send_error(404, 'Not Found')
            return
        if parsed.path == '/open-folder':
            if self.headers.get('X-Local-App') != '1':
                self.send_error(403, 'Forbidden')
                return
            params = urllib.parse.parse_qs(parsed.query)
            folder = params.get('path', [''])[0]
            if not os.path.isabs(folder) or not os.path.isdir(folder):
                self.send_error(400, 'Invalid folder')
                return
            try:
                if hasattr(os, 'startfile'):
                    os.startfile(folder)
                else:
                    subprocess.Popen(['explorer', folder])
                self.send_response(204)
                self.end_headers()
            except Exception as exc:
                log.warning('打开本地目录失败 path=%s 错误=%s', folder, exc)
                self.send_error(500, str(exc))
            return
        return super().do_GET()

    def do_PUT(self):
        if urllib.parse.urlparse(self.path).path.startswith('/api/'):
            self._handle_api('PUT')
        else:
            self.send_error(405, 'Method Not Allowed')

    def do_POST(self):
        if urllib.parse.urlparse(self.path).path.startswith('/api/'):
            self._handle_api('POST')
        else:
            self.send_error(405, 'Method Not Allowed')


def main():
    setup_logging()
    os.makedirs(DATA_DIR, exist_ok=True)
    log.info('==== 服务启动 pid=%s port=%s ====', os.getpid(), PORT)
    log.info('项目根目录：%s', ROOT)
    try:
        server = LocalServer(('127.0.0.1', PORT), Handler)
    except OSError as exc:
        log.error('启动失败 pid=%s port=%s 错误=%s', os.getpid(), PORT, exc)
        print(f'无法启动：127.0.0.1:{PORT} 已被占用（{exc}）。')
        print('若本应用已在运行，请直接打开页面；否则请用 stop.bat 或任务管理器结束占用进程。')
        sys.exit(1)
    install_signal_handlers()
    # 清掉上次残留的停止标记，避免启动后立即被误停
    if os.path.isfile(STOP_FLAG):
        try:
            os.remove(STOP_FLAG)
        except OSError:
            pass
    write_pid_file()
    start_stop_watcher(server)
    print(f'Server running at http://127.0.0.1:{PORT}/index.html')
    print(f'Data directory: {DATA_DIR}')
    print(f'Log file: {LOG_PATH}')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log.info('收到中断信号，准备停止服务。')
    except Exception:  # noqa: BLE001 - 记录未处理异常后再退出
        log.exception('服务运行期间出现未处理异常。')
        raise
    finally:
        try:
            server.server_close()
        finally:
            remove_pid_file()
            log.info('==== 服务停止 pid=%s port=%s ====', os.getpid(), PORT)


if __name__ == '__main__':
    main()
