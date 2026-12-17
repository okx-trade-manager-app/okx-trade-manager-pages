let worker;
let requestId = 0;
const pending = new Map();

export function requestDatabase(type, options) {
  if (!window.isSecureContext || !('Worker' in window)) {
    throw new Error('当前环境无法使用手机本地数据库。请使用受信任的 HTTPS 地址。');
  }
  if (!worker) {
    worker = new Worker(new URL('./db-worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', ({ data }) => {
      const request = pending.get(data.id);
      if (!request) return;
      pending.delete(data.id);
      if (data.error) request.reject(new Error(data.error));
      else request.resolve(data.summary);
    });
    worker.addEventListener('error', () => {
      worker.terminate();
      worker = undefined;
      for (const { reject } of pending.values()) reject(new Error('数据库组件加载失败，请重试。'));
      pending.clear();
    });
  }
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    worker.postMessage({ id, type, ...options });
    pending.set(id, { resolve, reject });
  });
}
