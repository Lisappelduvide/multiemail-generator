"""DOCX 模板导入解析模块（Python 标准库，零外部依赖）。

只负责「读取 + 识别」，不写任何文件；由 server.py 的 /api/import-docx
端点在内存中调用。解析结果为纯 JSON 结构，供前端导入预览页展示与编辑。

识别思路：
1. DOCX 本质是 ZIP + XML，用 zipfile + xml.etree 解析 word/document.xml。
2. 按文档顺序提取段落与表格，保留每个文本段（run）的字体颜色，
   红色字体片段单独记录，作为变量识别的重要线索。
3. 从「字段标签 → 值」结构（表格行、`标签：值` 段落）中按别名规则
   识别模板名称、收件人/抄送/密送/发件人、邮件标题、邮件正文等字段。
4. 对标题/正文做占位符替换：已有 {{var}} 保留；PO 号、数量、批次号、
   产品名称等按模式识别为 {{po}} {{quantity}} {{product}} {{batch}}，
   数量单位（pcs）保留在占位符外；截图位置保留为普通文字标记（如「（+输出数据截图）」），
   不作为占位符或参数；并结合文档中的变量说明表。
5. 无法识别的内容标记为「待确认」，绝不编造字段值。
"""
import io
import re
import zipfile
import xml.etree.ElementTree as ET

W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

def _w(tag):
    return f'{{{W_NS}}}{tag}'

EMAIL_RE = re.compile(r'[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}')
IP_RE = re.compile(r'\b\d{1,3}(?:\.\d{1,3}){3}\b')

# 语义上固定的内容：不是需要每封邮件填写的变量，也不应因红字被标记为未知变量
FIXED_VARS = {'company', 'country', 'project', 'partner', 'salutation', 'sftpAddress', 'sftpFolder'}

IMAGE_RE = re.compile(r'\[图片(?:\d+)?\]')

# 客户代码：A018A2 / FT12 / FB08 / R105B 等，与 template-engine 的旧数据规则一致
# 用 lookaround 而非 \b：代码常出现在下划线连接的文件名中（A018A2_3ID_…）
CODE_RE = re.compile(
    r'(?<![A-Za-z0-9])(A\d{3}[A-Z0-9]*|FT\d{2}|FB\d{2}|R\d{3}[A-Z0-9]*)(?![A-Za-z0-9])',
    re.IGNORECASE
)

KEY_RE = re.compile(r'^[A-Za-z_][A-Za-z0-9_]*$')
EXISTING_PH_RE = re.compile(r'\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}')

# 字段槽位与别名；按优先级顺序匹配（越靠前越具体）
SLOT_ALIASES = [
    ('bcc', ['密送', '密件抄送', 'bcc', '暗送']),
    ('cc', ['抄送', 'cc']),
    ('sender', ['发件人', '发送人', '发件邮箱', '发件账号', '发件地址', 'from']),
    ('to', ['收件人', '收件邮箱', '收件方', '通知人', '接收人']),
    ('subject', ['邮件标题', '通知邮件标题', '邮件主题', 'subject']),
    ('body', ['邮件正文', '通知邮件正文', '邮件正文内容', '邮件内容', '邮件内容示例', 'body']),
    ('name', ['模板名称', '模板名', '模板标题']),
]

# 变量说明表中的语义标签 → 规范参数名（canonical）
CANON_VARS = [
    (re.compile(r'po\s*号|po\s*no|采购订单|po\b', re.IGNORECASE), 'po', 'PO 号'),
    (re.compile(r'数量|quantity|出货量|投产数', re.IGNORECASE), 'quantity', '数量'),
    (re.compile(r'批次号|批次|batch', re.IGNORECASE), 'batch', '批次号'),
    (re.compile(r'产品名称|产品名|产品|product', re.IGNORECASE), 'product', '产品名称'),
    (re.compile(r'客户名|客户|customer', re.IGNORECASE), 'customer', '客户名称'),
    (re.compile(r'称呼|salutation', re.IGNORECASE), 'salutation', '称呼'),
    (re.compile(r'密码|password', re.IGNORECASE), 'password', '密码'),
    (re.compile(r'sftp|服务器地址|sftp地址', re.IGNORECASE), 'sftpAddress', 'SFTP 地址'),
]

PO_RE = re.compile(r'(?i)\bPO\s*#\s*[Xx*0-9]{4,}')
# 数量单位不属于变量值：{{quantity}}pcs，而不是 {{quantity}}
QTY_RE = re.compile(
    r'(?<![\d.])(\d{1,3}(?:[,，]\d{3})+(?:\.\d+)?|\d{4,})(\s*)'
    r'((?:pcs|pieces)\b\.?)', re.IGNORECASE
)
BATCH_RE = re.compile(r'\b[A-Z]{1,2}\d{2}[A-Z]\d{2}\b')
# 密码示例：连续 6 个以上星号（如 *******）。仅在编辑器「从示例推断」路径启用，
# 不改变 DOCX 导入的既有识别行为。
PASSWORD_RE = re.compile(r'\*{6,}')

# 段落形式的「标签：值」
LABEL_VALUE_RE = re.compile(r'^\s*([^:：]{2,40})[:：]\s*(\S.*)$')

# 占位符替换后，识别夹在数量（含可能保留的单位）与批次之间的产品名称片段。
# 分隔符允许换行（文档示例常折行），批次号允许【】包裹（A125 等模板格式）。
PRODUCT_BRIDGE_RE = re.compile(
    r'(\{\{quantity\}\})(\s*(?:pcs|pieces)\b\.?)?[ \t\r\n]+([^{}\n\t]+?)'
    r'([ \t\r\n]+)([【\[]?\s*)(\{\{batch\}\})(\s*[】\]]?)', re.IGNORECASE
)

MAX_TEXT = 200000


# ---------------------------------------------------------------------------
# DOCX XML 解析层
# ---------------------------------------------------------------------------

def _is_red_color(val):
    """判断 OOXML 颜色值是否属于红色系（红色字体通常用于标记变量）。"""
    if not val:
        return False
    text = str(val).strip().lower()
    if text in ('red',):
        return True
    if not re.fullmatch(r'[0-9a-f]{6}', text):
        return False
    r = int(text[0:2], 16)
    g = int(text[2:4], 16)
    b = int(text[4:6], 16)
    return r >= 140 and g <= 100 and b <= 100


class Para:
    """一个段落：合并文本、红色片段、是否只含图片。"""

    __slots__ = ('text', 'reds', 'images', 'style')

    def __init__(self):
        self.text = ''
        self.reds = []       # 红色 run 的文本片段
        self.images = 0      # 内嵌图片数量
        self.style = ''

    @property
    def has_image(self):
        return self.images > 0

    def is_image_only(self):
        return self.images > 0 and not self.text.strip()


def _parse_paragraph(p_el):
    """提取段落文本与红色片段；run 顺序按文档流处理。"""
    para = Para()
    current_red = False
    pending_red_text = []
    for el in p_el.iter():
        tag = el.tag
        if tag == _w('r'):
            # 进入新 run：上一步攒的红色片段落地
            if pending_red_text:
                para.reds.append(''.join(pending_red_text))
                pending_red_text = []
            current_red = False
        elif tag == _w('color'):
            current_red = _is_red_color(el.get(_w('val')))
        elif tag == _w('highlight'):
            if str(el.get(_w('val')) or '').lower() in ('red', 'yellow'):
                current_red = True
        elif tag == _w('t'):
            # Word 常用不换行空格（\xa0）排版，统一成普通空格再做规则匹配
            chunk = (el.text or '').replace('\xa0', ' ').replace('\u3000', ' ')
            para.text += chunk
            if current_red and chunk.strip():
                pending_red_text.append(chunk)
        elif tag == _w('br'):
            para.text += '\n'
        elif tag == _w('tab'):
            para.text += '\t'
        elif tag in (_w('drawing'), _w('pict'), _w('object')):
            para.images += 1
            para.text += '[图片]'
    if pending_red_text:
        para.reds.append(''.join(pending_red_text))
    style_el = p_el.find(f"{_w('pPr')}/{_w('pStyle')}")
    if style_el is not None:
        para.style = str(style_el.get(_w('val')) or '')
    para.text = para.text[:MAX_TEXT]
    return para


def _parse_document(xml_bytes):
    """解析 document.xml，返回按文档顺序排列的 block 列表。

    block: {'type': 'para', 'para': Para} 或
           {'type': 'table', 'rows': [{'label': str, 'cells': [Para, ...]}]}
    """
    root = ET.fromstring(xml_bytes)
    body = root.find(_w('body'))
    if body is None:
        raise ValueError('DOCX 中找不到 document body，文件可能不是 Word 文档。')
    blocks = []
    for child in body:
        if child.tag == _w('p'):
            blocks.append({'type': 'para', 'para': _parse_paragraph(child)})
        elif child.tag == _w('tbl'):
            rows = []
            for tr in child.findall(_w('tr')):
                cells = []
                for tc in tr.findall(_w('tc')):
                    cell_paras = [_parse_paragraph(p) for p in tc.findall(_w('p'))]
                    if not cell_paras:
                        cell_paras = [Para()]
                    cells.append(cell_paras)
                if cells:
                    rows.append({'cells': cells})
            blocks.append({'type': 'table', 'rows': rows})
    return blocks


# ---------------------------------------------------------------------------
# 字段提取与分类
# ---------------------------------------------------------------------------

class Field:
    """「标签 → 多行值」字段候选，附带红色片段与图片信息。"""

    __slots__ = ('label', 'lines', 'reds', 'images', 'index')

    def __init__(self, label, index):
        self.label = label.strip()
        self.lines = []      # 值的多行文本
        self.reds = []
        self.images = 0
        self.index = index

    def value_text(self):
        return '\n'.join(self.lines)

    def emails(self):
        out = []
        for line in self.lines:
            for match in EMAIL_RE.finditer(line):
                addr = match.group(0)
                if addr not in out:
                    out.append(addr)
        return out


def _cell_text(cell_paras):
    return '\n'.join(p.text.strip() for p in cell_paras if p.text.strip())


def _extract_fields(blocks):
    """按文档顺序收集字段候选：表格行 + 「标签：值」段落。"""
    fields = []

    def _feed(label, value_lines, reds, images):
        label = (label or '').strip().strip('：:').strip()
        if not label or len(label) > 60:
            return
        clean_lines = [ln for ln in value_lines if ln is not None]
        field = Field(label, len(fields))
        field.lines = clean_lines[:200]
        field.reds = [r for r in reds if r and r.strip()]
        field.images = images
        fields.append(field)

    for block in blocks:
        if block['type'] == 'table':
            for row in block['rows']:
                cells = row['cells']
                texts = [_cell_text(c) for c in cells]
                non_empty = [i for i, t in enumerate(texts) if t]
                if not non_empty:
                    continue
                # 首列为空、值单元格以【字段标记】开头：把标记当字段名，其余为值
                # （真实 DOCX 的邮件正文示例就采用这种排版）
                if len(non_empty) == 1 and non_empty[0] > 0:
                    cell = cells[non_empty[0]]
                    first = next((i for i, p in enumerate(cell) if p.text.strip()), None)
                    if first is not None:
                        marker = cell[first].text.strip()
                        if re.fullmatch(r'【[^】]{2,40}】', marker):
                            value_paras = cell[first + 1:]
                            reds = [r for p in value_paras for r in p.reds]
                            images = sum(p.images for p in value_paras)
                            value_lines = []
                            for p in value_paras:
                                if p.is_image_only():
                                    value_lines.append('[图片]')
                                else:
                                    value_lines.append(p.text.rstrip())
                            _feed(marker.strip('【】'), value_lines, reds, images)
                            continue
                # 两列及以上：首列作标签，其余列合并为值
                if len(non_empty) >= 2 and len(texts[non_empty[0]]) <= 60:
                    label = texts[non_empty[0]]
                    value_paras = [p for c in cells[non_empty[0] + 1:] for p in c]
                    reds = [r for p in value_paras for r in p.reds]
                    images = sum(p.images for p in value_paras)
                    value_lines = []
                    for p in value_paras:
                        if p.is_image_only():
                            value_lines.append('[图片]')
                        else:
                            # 空段落保留为空行，维持正文的换行结构
                            value_lines.append(p.text.rstrip())
                    _feed(label, value_lines, reds, images)
                else:
                    # 单列或长首列：按「标签：值」拆分每个单元格
                    for c in cells:
                        for p in c:
                            m = LABEL_VALUE_RE.match(p.text.strip()) if p.text.strip() else None
                            if m and not re.search(r'[。！？；;]', m.group(1)):
                                _feed(m.group(1), [m.group(2)], p.reds, p.images)
        else:
            p = block['para']
            text = p.text.strip()
            if not text:
                continue
            m = LABEL_VALUE_RE.match(text)
            if m and not re.search(r'[。！？；;]', m.group(1)):
                _feed(m.group(1), [m.group(2)], p.reds, p.images)
    return fields


# 单元格内的行内角色标签：按前缀分类邮箱，而不是把所有邮箱都当收件人
ROLE_MARKERS = [
    ('sender', ['发件人', '发件邮箱', '发送人', 'from']),
    ('cc', ['抄送', 'cc']),
    ('bcc', ['密送', '暗送', 'bcc']),
    ('to', ['收件人', '通知人', '接收人', 'to']),
]


def _split_field_emails(field, fallback_slot=None):
    """解析一个字段内按行写出的角色标签与邮箱。

    fallback_slot: 字段内没有行内角色前缀时，按字段标签的分类兜底。
    返回 (buckets, sender_text, other)：
    - buckets: to/cc/bcc 三个邮箱数组
    - sender_text: 发件人邮箱（找不到邮箱时用标签文本）
    - other: 无法归入角色的邮箱

    同一角色下的续行邮箱仍属于该角色，不擅自改判为抄送。
    """
    buckets = {'to': [], 'cc': [], 'bcc': []}
    sender_text = ''
    other = []
    current = None
    role_detected = False

    for line in field.lines:
        text = line.strip()
        role = None
        if ':' in text or '：' in text:
            prefix = re.split(r'[:：]', text, maxsplit=1)[0].lower()
            for key, aliases in ROLE_MARKERS:
                if any(alias in prefix for alias in aliases):
                    role = key
                    break
        if role:
            current = role
            role_detected = True

        addrs = EMAIL_RE.findall(text)
        if not addrs:
            continue
        if current == 'sender':
            if not sender_text:
                sender_text = addrs[0]
            continue
        target = current
        if target in buckets:
            for addr in addrs:
                if addr not in buckets[target]:
                    buckets[target].append(addr)
        else:
            other.extend(addr for addr in addrs if addr not in other)

    if not sender_text:
        for line in field.lines:
            if re.search(r'(发件人|from)', line, re.IGNORECASE):
                sender_text = line.strip()[:200]
                break

    # 字段内没有行内角色标记时，用字段标签的分类兜底
    if not role_detected and other and fallback_slot:
        if fallback_slot in buckets:
            buckets[fallback_slot] = other
            other = []
        elif fallback_slot == 'sender':
            sender_text = other[0]
            other = []
    return buckets, sender_text, other


def _classify_field(label):
    """返回字段所属槽位；无法识别返回 None。「输入数据」字段不作为收件人。"""
    low = label.lower().replace(' ', '')
    for slot, aliases in SLOT_ALIASES:
        for alias in aliases:
            if alias.lower() in low:
                if slot == 'to' and '输入' in label:
                    return None  # 输入数据通知人 ≠ 输出邮件收件人
                return slot
    return None


# ---------------------------------------------------------------------------
# 占位符分析
# ---------------------------------------------------------------------------

def _slug_variable(text, taken):
    """由红色片段生成候选参数名；纯中文等无法转写时用 var_N。"""
    base = re.sub(r'[^A-Za-z0-9]+', '_', text).strip('_').lower()[:40]
    if not base or not KEY_RE.match(base):
        base = None
    if base and base not in taken:
        return base
    index = 1
    while True:
        candidate = f'var_{index}' if not base else f'{base}_{index}'
        if candidate not in taken:
            return candidate
        index += 1


class Param:
    """占位符参数定义（含识别状态与出现位置）。"""

    __slots__ = ('variable', 'label', 'description', 'status', 'kind', 'locations', 'example')

    def __init__(self, variable, label, description='', status='auto', kind='param', example=''):
        self.variable = variable
        self.label = label or variable
        self.description = description
        self.status = status      # auto | inferred | unknown | dynamic
        self.kind = kind          # param | dynamic（动态内容，如截图）
        self.locations = []
        self.example = example    # 文档中命中的示例值，用于编辑器回填默认值

    def to_dict(self):
        return {
            'variable': self.variable,
            'label': self.label,
            'description': self.description,
            'status': self.status,
            'kind': self.kind,
            'locations': list(self.locations),
            'example': self.example
        }


def _detect_var_docs(fields):
    """从「变量说明」类表格/字段中提取语义变量文档信息。

    返回 {canonical: {'label':…, 'description':…}}；只收录看起来是说明文字的值。
    """
    docs = {}
    for field in fields:
        low = field.label.lower()
        if not re.search(r'变量|参数|字段|说明', field.label):
            # 也允许标签本身就是语义名（如单独一行「PO 号：采购订单号」）
            pass
        text = field.value_text()
        if EMAIL_RE.search(text) or len(text) > 300:
            continue
        for pattern, canonical, default_label in CANON_VARS:
            if pattern.search(field.label) and len(text) <= 200 and text.strip():
                docs.setdefault(canonical, {'label': default_label, 'description': text.strip()})
                break
    return docs


def _substitute_text(text, registry, var_docs, taken_names, location, consumed_reds,
                     detect_password=False):
    """对一段文本执行占位符替换，登记参数定义。返回替换后的文本。

    detect_password 仅在编辑器「从示例推断」路径开启；DOCX 导入保持原有行为，
    避免把真实文档中的星号内容（如掩码）误判为密码变量。
    """
    used_sources = []

    def register(variable, label, description, status, kind='param', source='', example=None):
        if variable in registry:
            param = registry[variable]
            if status == 'inferred' and param.status == 'auto':
                pass  # 保留更确定的状态
            elif status == 'auto' and param.status in ('inferred', 'unknown'):
                param.status = 'auto'
            if description and not param.description:
                param.description = description
            if label and param.label == param.variable:
                param.label = label
        else:
            registry[variable] = Param(variable, label, description, status, kind)
            taken_names.add(variable)
        if location not in registry[variable].locations:
            registry[variable].locations.append(location)
        example_value = source if example is None else example
        if example_value and not registry[variable].example:
            registry[variable].example = example_value
        if source:
            used_sources.append(source)

    po_doc = var_docs.get('po', {})
    qty_doc = var_docs.get('quantity', {})
    batch_doc = var_docs.get('batch', {})
    prod_doc = var_docs.get('product', {})
    pwd_doc = var_docs.get('password', {})

    # 1. 已有 {{var}} 占位符：原样保留
    def _keep(match):
        register(match.group(1), match.group(1), '', 'auto', source=match.group(0))
        return match.group(0)
    text = EXISTING_PH_RE.sub(_keep, text)

    # 1b. 密码示例：******* → {{password}}（仅编辑器推断路径启用）
    if detect_password:
        def _password(match):
            register('password', pwd_doc.get('label', '密码'),
                     pwd_doc.get('description', '邮件附件解压密码'),
                     'auto', source=match.group(0))
            return '{{password}}'
        text = PASSWORD_RE.sub(_password, text)

    # 2. PO 号：PO#XXXXXXXXXX → PO#{{po}}
    def _po(match):
        register('po', po_doc.get('label', 'PO 号'), po_doc.get('description', 'PO 号（采购订单号）'),
                 'auto', source=match.group(0), example=match.group(0).split('#', 1)[-1].strip())
        return f'PO#{{{{po}}}}'
    text = PO_RE.sub(_po, text)

    # 3. 数量：100,000pcs → {{quantity}}pcs（单位属于固定文本，不属于变量值）
    def _qty(match):
        register('quantity', qty_doc.get('label', '数量'), qty_doc.get('description', '出货数量'),
                 'auto', source=match.group(1))
        return '{{quantity}}' + match.group(2) + match.group(3)
    text = QTY_RE.sub(_qty, text)

    # 4. 批次号：Y26J01 → {{batch}}
    def _batch(match):
        register('batch', batch_doc.get('label', '批次号'), batch_doc.get('description', '产品批次号'),
                 'auto', source=match.group(0))
        return '{{batch}}'
    text = BATCH_RE.sub(_batch, text)

    # 5. 截图说明行保留原文标记（如「（+输出数据截图）」），不生成占位符或参数；
    #    文档中的示例图片标记在第 7 步移除。

    # 6. 产品名称：夹在数量（含单位）与批次号之间的描述性片段
    def _product(match):
        unit = match.group(2) or ''
        middle = match.group(3).strip()
        separator = match.group(4) or ' '
        open_bracket = match.group(5) or ''
        close_bracket = match.group(7) or ''
        if (len(middle) <= 60 and re.search(r'[A-Za-z]', middle)
                and not EMAIL_RE.search(middle) and '@' not in middle):
            register('product', prod_doc.get('label', '产品名称'),
                     prod_doc.get('description', '根据标题组成规则推断，请确认'),
                     'inferred', source=middle)
            return (f'{{{{quantity}}}}{unit} {{{{product}}}}'
                    f'{separator}{open_bracket}{{{{batch}}}}{close_bracket}')
        return match.group(0)
    text = PRODUCT_BRIDGE_RE.sub(_product, text)

    # 7. 移除文档中的示例图片标记；截图位置仅保留第 5 步的普通文字说明
    text = IMAGE_RE.sub('', text)
    text = re.sub(r'[ \t]+\n', '\n', text)
    text = re.sub(r'\n{3,}', '\n\n', text)

    consumed_reds.extend(used_sources)
    return text[:MAX_TEXT]


def _register_unknown_reds(reds, registry, taken_names, consumed):
    """未被替换消费、且能明确对应变量说明的红字片段 → 未识别参数（待确认）。

    真实 DOCX 中红色的 SFTP 地址、IP、以及 PO/数量的字体碎片并不是新变量，
    必须排除，否则会生成一堆无意义的 var_N 参数。
    """
    for red in reds:
        text = red.strip()
        if not text or len(text) < 3 or len(text) > 60:
            continue
        if EMAIL_RE.search(text) or IP_RE.search(text):
            continue
        if text.rstrip(':：').upper().startswith('SFTP'):
            continue  # 固定 SFTP 信息，不是变量
        # 已被替换消费的红字碎片：与任何替换源共享 3 字符片段即视为已消费
        overlap = False
        for src in consumed:
            if not src or len(src) < 3:
                continue
            if any(src[i:i + 3] in text for i in range(len(src) - 2)):
                overlap = True
                break
        if overlap:
            continue
        # 只有能对应「变量说明」语义标签，或明显是 XXXX 形态的内容才登记
        canonical = None
        for pattern, variable, label in CANON_VARS:
            if pattern.search(text):
                canonical = (variable, label)
                break
        if canonical and canonical[0] not in FIXED_VARS and canonical[0] not in registry:
            variable, label = canonical
            registry[variable] = Param(variable, label, '红色字体标记，未能自动识别变量类型', 'unknown')
        elif re.search(r'[Xx]{3,}', text) or (canonical is None and len(text) <= 20):
            variable = _slug_variable(text, taken_names)
            taken_names.add(variable)
            registry[variable] = Param(variable, text, '红色字体标记，未能自动识别变量类型', 'unknown')


# ---------------------------------------------------------------------------
# 主入口
# ---------------------------------------------------------------------------

def _clean_name_from_filename(filename):
    base = re.sub(r'\.docx$', '', filename or '', flags=re.IGNORECASE)
    base = re.sub(r'[_\s]*V?\d+(\.\d+)?[_\s]*\d{6,8}\s*$', '', base)
    base = re.sub(r'[_\s]*\d{8}\s*$', '', base)
    return base.strip('_ ')


def _guess_heading(blocks):
    """取第一个标题样式或合理的首个非字段段落作为模板名候选。"""
    for block in blocks:
        if block['type'] != 'para':
            continue
        p = block['para']
        text = p.text.strip()
        if not text or len(text) > 120:
            continue
        if p.style and (p.style.lower().startswith('heading') or p.style in ('Title', '1', '2', 'a3', 'a4')):
            return text
    return ''


def infer_placeholders(subject, body):
    """编辑器「从示例推断占位符」：对标题/正文纯文本执行与 DOCX 导入相同的替换管线。

    不解析文件、不落盘。额外识别密码示例（连续 6 位以上星号）。
    返回 {'subject': …, 'body': …, 'params': [...]}；params 含 example 字段供回填默认值。
    """
    subject = subject if isinstance(subject, str) else ''
    body = body if isinstance(body, str) else ''
    # 与 DOCX 解析管线一致：Word/网页复制的不换行空格与全角空格统一成普通空格，
    # 否则「USIM\u00a0{{batch}}」这类分隔会让产品名称/批次识别失败。
    subject = subject.replace('\xa0', ' ').replace('\u3000', ' ')
    body = body.replace('\xa0', ' ').replace('\u3000', ' ')
    if len(subject) > MAX_TEXT or len(body) > MAX_TEXT:
        raise ValueError(f'标题或正文超过 {MAX_TEXT} 字符上限。')

    registry = {}
    taken_names = set()
    consumed = []
    var_docs = {}

    subject_text = _substitute_text(subject, registry, var_docs, taken_names,
                                    'subject', consumed, detect_password=True) if subject else ''
    body_text = _substitute_text(body, registry, var_docs, taken_names,
                                 'body', consumed, detect_password=True) if body else ''

    params = [p.to_dict() for p in registry.values() if p.locations]
    return {'subject': subject_text, 'body': body_text, 'params': params}


def parse_docx_bytes(data, filename=''):
    """解析 DOCX 字节流，返回导入预览所需的完整识别结果（只读，不落盘）。"""
    if not data or len(data) < 4 or data[:4] not in (b'PK\x03\x04', b'PK\x05\x06', b'PK\x07\x08'):
        raise ValueError('文件不是有效的 DOCX（ZIP）格式。')
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        raise ValueError(f'DOCX 文件损坏或不是有效的 ZIP 容器：{exc}') from exc
    names = archive.namelist()
    if 'word/document.xml' not in names:
        raise ValueError('DOCX 中缺少 word/document.xml，无法解析正文内容。')
    try:
        xml_bytes = archive.read('word/document.xml')
    except (zipfile.BadZipFile, KeyError, RuntimeError) as exc:
        raise ValueError(f'读取 document.xml 失败：{exc}') from exc
    if not xml_bytes:
        raise ValueError('document.xml 为空，文档没有有效内容。')

    blocks = _parse_document(xml_bytes)
    if not blocks:
        raise ValueError('文档没有可识别的段落或表格内容。')

    fields = _extract_fields(blocks)
    slots = {'to': [], 'cc': [], 'bcc': [], 'sender': [], 'subject': [], 'body': [], 'name': []}
    other_fields = []
    for field in fields:
        slot = _classify_field(field.label)
        if slot and not (slot == 'name' and not field.lines):
            slots[slot].append(field)
        else:
            other_fields.append(field)

    warnings = []

    # ---- 模板名称 ----
    name = ''
    name_source = ''
    if slots['name']:
        name = slots['name'][0].lines[0].strip()
        name_source = 'document'
    if not name:
        name = _guess_heading(blocks)
        if name:
            name = _clean_name_from_filename(name) or name
            name_source = 'document'
    if not name:
        name = _clean_name_from_filename(filename)
        name_source = 'filename'
        if not name:
            raise ValueError('无法确定模板名称：文档与文件名都没有有效标题。')

    # ---- 邮箱分类（按行内「发件人/收件人/抄送/密送」前缀）----
    emails = {'to': [], 'cc': [], 'bcc': []}
    unclassified = []
    sender = ''
    for slot in ('to', 'cc', 'bcc', 'sender'):
        for field in slots[slot]:
            buckets, sender_text, other = _split_field_emails(field, slot)
            for key in ('to', 'cc', 'bcc'):
                for addr in buckets[key]:
                    if addr not in emails[key]:
                        emails[key].append(addr)
            if sender_text and not sender:
                sender = sender_text
            for addr in other:
                if addr not in unclassified:
                    unclassified.append(addr)

    # 未归入 To/CC/BCC/发件人的邮箱 → 待确认，不合并进收件人
    unclassified = []
    for field in other_fields:
        for addr in field.emails():
            if addr not in unclassified and addr != sender and addr not in emails['to'] \
                    and addr not in emails['cc'] and addr not in emails['bcc']:
                unclassified.append(addr)
    if unclassified:
        warnings.append(
            f'有 {len(unclassified)} 个邮箱地址无法明确判断用途（如联系人字段），'
            '未自动加入收件人，请在下方查看后手动处理。'
        )

    # ---- 邮件标题 ----
    subject_fields = [f for f in slots['subject'] if f.value_text().strip()]
    subject_field = None
    if subject_fields:
        # 优先选择像「示例标题」的值：含 PO#、数字+pcs 或更长
        subject_field = max(
            subject_fields,
            key=lambda f: (3 if PO_RE.search(f.value_text()) else 0)
            + (2 if QTY_RE.search(f.value_text()) else 0)
            + min(len(f.value_text()) / 20, 2)
        )
    subject_original = ''
    if subject_field:
        # 标题示例单元格常附带「默认格式：…」说明行，只取真正的示例标题
        for line in subject_field.lines:
            stripped = line.strip()
            if not stripped or re.match(r'^(默认格式|格式说明|示例格式|格式)\s*[:：]', stripped):
                continue
            subject_original = stripped
            break
    if not subject_original:
        warnings.append('未在文档中找到邮件标题字段，请手动填写邮件标题模板。')

    # ---- 邮件正文 ----
    def _body_score(field):
        """真实正文示例应优先于「邮件格式组成部分」之类的说明文字。"""
        text = field.value_text()
        score = 0
        if re.search(r'(?im)^\s*(dear|hi|hello|good morning|尊敬的|亲爱的)\b', text):
            score += 10
        if re.search(r'(组成部分|格式说明|邮件格式组成)', text):
            score -= 10
        return score + min(len(text) / 50, 3)

    body_fields = [f for f in slots['body'] if f.value_text().strip()]
    body_field = None
    if body_fields:
        best = max(body_fields, key=_body_score)
        if _body_score(best) > 0:
            body_field = best
    body_original = body_field.value_text().strip() if body_field else ''
    if not body_original:
        warnings.append('未在文档中找到邮件正文字段，请手动填写邮件正文模板。')

    # ---- 占位符分析（标题 + 正文共用一套参数登记表）----
    registry = {}
    taken_names = set()
    consumed = []
    var_docs = _detect_var_docs(fields)

    subject_text = ''
    if subject_original:
        subject_text = _substitute_text(subject_original, registry, var_docs, taken_names,
                                        'subject', consumed)
    body_text = ''
    if body_original:
        body_text = _substitute_text(body_original, registry, var_docs, taken_names,
                                     'body', consumed)

    # 只保留仍出现在最终标题/正文中的红字片段参与未知变量判定
    subject_reds = [r for r in (subject_field.reds if subject_field else []) if r.strip() in subject_text]
    body_reds = list(body_field.reds) if body_field else []
    _register_unknown_reds(body_reds + subject_reds, registry, taken_names, consumed)
    if any(p.status == 'unknown' for p in registry.values()):
        warnings.append('存在红色字体标记但未能自动识别的变量，已在参数列表中标记为「未识别」，请人工确认。')

    # ---- 分组 / 本地目录推断 ----
    code_match = CODE_RE.search(name) or CODE_RE.search(filename or '')
    group = ''
    source_path = ''
    if code_match:
        code = code_match.group(1).upper()
        group = code  # 分组候选 = 客户代码，需用户确认
        sub = 'A组' if code.startswith('A') else ('F组' if re.match(r'^(FT|FB)', code) else '其他')
        source_path = f'D:\\数据中心\\SFTP管理及密钥\\数据传输流程\\{sub}\\{code}'
        warnings.append(f'分组「{group}」与本地目录为按客户代码推断的结果，请确认或修改。')

    # ---- 参数列表（按首次出现排序：标题优先）----
    params = []
    for param in registry.values():
        if param.locations:
            params.append(param.to_dict())

    return {
        'fileName': filename or '',
        'name': name,
        'nameSource': name_source,
        'group': group,
        'sourcePath': source_path,
        'subject': subject_text,
        'subjectOriginal': subject_original,
        'body': body_text,
        'bodyOriginal': body_original,
        'emails': emails,
        'sender': sender,
        'unclassifiedEmails': unclassified,
        'params': params,
        'warnings': warnings
    }
