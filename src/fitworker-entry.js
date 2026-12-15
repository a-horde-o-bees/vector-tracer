// The Web Worker: fits what the page sends (src/fitworker.js) and posts the pieces back, with progress on the way.
import { runJob } from './fitworker.js';

self.onmessage = e => {
  const { id, msg } = e.data;
  try { const memo = runJob(msg, p => self.postMessage({ id, progress: p })); self.postMessage({ id, memo }, [memo.buffer]); }
  catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
};
