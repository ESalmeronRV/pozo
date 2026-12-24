const LOCAL_WORKER_URL = 'http://127.0.0.1:8787';
const localHosts = ['localhost', '127.0.0.1', '[::1]'];

export const API_URL = localHosts.includes(globalThis.window?.location?.hostname)
  ? LOCAL_WORKER_URL
  : '';
