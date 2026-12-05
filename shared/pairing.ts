/** Extract a code locally. A pasted link never changes the request destination. */
export function parsePairingCode(input: string): string {
  const value = input.trim();
  let code = value;
  if (/^https?:\/\//i.test(value)) {
    let url: URL;
    try { url = new URL(value); } catch { throw new Error('配对链接格式不正确，请重新复制。'); }
    code = new URLSearchParams(url.hash.slice(1)).get('pair') || '';
  } else if (value.startsWith('#pair=')) {
    code = new URLSearchParams(value.slice(1)).get('pair') || '';
  }
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(code)) {
    throw new Error('请输入配对码，或包含 #pair= 的完整配对链接。');
  }
  return code;
}
