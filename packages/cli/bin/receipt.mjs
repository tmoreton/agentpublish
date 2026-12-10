import { setTimeout as delay } from 'node:timers/promises';

const pendingStatuses = new Set(['queued', 'submitted', 'processing', 'awaiting_outcome', 'scheduled']);

export async function waitForReceipt(messageId, readReceipt, timeout = AbortSignal.timeout(120_000)) {
  let receipt;
  while (!timeout.aborted) {
    let interval = 3_000;
    try {
      const current = await readReceipt(timeout);
      if (current.message_id !== messageId) throw Error('Received a receipt for a different message.');
      receipt = current;
      if (receipt.next_cursor || receipt.counts_scope === 'page' || !pendingStatuses.has(receipt.status)) return receipt;
    } catch (error) {
      if (timeout.aborted) break;
      if (!(error instanceof TypeError || error.status === 429 || error.status >= 500)) throw error;
      if (error.retryAfter) {
        const milliseconds = /^\d+$/.test(error.retryAfter)
          ? Number(error.retryAfter) * 1_000 : Date.parse(error.retryAfter) - Date.now();
        if (Number.isFinite(milliseconds)) interval = Math.min(120_000, Math.max(interval, milliseconds));
      }
    }
    try {
      await delay(interval, undefined, { signal: timeout });
    } catch (error) {
      if (!timeout.aborted) throw error;
    }
  }
  if (receipt) return { ...receipt, wait_timed_out: true };
  throw Error('Receipt unavailable. Check again with delivery ' + messageId + ' --wait using the same credential.');
}
