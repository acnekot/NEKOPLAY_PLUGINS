// 房间时间线：房间放到哪了，只由「列表 + 一条状态 + 现在几点」算出来，不用服务器每首歌结束时发消息。
// 插件里有一份一样的（listen_together.js 的 locate），test/room-test.mjs 会拿两份对着算。

/** 自然放完一首到下一首之间留的空（毫秒）：各人的设备用来打开下一首，然后同时开始 */
export const GAP = 1500;
/** 播放模式：放完停下 / 单曲循环 / 列表循环 / 随机（列表已经打乱好了，按列表循环走） */
export const MODES = ['order', 'one', 'all', 'shuffle'];

/**
 * [cur] 是 { k, pos, at, playing }：在 at 那一刻放到 k 这首的 pos。
 * 返回 { i, k, pos, playing, wait?, done? }：wait 是还有多久开始，done 是整张列表放完停住了
 */
export function locate(list, mode, cur, now) {
  if (!cur || !list.length) return null;
  let i = list.findIndex((x) => x.k === cur.k);
  if (i < 0) return null;
  const at = (n, pos, more) => ({ i: n, k: list[n].k, pos, playing: true, ...more });
  if (!cur.playing) return at(i, cur.pos, { playing: false });
  const gone = now - cur.at;
  if (gone < 0) return at(i, cur.pos, { wait: -gone });
  let p = cur.pos + gone;
  const span = (n) => list[n].dur + GAP;
  // 转了很多圈的先减掉整圈
  if (mode === 'one' && list[i].dur > 0) p %= span(i);
  if (mode !== 'one' && mode !== 'order' && list.every((x) => x.dur > 0)) p %= list.reduce((s, x) => s + x.dur + GAP, 0);
  // 不知道多长的歌不会自己放完
  while (list[i].dur > 0 && p >= list[i].dur) {
    if (mode === 'order' && i === list.length - 1) return at(i, list[i].dur, { playing: false, done: true });
    p -= span(i);
    if (mode !== 'one') i = (i + 1) % list.length;
    if (p < 0) return at(i, 0, { wait: -p });
  }
  return at(i, p);
}
