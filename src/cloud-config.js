const LOCAL_WORKER_URL = 'http://127.0.0.1:8787';
const PUBLIC_WORKER_URL = 'https://el-pozo-api.el-pozo-api.workers.dev';
const localHosts = ['localhost', '127.0.0.1', '[::1]'];
const hostname = globalThis.window?.location?.hostname;

export const API_URL = !hostname ? '' : localHosts.includes(hostname) ? LOCAL_WORKER_URL : PUBLIC_WORKER_URL;
