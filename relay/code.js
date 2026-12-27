// 房间号：8 位随机 + 4 位校验。校验是用开房口令算的，乱猜的房间号在入口就挡掉，不会占用房间的额度
const ABC = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';   // 去掉容易看错的 0 O 1 I L

const letters = (bytes) => Array.from(bytes, (b) => ABC[b % ABC.length]).join('');
/** 均匀地取 n 个字：超出整倍数的字节丢掉 */
function random(n) {
  let s = '';
  while (s.length < n) s += letters(crypto.getRandomValues(new Uint8Array(n * 2)).filter((b) => b < 256 - (256 % ABC.length)));
  return s.slice(0, n);
}
async function mark(key, body) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode('room-code:' + key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return letters(new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(body))).slice(0, 4));
}
export async function newCode(key) { const b = random(8); return b + await mark(key, b); }
/** 认不出来返回空；大小写、空格、横线都可以 */
export async function readCode(key, text) {
  const c = String(text || '').toUpperCase().replace(/[\s-]/g, '');
  return /^[2-9A-Z]{12}$/.test(c) && await mark(key, c.slice(0, 8)) === c.slice(8) ? c : '';
}
export function token() { return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''); }
/** 比口令：先各自取摘要再比，比的时间不随对了几位变化 */
export async function same(a, b) {
  const d = async (x) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(x)));
  const [x, y] = await Promise.all([d(a), d(b)]); let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
