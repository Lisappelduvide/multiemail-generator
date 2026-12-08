/**
 * 前后端通信唯一入口。所有数据读写都必须经过这里，
 * 业务模块不得直接访问 localStorage 或自行 fetch 数据文件。
 */
async function request(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      cache: 'no-store',
      headers: {
        'X-Local-App': '1',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (error) {
    const wrapped = new Error('无法连接本地服务，请确认已通过 start.bat 启动且服务仍在运行。');
    wrapped.code = 'NETWORK';
    throw wrapped;
  }

  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    data = null;
  }
  if (!response.ok) {
    const error = new Error((data && data.error) || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.file = data && data.file ? data.file : null;
    error.code = 'HTTP';
    throw error;
  }
  return data;
}

/** 读取三份 JSON 数据；文件缺失时对应字段为 null。 */
export function getState() {
  return request('/api/state');
}

/** 保存完整数据快照（模板、分组/模板组、设置）。 */
export function putState(state) {
  return request('/api/state', { method: 'PUT', body: state });
}

/** 一次性迁移旧 localStorage 数据；服务端带幂等保护。 */
export function migrate(state) {
  return request('/api/migrate', { method: 'POST', body: state });
}

/** 明确请求重建损坏的 JSON 文件，服务端不会自动覆盖数据。 */
export function recover(file) {
  return request('/api/recover', { method: 'POST', body: { file } });
}

/**
 * 从编辑器中的标题/正文示例推断占位符，复用服务端 DOCX 导入的替换规则。
 * 返回 { subject, body, params }，不修改任何文件。
 */
export function inferPlaceholders(subject, body) {
  return request('/api/infer-placeholders', { method: 'POST', body: { subject, body } });
}

/**
 * 上传 DOCX 文件给本地服务解析（内容仅在服务端内存中处理，不落盘）。
 * 返回识别结果 JSON；网络或解析错误抛出带可读 message 的异常。
 */
export async function importDocx(file) {
  const buffer = await file.arrayBuffer();
  let response;
  try {
    response = await fetch(`/api/import-docx?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'X-Local-App': '1',
        'Content-Type': 'application/octet-stream'
      },
      body: buffer
    });
  } catch (error) {
    const wrapped = new Error('无法连接本地服务，请确认已通过 start.bat 启动且服务仍在运行。');
    wrapped.code = 'NETWORK';
    throw wrapped;
  }
  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    data = null;
  }
  if (!response.ok) {
    const error = new Error((data && data.error) || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.code = 'HTTP';
    throw error;
  }
  return data;
}
