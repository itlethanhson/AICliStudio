import { parentPort, workerData } from 'node:worker_threads';

// Development runs the TypeScript sources, production loads the compiled service.
const service = workerData.moduleUrl.endsWith('.ts')
  ? await (await import('tsx/esm/api')).tsImport(workerData.moduleUrl, import.meta.url)
  : await import(workerData.moduleUrl);

parentPort.postMessage(service.readIdeIndex(workerData.base));
