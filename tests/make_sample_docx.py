# -*- coding: utf-8 -*-
"""构建复刻版测试样本 DOCX。

任务书指定的真实样本 `/mnt/data/A018A2_3ID_印尼_数据传输流程_V1.0 20261127.docx`
在本地环境中不存在，本脚本按任务书描述的结构生成一份内容一致的复刻样本
（表格字段、红色字体变量、变量说明、输入/输出联系人并存），用于自动化测试。

输出：tests/A018A2_3ID_印尼_数据传输流程_V1.0 20261127.docx
（该文件只生成一次，重复运行会覆盖同名文件）
"""
import os
from xml.sax.saxutils import escape

HERE = os.path.dirname(os.path.abspath(__file__))
SAMPLE_PATH = os.path.join(HERE, 'A018A2_3ID_印尼_数据传输流程_V1.0 20261127.docx')

RED = 'FF0000'


def run(text, red=False):
    color = f'<w:color w:val="{RED}"/>' if red else ''
    return (f'<w:r><w:rPr>{color}</w:rPr>'
            f'<w:t xml:space="preserve">{escape(text)}</w:t></w:r>')


def para(runs='', style=''):
    ppr = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else '<w:pPr/>'
    return f'<w:p>{ppr}{runs}</w:p>'


def cell(paras):
    return '<w:tc><w:tcPr/>' + ''.join(paras) + '</w:tc>'


def row(cells):
    return '<w:tr>' + ''.join(cells) + '</w:tr>'


def table(rows):
    return '<w:tbl>' + ''.join(rows) + '</w:tbl>'


def build_document_xml():
    parts = []

    # 标题（Heading1 → 模板名称候选）
    parts.append(para(run('A018A2_3ID_印尼_数据传输流程'), style='Heading1'))

    # 版本历史（应被排除在邮件正文之外）
    parts.append(para(run('版本历史：V1.0 20261127 创建输出数据传输流程说明。')))

    # 业务流程说明（应被排除）
    parts.append(para(run('业务操作说明：数据组每日完成输出文件生成后，按以下配置发送通知邮件。')))

    # 输入数据联系人 / 业务联系人（不应并入收件人）
    parts.append(para(run('输入数据联系人：input.data@ioh.co.id')))
    parts.append(para(run('业务联系人：business.liason@jasuindo.com')))

    # 输出数据通知邮件配置表
    title_runs = (
        run('Output File for IOH PO#')
        + run('XXXXXXXXXX', red=True)
        + run(' ')
        + run('100,000pcs', red=True)
        + run(' ')
        + run('64K 3ID USIM', red=True)
        + run(' ')
        + run('Y26J01', red=True)
        + run(' from Jasuindo')
    )
    body_paras = [
        para(run('Dear IOH team,')),
        para(''),
        para(
            run('Kindly note that Output File for IOH PO#')
            + run('XXXXXXXXXX', red=True)
            + run(' ')
            + run('100,000pcs', red=True)
            + run(' ')
            + run('64K 3ID USIM', red=True)
            + run(' ')
            + run('Y26J01', red=True)
            + run(' have been upload to SFTP.')
        ),
        para(''),
        para(run('SFTP: 203.201.173.124')),
        para(''),
        para(run('输出数据截图')),
        para(''),
        para(run('Thank you!')),
        para(run('Best Regards')),
    ]
    mail_table = table([
        row([cell([para(run('输出数据通知邮件配置'))]), cell([para('')])]),
        row([cell([para(run('发件人'))]), cell([para(run('data.telco@jasuindo.com'))])]),
        row([cell([para(run('输出数据通知邮件通知人'))]),
             cell([para(run('rahmat.hasibuan1@ioh.co.id')),
                   para(run('nurul.fadillah@ioh.co.id'))])]),
        row([cell([para(run('抄送'))]),
             cell([para(run('santi.widiyawati@ioh.co.id; purnama.sari@ioh.co.id; '
                            'retno.wulandari@ioh.co.id; amirudin1@ioh.co.id; '
                            'bayu.kurniadi@ioh.co.id'))])]),
        row([cell([para(run('密送'))]),
             cell([para(run('johan.w@jasuindo.com, ivy.x@if-groups.com, '
                            'joe.zhao@if-groups.com, tct@if-groups.com, '
                            'ryan.r@if-groups.com'))])]),
        row([cell([para(run('通知邮件标题'))]), cell([para(title_runs)])]),
        row([cell([para(run('通知邮件正文'))]), cell(body_paras)]),
    ])
    parts.append(mail_table)

    # 变量说明表
    parts.append(para(run('变量说明：')))
    var_table = table([
        row([cell([para(run('变量'))]), cell([para(run('说明'))])]),
        row([cell([para(run('PO 号'))]), cell([para(run('采购订单号，一单一号'))])]),
        row([cell([para(run('数量'))]), cell([para(run('本次出货数量（pcs）'))])]),
        row([cell([para(run('批次号'))]), cell([para(run('产品批次号'))])]),
        row([cell([para(run('产品名称'))]), cell([para(run('产品规格描述（标题中红色字体，请核对）'))])]),
    ])
    parts.append(var_table)

    # 注意事项（应被排除在正文之外）
    parts.append(para(run('注意事项：邮件标题与正文中红色字体为每次发送前需要确认的变量，'
                          'SFTP 地址固定为 203.201.173.124。')))

    body_xml = ''.join(parts)
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document '
        'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f'<w:body>{body_xml}</w:body></w:document>'
    )


def build_docx(path=SAMPLE_PATH):
    """生成复刻样本 DOCX；返回文件路径。"""
    document_xml = build_document_xml()
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '</Types>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="word/document.xml"/></Relationships>'
    )
    import zipfile
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as zf:
        zf.writestr('[Content_Types].xml', content_types)
        zf.writestr('_rels/.rels', rels)
        zf.writestr('word/document.xml', document_xml)
    return path


if __name__ == '__main__':
    print('sample generated:', build_docx())
