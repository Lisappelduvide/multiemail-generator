# -*- coding: utf-8 -*-
"""DOCX 模板导入自动化测试。

运行方式（项目根目录）：
    py -3 -m unittest discover -s tests -v

覆盖任务书第七、十、十一节的验证点：
- 复刻 A018A2 样本的名称/分组/邮箱分类/标题/正文/占位符识别
- 重复参数合并、截图文字标记不生成参数、未归类邮箱隔离
- 异常输入（损坏文件、错误格式、空文档、缺失字段）
- /api/import-docx 端点的鉴权与格式校验
"""
import io
import json
import os
import sys
import threading
import types
import unittest
import urllib.request
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, 'server'))

import docx_import  # noqa: E402
from make_sample_docx import build_docx, SAMPLE_PATH  # noqa: E402


def setUpModule():
    build_docx()


def parse_sample():
    with open(SAMPLE_PATH, 'rb') as handle:
        return docx_import.parse_docx_bytes(handle.read(), os.path.basename(SAMPLE_PATH))


class SampleRecognitionTests(unittest.TestCase):
    """任务书第七节：A018A2 样本的预期识别结果。"""

    @classmethod
    def setUpClass(cls):
        cls.result = parse_sample()

    def test_1_template_name(self):
        self.assertEqual(self.result['name'], 'A018A2_3ID_印尼_数据传输流程')
        self.assertEqual(self.result['nameSource'], 'document')

    def test_2_group_candidate(self):
        self.assertEqual(self.result['group'], 'A018A2')
        self.assertIn('推断', ''.join(self.result['warnings']))

    def test_3_sender(self):
        self.assertEqual(self.result['sender'], 'data.telco@jasuindo.com')

    def test_4_to_recipients(self):
        self.assertEqual(self.result['emails']['to'],
                         ['rahmat.hasibuan1@ioh.co.id', 'nurul.fadillah@ioh.co.id'])

    def test_5_cc_recipients(self):
        self.assertEqual(self.result['emails']['cc'],
                         ['santi.widiyawati@ioh.co.id', 'purnama.sari@ioh.co.id',
                          'retno.wulandari@ioh.co.id', 'amirudin1@ioh.co.id',
                          'bayu.kurniadi@ioh.co.id'])

    def test_6_bcc_recipients(self):
        self.assertEqual(self.result['emails']['bcc'],
                         ['johan.w@jasuindo.com', 'ivy.x@if-groups.com',
                          'joe.zhao@if-groups.com', 'tct@if-groups.com',
                          'ryan.r@if-groups.com'])

    def test_7_subject_template(self):
        expected = ('Output File for IOH PO#{{po}} {{quantity}}pcs '
                    '{{product}} {{batch}} from Jasuindo')
        self.assertEqual(self.result['subject'], expected)
        self.assertEqual(self.result['subjectOriginal'],
                         'Output File for IOH PO#XXXXXXXXXX 100,000pcs '
                         '64K 3ID USIM Y26J01 from Jasuindo')

    def test_8_body_template(self):
        body = self.result['body']
        self.assertIn('Dear IOH team,', body)
        self.assertIn('Kindly note that Output File for IOH PO#{{po}} '
                      '{{quantity}}pcs {{product}} {{batch}} have been upload to SFTP.',
                      body)
        self.assertIn('SFTP: 203.201.173.124', body)   # 固定 IP 不应误识别为变量
        self.assertIn('输出数据截图', body)             # 普通文字标记，非占位符
        self.assertNotIn('{{output_screenshot}}', body)
        self.assertNotIn('[图片]', body)
        self.assertIn('Thank you!', body)
        self.assertIn('Best Regards', body)
        # 排除业务说明 / 版本历史 / 注意事项
        self.assertNotIn('版本历史', body)
        self.assertNotIn('业务操作说明', body)
        self.assertNotIn('注意事项', body)
        self.assertNotIn('输入数据联系人', body)

    def test_9_params_and_status(self):
        params = {p['variable']: p for p in self.result['params']}
        self.assertEqual(params['po']['status'], 'auto')
        self.assertEqual(params['quantity']['status'], 'auto')
        self.assertEqual(params['batch']['status'], 'auto')
        self.assertEqual(params['product']['status'], 'inferred')  # 待确认
        self.assertNotIn('output_screenshot', params)  # 截图不生成参数
        self.assertEqual(len(params), 4)
        # 变量说明表的描述信息应带入参数定义
        self.assertEqual(params['po']['description'], '采购订单号，一单一号')

    def test_10_duplicate_params_merged(self):
        variables = [p['variable'] for p in self.result['params']]
        self.assertEqual(len(variables), len(set(variables)))
        po = next(p for p in self.result['params'] if p['variable'] == 'po')
        self.assertEqual(po['locations'], ['subject', 'body'])

    def test_11_unclassified_emails_isolated(self):
        merged = (self.result['emails']['to'] + self.result['emails']['cc']
                  + self.result['emails']['bcc'])
        for addr in self.result['unclassifiedEmails']:
            self.assertNotIn(addr, merged)
        self.assertIn('input.data@ioh.co.id', self.result['unclassifiedEmails'])
        self.assertIn('business.liason@jasuindo.com', self.result['unclassifiedEmails'])


class RealSampleTests(unittest.TestCase):
    """任务书指定的真实 A018A2 DOCX（若文件存在则验证）。

    路径：D:\\数据中心\\SFTP管理及密钥\\数据传输流程\\A组\\A018\\...
    该文档结构与复刻样本不同：邮箱按行内角色标签分组、正文在
    【邮件正文内容】标记单元格中、标题单元格附带「默认格式」说明行。
    """

    REAL_PATH = (r'D:\数据中心\SFTP管理及密钥\数据传输流程\A组\A018'
                 r'\A018A2_3ID_印尼_数据传输流程_V1.0 20261127.docx')

    @classmethod
    def setUpClass(cls):
        if not os.path.isfile(cls.REAL_PATH):
            raise unittest.SkipTest('真实 A018A2 DOCX 不在本机，跳过。')
        with open(cls.REAL_PATH, 'rb') as handle:
            cls.result = docx_import.parse_docx_bytes(
                handle.read(), os.path.basename(cls.REAL_PATH))

    def test_name(self):
        self.assertEqual(self.result['name'], 'A018A2_3ID_印尼_数据传输流程')

    def test_sender_and_email_roles(self):
        self.assertEqual(self.result['sender'], 'data.telco@jasuindo.com')
        # 文档「收件人（客户）」字段的续行邮箱仍属于 To，不改判为 CC
        self.assertEqual(self.result['emails']['to'],
                         ['rahmat.hasibuan1@ioh.co.id', 'nurul.fadillah@ioh.co.id',
                          'santi.widiyawati@ioh.co.id', 'purnama.sari@ioh.co.id',
                          'retno.wulandari@ioh.co.id', 'amirudin1@ioh.co.id',
                          'bayu.kurniadi@ioh.co.id'])
        self.assertEqual(self.result['emails']['cc'], [])
        self.assertEqual(len(self.result['emails']['bcc']), 5)
        self.assertNotIn('data.telco@jasuindo.com', self.result['emails']['to'])
        self.assertEqual(self.result['unclassifiedEmails'], [])

    def test_subject(self):
        self.assertEqual(self.result['subject'],
                         'Output File for IOH PO#{{po}} {{quantity}}pcs '
                         '{{product}} {{batch}} from Jasuindo')
        self.assertNotIn('默认格式', self.result['subject'])

    def test_body(self):
        body = self.result['body']
        self.assertIn('Dear IOH team,', body)
        self.assertIn('{{product}}', body)
        self.assertIn('SFTP: 203.201.173.124', body)
        self.assertIn('（+输出数据截图）', body)     # 截图说明保留为文字
        self.assertNotIn('{{output_screenshot}}', body)
        self.assertNotIn('[图片]', body)
        self.assertNotIn('邮件格式组成部分', body)

    def test_params(self):
        params = {p['variable']: p for p in self.result['params']}
        self.assertEqual(params['po']['status'], 'auto')
        self.assertEqual(params['quantity']['status'], 'auto')
        self.assertEqual(params['batch']['status'], 'auto')
        self.assertEqual(params['product']['status'], 'inferred')
        self.assertNotIn('output_screenshot', params)
        self.assertEqual(len(params), 4)  # 无 SFTP / IP / 截图 / 红字碎片等伪参数


class PlaceholderUnitTests(unittest.TestCase):
    """占位符识别规则的单元级验证。"""

    def parse_text(self, subject='', body='', fields=None, reds=None):
        """直接驱动内部替换管线，便于测试边界场景。"""
        registry = {}
        taken = set()
        consumed = []
        text = docx_import._substitute_text(subject, registry, {}, taken, 'subject', consumed)
        text2 = docx_import._substitute_text(body, registry, {}, taken, 'body', consumed)
        docx_import._register_unknown_reds(reds or [], registry, taken, consumed)
        return text, text2, registry

    def test_existing_placeholder_kept(self):
        _, _, reg = self.parse_text(subject='Hello {{customer}} PO#{{po}}')
        self.assertIn('customer', reg)
        self.assertIn('po', reg)

    def test_ip_not_variable(self):
        subject_out, body_out, reg = self.parse_text(body='SFTP: 203.201.173.124')
        self.assertEqual(body_out, 'SFTP: 203.201.173.124')
        self.assertEqual(reg, {})

    def test_email_not_variable(self):
        _, body_out, reg = self.parse_text(body='Contact: foo.bar@example.com')
        self.assertEqual(reg, {})

    def test_unknown_red_registered(self):
        _, _, reg = self.parse_text(subject='Report for {{batch}}',
                                    reds=['红色未知标记'])
        unknown = [p for p in reg.values() if p.status == 'unknown']
        self.assertEqual(len(unknown), 1)
        self.assertEqual(unknown[0].label, '红色未知标记')

    def test_red_consumed_by_substitution(self):
        _, _, reg = self.parse_text(subject='PO#XXXXXXXXXX batch',
                                    reds=['XXXXXXXXXX'])
        self.assertNotIn('var_1', reg)
        self.assertIn('po', reg)

    def test_quantity_keeps_unit_outside_placeholder(self):
        subject, _, reg = self.parse_text(subject='PO#XXXXXXXXXX 100,000pcs Y26J01')
        self.assertIn('{{quantity}}pcs', subject)
        self.assertIn('quantity', reg)

    def test_screenshot_marker_is_not_a_param(self):
        _, body, reg = self.parse_text(body='（+输出数据截图）\n[图片]')
        self.assertIn('（+输出数据截图）', body)
        self.assertNotIn('[图片]', body)
        self.assertNotIn('{{output_screenshot}}', body)
        self.assertNotIn('output_screenshot', reg)

    def test_to_continuation_lines_stay_in_to(self):
        field = types.SimpleNamespace(lines=[
            '收件人（客户）：a@x.com',
            'b@x.com；c@x.com',
            '抄送：d@x.com',
            '密送人：e@x.com',
        ])
        buckets, sender, other = docx_import._split_field_emails(field, 'to')
        self.assertEqual(buckets['to'], ['a@x.com', 'b@x.com', 'c@x.com'])
        self.assertEqual(buckets['cc'], ['d@x.com'])
        self.assertEqual(buckets['bcc'], ['e@x.com'])
        self.assertEqual(sender, '')
        self.assertEqual(other, [])


class ErrorHandlingTests(unittest.TestCase):
    """任务书第十节：异常处理。"""

    def test_invalid_magic(self):
        with self.assertRaises(ValueError):
            docx_import.parse_docx_bytes(b'not a zip', 'x.docx')

    def test_corrupt_zip(self):
        with self.assertRaises(ValueError):
            docx_import.parse_docx_bytes(b'PK\x03\x04broken', 'x.docx')

    def test_zip_without_document(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, 'w') as zf:
            zf.writestr('other.txt', 'hello')
        with self.assertRaises(ValueError):
            docx_import.parse_docx_bytes(buf.getvalue(), 'x.docx')

    def test_empty_document(self):
        empty = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:body></w:body></w:document>'
        )
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, 'w') as zf:
            zf.writestr('word/document.xml', empty)
        with self.assertRaises(ValueError):
            docx_import.parse_docx_bytes(buf.getvalue(), 'x.docx')

    def test_missing_subject_body_partial_success(self):
        doc = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:body><w:p><w:r><w:t>发件人：a@b.com</w:t></w:r></w:p>'
            '<w:p><w:r><w:t>收件人：c@d.com</w:t></w:r></w:p></w:body></w:document>'
        )
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, 'w') as zf:
            zf.writestr('word/document.xml', doc)
        result = docx_import.parse_docx_bytes(buf.getvalue(), 'name_V1.0 20261127.docx')
        self.assertEqual(result['emails']['to'], ['c@d.com'])
        self.assertEqual(result['subject'], '')
        self.assertEqual(result['body'], '')
        self.assertTrue(any('标题' in w for w in result['warnings']))
        self.assertTrue(any('正文' in w for w in result['warnings']))
        # 文件名清理：去掉版本号与日期
        self.assertEqual(result['name'], 'name')


class HttpEndpointTests(unittest.TestCase):
    """/api/import-docx 端点：鉴权、格式校验与正常导入。"""

    @classmethod
    def setUpClass(cls):
        # server.py 顶层会读取 sys.argv[1] 作为端口，先清掉 unittest 参数
        old_argv = sys.argv
        sys.argv = [old_argv[0]]
        try:
            import server as server_module
        finally:
            sys.argv = old_argv
        cls.server = server_module.LocalServer(('127.0.0.1', 0), server_module.Handler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def request(self, path, data=None, headers=None, method='POST'):
        req = urllib.request.Request(f'http://127.0.0.1:{self.port}{path}',
                                     data=data, headers=headers or {}, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode('utf-8'))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode('utf-8'))

    def test_requires_local_app_header(self):
        status, body = self.request('/api/import-docx?name=x.docx', data=b'PK\x03\x04')
        self.assertEqual(status, 403)

    def test_rejects_non_docx_extension(self):
        status, body = self.request('/api/import-docx?name=x.txt', data=b'hello',
                                    headers={'X-Local-App': '1'})
        self.assertEqual(status, 415)

    def test_rejects_bad_content(self):
        status, body = self.request('/api/import-docx?name=x.docx', data=b'not zip',
                                    headers={'X-Local-App': '1'})
        self.assertEqual(status, 400)
        self.assertIn('error', body)

    def test_import_sample(self):
        with open(SAMPLE_PATH, 'rb') as handle:
            data = handle.read()
        status, body = self.request('/api/import-docx?name='
                                    + urllib.request.quote('A018A2_3ID_印尼_数据传输流程_V1.0 20261127.docx'),
                                    data=data, headers={'X-Local-App': '1'})
        self.assertEqual(status, 200)
        self.assertTrue(body['ok'])
        result = body['result']
        self.assertEqual(result['name'], 'A018A2_3ID_印尼_数据传输流程')
        self.assertEqual(result['emails']['bcc'][0], 'johan.w@jasuindo.com')
        self.assertIn('{{po}}', result['subject'])

    def test_import_real_file(self):
        path = RealSampleTests.REAL_PATH
        if not os.path.isfile(path):
            self.skipTest('真实 A018A2 DOCX 不在本机，跳过。')
        with open(path, 'rb') as handle:
            data = handle.read()
        status, body = self.request(
            '/api/import-docx?name='
            + urllib.request.quote(os.path.basename(path)),
            data=data, headers={'X-Local-App': '1'})
        self.assertEqual(status, 200)
        result = body['result']
        self.assertEqual(len(result['emails']['to']), 7)
        self.assertEqual(result['emails']['cc'], [])
        self.assertEqual(len(result['emails']['bcc']), 5)
        self.assertEqual(result['subject'],
                         'Output File for IOH PO#{{po}} {{quantity}}pcs '
                         '{{product}} {{batch}} from Jasuindo')
        self.assertNotIn('output_screenshot', [p['variable'] for p in result['params']])


class InferPlaceholdersTests(unittest.TestCase):
    """编辑器「从示例推断占位符」：纯文本推断与 HTTP 端点。"""

    SUBJECT = ('Password--Output File for IOH PO#XXXXXXXXXX 100,000pcs '
               '64K 3ID USIM Y26J01 from Jasuindo')
    BODY = ('Dear IOH team,\nKindly note that Password--Output File for IOH '
            'PO#XXXXXXXXXX 100,000pcs 64K 3ID USIM Y26J01 --*******\n'
            'Kindly acknowledge if you receive it successfully.\n'
            'Best Regards\nThank you!')

    def test_subject_rewrite(self):
        result = docx_import.infer_placeholders(self.SUBJECT, self.BODY)
        self.assertEqual(result['subject'],
                         'Password--Output File for IOH PO#{{po}} {{quantity}}pcs '
                         '{{product}} {{batch}} from Jasuindo')

    def test_body_rewrite_with_password(self):
        result = docx_import.infer_placeholders(self.SUBJECT, self.BODY)
        self.assertIn('--{{password}}', result['body'])
        self.assertNotIn('*******', result['body'])

    def test_params_status_and_examples(self):
        result = docx_import.infer_placeholders(self.SUBJECT, self.BODY)
        params = {p['variable']: p for p in result['params']}
        self.assertEqual(set(params), {'po', 'quantity', 'product', 'batch', 'password'})
        self.assertEqual(params['po']['status'], 'auto')
        self.assertEqual(params['po']['example'], 'XXXXXXXXXX')
        self.assertEqual(params['quantity']['example'], '100,000')
        self.assertEqual(params['product']['status'], 'inferred')
        self.assertEqual(params['password']['label'], '密码')
        self.assertEqual(params['password']['example'], '*******')

    def test_product_across_newline_and_brackets(self):
        cases = [
            ('PO#XXXXXXXXXX 100,000pcs 64K 3ID USIM 【Y26J01】',
             'PO#{{po}} {{quantity}}pcs {{product}} 【{{batch}}】'),
            ('PO#XXXXXXXXXX 100,000pcs\n64K 3ID USIM Y26J01',
             'PO#{{po}} {{quantity}}pcs {{product}} {{batch}}'),
            ('PO#XXXXXXXXXX 100,000pcs 64K 3ID USIM [Y26J01]',
             'PO#{{po}} {{quantity}}pcs {{product}} [{{batch}}]'),
        ]
        for source, expected in cases:
            with self.subTest(source=source):
                result = docx_import.infer_placeholders(source, '')
                self.assertEqual(result['subject'], expected)
                self.assertIn('product', [p['variable'] for p in result['params']])

    def test_non_breaking_spaces_normalized(self):
        subject = 'Output File for IOH\u00a0PO#XXXXXXXXXX 100,000pcs 64K 3ID USIM\u00a0Y26J01 from Jasuindo'
        body = 'Kindly\u00a0note\u00a0that\u00a0Output\u00a0File\u00a0for\u00a0IOH PO#XXXXXXXXXX 100,000pcs 64K 3ID USIM\u00a0Y26J01'
        result = docx_import.infer_placeholders(subject, body)
        self.assertEqual(result['subject'],
                         'Output File for IOH PO#{{po}} {{quantity}}pcs '
                         '{{product}} {{batch}} from Jasuindo')
        self.assertIn('{{product}} {{batch}}', result['body'])
        self.assertIn('product', [p['variable'] for p in result['params']])
        self.assertNotIn('\u00a0', result['subject'] + result['body'])

    def test_existing_placeholders_preserved(self):
        result = docx_import.infer_placeholders('Output for {{customer}} PO#4820119263', '')
        self.assertEqual(result['subject'], 'Output for {{customer}} PO#{{po}}')
        variables = [p['variable'] for p in result['params']]
        self.assertEqual(variables.count('customer'), 1)
        self.assertIn('po', variables)

    def test_empty_input(self):
        result = docx_import.infer_placeholders('', '')
        self.assertEqual(result, {'subject': '', 'body': '', 'params': []})

    def test_docx_import_unchanged_by_password_rule(self):
        result = parse_sample()
        self.assertNotIn('password', [p['variable'] for p in result['params']])


class InferEndpointTests(unittest.TestCase):
    """/api/infer-placeholders 端点：鉴权、参数校验与正常推断。"""

    @classmethod
    def setUpClass(cls):
        old_argv = sys.argv
        sys.argv = [old_argv[0]]
        try:
            import server as server_module
        finally:
            sys.argv = old_argv
        cls.server = server_module.LocalServer(('127.0.0.1', 0), server_module.Handler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def request(self, payload, headers=None):
        data = json.dumps(payload).encode('utf-8')
        req = urllib.request.Request(f'http://127.0.0.1:{self.port}/api/infer-placeholders',
                                     data=data, headers=headers or {}, method='POST')
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode('utf-8'))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode('utf-8'))

    def test_requires_local_app_header(self):
        status, _ = self.request({'subject': 'PO#123456', 'body': ''})
        self.assertEqual(status, 403)

    def test_rejects_empty_input(self):
        status, body = self.request({'subject': '', 'body': ''},
                                    {'X-Local-App': '1', 'Content-Type': 'application/json'})
        self.assertEqual(status, 400)
        self.assertIn('error', body)

    def test_rejects_non_text(self):
        status, body = self.request({'subject': 123, 'body': ''},
                                    {'X-Local-App': '1', 'Content-Type': 'application/json'})
        self.assertEqual(status, 400)

    def test_infer_success(self):
        status, body = self.request(
            {'subject': InferPlaceholdersTests.SUBJECT, 'body': InferPlaceholdersTests.BODY},
            {'X-Local-App': '1', 'Content-Type': 'application/json'})
        self.assertEqual(status, 200)
        self.assertTrue(body['ok'])
        self.assertIn('{{po}}', body['result']['subject'])
        self.assertIn('{{password}}', body['result']['body'])
        self.assertEqual(len(body['result']['params']), 5)


if __name__ == '__main__':
    unittest.main()
