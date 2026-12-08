/**
 * 极简发布/订阅总线。
 * 模块之间只通过事件通信，不直接修改彼此的内部状态。
 */
const listeners = new Map();

export function on(event, handler) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(handler);
  return () => off(event, handler);
}

export function off(event, handler) {
  const set = listeners.get(event);
  if (set) set.delete(handler);
}

export function emit(event, payload) {
  const set = listeners.get(event);
  if (!set) return;
  [...set].forEach((handler) => {
    try {
      handler(payload);
    } catch (error) {
      console.error(`[event-bus] handler failed for "${event}"`, error);
    }
  });
}
