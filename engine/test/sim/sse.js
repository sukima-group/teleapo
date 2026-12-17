// テスト・端末のまね用の、小さな SSE の受け手（Node の fetch で読む）
export function openSse(url, { headers = {}, onEvent, onOpen, onError } = {}) {
  const ac = new AbortController();
  let closed = false;
  (async () => {
    try {
      const res = await fetch(url, { headers: { Accept: 'text/event-stream', ...headers }, signal: ac.signal });
      if (!res.ok) { onError?.(new Error(`HTTP ${res.status}: ${await res.text()}`)); return; }
      onOpen?.(res);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          let event = 'message'; const data = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
          }
          if (!data.length) continue;
          let parsed; try { parsed = JSON.parse(data.join('\n')); } catch { parsed = data.join('\n'); }
          onEvent?.(event, parsed);
        }
      }
      if (!closed) onError?.(new Error('stream ended'));
    } catch (e) {
      if (!closed) onError?.(e);
    }
  })();
  return { close() { closed = true; ac.abort(); } };
}
