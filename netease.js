// @id netease
// @name 网易云音乐
// @name:en NetEase Cloud Music
// @name:ja NetEase Cloud Music
// @type source
// @version 1.11.0
// @minHost 0.7.1
// @permissions network, storage
// @author NEKOPLAY
// @desc 网易云音源：搜索、逐字歌词、日推（含风格日推）、私人 FM（可选电台模式）与心动模式
// @desc:en NetEase source: search, word-by-word lyrics, daily picks (with style picks), personal FM (with radio modes) and heartbeat mode
// @desc:ja NetEase の音源：検索、逐語歌詞、デイリーおすすめ（スタイル別あり）、パーソナル FM（ラジオモード選択可）、ハートビートモード
// @details 单曲 / 专辑 / 歌手 / 歌单 / 用户 / 歌词搜索
// @details 逐字歌词与翻译，每日推荐、私人 FM、歌单广场、排行榜
// @details 评论与楼中楼、MV、电台、云盘
// @details 尝鲜：账号最近播放、上传到云盘、副歌标记、动态封面、私信（在 设置 → 尝鲜功能 里打开，要新版 NEKOPLAY）
// @details 扫码登录后同步歌单、喜欢与个人主页，看用户的关注和粉丝，改自己的头像、昵称、性别、生日、地区和简介
// @details 给「一起听」插件转发房间接口；登录信息只留在这个插件里，不会传给别的插件
// @screenshots screenshots/netease-1.jpg
// @api 4
// @search track,album,artist,playlist,user,lyric
//
// 用网页端加密接口（weapi）。为了兼容老数据，网易云的 id 在本体里不加插件前缀。

const NONCE = '0CoJUm6Qyw8W8jud', IV = '0102030405060708';
// 固定会话密钥：encSecKey 只要和 AES 密钥配套即可，省掉每次的 RSA 运算
const SEC_KEY = 'nK7qPz3Wm9XvL2tR';
const ENC_SEC_KEY = '1b217eb9ffc597dcfbaae9a3c0fd2d56f1fa7fdd06f386c789714b426cd102041d4c883ea4ea82439e1aa9d453326b835904a61fbfab07b1266ec5dbda413220e8fe269c0035d839f02187d83dd4803437bf0af13ead1eba669df755a143fbfdd1cb9c1ba709885fd4d388ae586dac2108c6cbeae6b25098afaa44cd6e82eed2';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const LEVELS = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];

// ---------- 请求 ----------
const cookie = () => nk.store.get('cookie') || '';
const loggedIn = () => cookie().includes('MUSIC_U');
const csrf = () => (/__csrf=([^;\s]+)/.exec(cookie()) || [])[1] || '';

async function raw(path, data) {
  data = Object.assign({}, data || {}, { csrf_token: csrf() });
  const params = nk.aes({ data: nk.aes({ data: JSON.stringify(data), key: NONCE, iv: IV }), key: SEC_KEY, iv: IV });
  const r = await nk.http({
    url: `https://music.163.com${path}?csrf_token=${csrf()}`, form: { params, encSecKey: ENC_SEC_KEY },
    headers: { Referer: 'https://music.163.com/', Origin: 'https://music.163.com', 'User-Agent': UA, Cookie: 'os=pc; appver=2.7.1.198277; ' + cookie() },
  });
  if (r.status !== 200) throw new Error('网易云服务返回 ' + r.status);
  let j; try { j = r.json(); } catch (e) { throw new Error('网易云返回的不是 JSON（可能被风控）'); }
  return { j, setCookie: r.headers['set-cookie'] || [] };
}
async function api(path, data) {
  const { j } = await raw(path, data);
  const c = j.code === undefined ? 200 : j.code;
  if (c === -460 || c === -462) throw new Error('被网易云风控拦截（' + c + '），稍后再试');
  if (c !== 200) throw new Error((j.message || j.msg || '接口错误') + '（' + c + '）');
  return j;
}
// 客户端加密接口（eapi）：副歌、动态封面、云盘上传这几个只在客户端上有。登录信息放在请求数据的 header 里
const EAPI_KEY = 'e82ckenh8dichen8', EAPI_SEP = '-36cd479b6b5-';
const b64hex = (s) => {
  const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '', n = 0, bits = 0;
  for (const ch of s) { const v = T.indexOf(ch); if (v < 0) break; n = (n << 6) | v; bits += 6; if (bits >= 8) { bits -= 8; out += ((n >> bits) & 255).toString(16).padStart(2, '0'); n &= (1 << bits) - 1; } }
  return out.toUpperCase();
};
/** 发一个 eapi 请求，返回码不在这里判断：{ j, now }，now 是响应头里的服务器时间（毫秒，拿不到是 0） */
async function eapiRaw(path, data) {
  const pick = (k) => (new RegExp('(?:^|;\\s*)' + k + '=([^;\\s]+)').exec(cookie()) || [])[1];
  const header = {
    osver: 'Microsoft-Windows-10-Professional-build-19045-64bit', deviceId: nk.md5(cookie() || 'nekoplay').toUpperCase(), os: 'pc', appver: '3.1.17.204416', versioncode: '140', mobilename: '',
    buildver: String(Date.now()).slice(0, 10), resolution: '1920x1080', __csrf: csrf(), channel: 'netease', requestId: Date.now() + '_' + String(Math.floor(Math.random() * 1000)).padStart(4, '0'),
  };
  for (const k of ['MUSIC_U', 'NMTID']) { const v = pick(k); if (v) header[k] = v; }
  const text = JSON.stringify(Object.assign({}, data || {}, { header, e_r: false }));
  const plain = [path, text, nk.md5('nobody' + path + 'use' + text + 'md5forencrypt')].join(EAPI_SEP);
  const r = await nk.http({
    url: 'https://interface.music.163.com' + path.replace(/^\/api\//, '/eapi/'), form: { params: b64hex(nk.aes({ data: plain, key: EAPI_KEY, mode: 'ecb' })) },
    headers: { 'User-Agent': UA, Cookie: Object.keys(header).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(header[k])).join('; ') },
  });
  if (r.status !== 200) throw new Error('网易云服务返回 ' + r.status);
  let j; try { j = r.json(); } catch (e) { throw new Error('网易云返回的不是 JSON（可能被风控）'); }
  const t = Date.parse((r.headers.date || [])[0] || '');
  return { j, now: t > 0 ? t : 0 };
}
async function eapi(path, data) {
  const { j } = await eapiRaw(path, data);
  const c = j.code === undefined ? 200 : j.code;
  if (c === -460 || c === -462) throw new Error('被网易云风控拦截（' + c + '），稍后再试');
  if (c === 301) throw new Error('请先登录网易云');
  if (c !== 200) throw new Error((j.message || j.msg || '接口错误') + '（' + c + '）');
  return j;
}
async function plainGet(path) {
  const r = await nk.http({ url: 'https://music.163.com' + path, headers: { Referer: 'https://music.163.com/', 'User-Agent': UA } });
  try { return r.json(); } catch (e) { return {}; }
}

// 传一张 jpg 到网易云图床（歌单封面、头像都用它）：先要上传凭证，再传图，返回图片 id
async function nosUpload(jpegBase64, prefix) {
  const t = (await api('/weapi/nos/token/alloc', { bucket: 'yyimgs', ext: 'jpg', filename: prefix + Date.now(), local: false, nos_product: 0, return_body: '{"code":200,"size":"$(ObjectSize)"}', type: 'other' })).result || {};
  if (!t.objectKey || !t.token) throw new Error('没拿到上传凭证');
  const up = await nk.http({
    url: `https://nosup-hz1.127.net/yyimgs/${t.objectKey}?offset=0&complete=true&version=1.0`, method: 'POST',
    headers: { 'x-nos-token': t.token, 'Content-Type': 'image/jpeg' }, bodyBase64: jpegBase64,
  });
  if (up.status !== 200) throw new Error('图片上传失败（' + up.status + '）');
  return t.docId;
}

// ---------- 数据转换 ----------
const pic = (u) => u ? u.replace(/^http:/, 'https:').split('?')[0] : null;
const year = (ms) => ms > 0 ? String(new Date(ms).getFullYear()) : '';
function song(s) {
  const ar = s.ar || s.artists || [], al = s.al || s.album || {};
  const named = ar.filter(a => a.name);
  return {
    id: String(s.id), title: s.name, artist: named.map(a => a.name).join(' / ') || '未知艺人', album: al.name || '',
    duration: s.dt || s.duration || 0, cover: pic(al.picUrl), artists: named.map(a => ({ id: String(a.id), name: a.name })),
    albumId: al.id ? String(al.id) : '', vip: s.fee === 1 || s.fee === 4,
  };
}
const styleGroup = (o) => ({ id: o.categoryId != null ? String(o.categoryId) : '', name: o.categoryName || '', tags: (o.tagVOList || []).filter(t => t && t.tagId != null).map(t => ({ id: String(t.tagId), name: t.tagName || String(t.tagId) })) });
const albumOf = (o) => ({ id: String(o.id), name: o.name, cover: pic(o.picUrl), count: o.size || 0, year: year(o.publishTime), artist: (o.artist && o.artist.name) || ((o.artists || [])[0] || {}).name || '' });
const plOf = (o) => ({ id: String(o.id), name: o.name, count: o.trackCount || 0, cover: pic(o.coverImgUrl || o.picUrl), creator: (o.creator && o.creator.nickname) || '', creatorAvatar: pic(o.creator && o.creator.avatarUrl) });
const userBrief = (o) => ({ uid: String(o.userId), name: o.nickname || '', avatar: pic(o.avatarUrl), signature: o.signature || '', followed: !!o.followed });
const artistOf = (o, followed) => ({ id: String(o.id), name: o.name, cover: pic(o.picUrl || o.img1v1Url), songs: o.musicSize || 0, albums: o.albumSize || 0, followed: !!followed });
const mvOf = (o) => ({ id: String(o.id), name: o.name, cover: pic(o.imgurl16v9 || o.cover || o.picUrl || o.imgurl), artist: o.artistName || '', duration: o.duration || 0, plays: o.playCount || 0 });
function commentOf(c) {
  const u = c.user || {}, r = (c.beReplied || [])[0];
  return {
    id: c.commentId, user: u.nickname || '', uid: String(u.userId || ''), avatar: pic(u.avatarUrl), content: c.content || '', liked: c.likedCount || 0, time: c.time || 0,
    reply: r ? `@${(r.user && r.user.nickname) || ''}：${r.content}` : null, replies: (c.showFloorComment && c.showFloorComment.replyCount) || c.replyCount || 0, likedByMe: !!c.liked,
  };
}
/** 按 id 取歌曲详情：每 200 首一个请求 */
async function details(ids) {
  // 每批 200 首，最多 4 批同时请求（大歌单快一些，也不至于一下子打太多）
  const by = {}, parts = [];
  for (let i = 0; i < ids.length; i += 200) parts.push(ids.slice(i, i + 200));
  for (let i = 0; i < parts.length; i += 4) {
    const rs = await Promise.all(parts.slice(i, i + 4).map(part => api('/weapi/v3/song/detail', { c: JSON.stringify(part.map(id => ({ id: Number(id) }))) })));
    rs.forEach(r => (r.songs || []).forEach(s => { const t = song(s); by[t.id] = t; }));
  }
  return ids.map(id => by[id]).filter(Boolean);
}
async function searchRes(q, type, page) { return (await api('/weapi/search/get', { s: q, type, limit: 30, offset: ((page || 1) - 1) * 30 })).result || {}; }
// 资料里的地区：省、市用 6 位行政区划代码（直辖市第二级是区）；表来自 china-division（MIT）
const REGION_TABLE = '11北京市:0101东城区,0102西城区,0105朝阳区,0106丰台区,0107石景山区,0108海淀区,0109门头沟区,0111房山区,0112通州区,0113顺义区,0114昌平区,0115大兴区,0116怀柔区,0117平谷区,0118密云区,0119延庆区;12天津市:0101和平区,0102河东区,0103河西区,0104南开区,0105河北区,0106红桥区,0110东丽区,0111西青区,0112津南区,0113北辰区,0114武清区,0115宝坻区,0116滨海新区,0117宁河区,0118静海区,0119蓟州区;13河北省:0100石家庄市,0200唐山市,0300秦皇岛市,0400邯郸市,0500邢台市,0600保定市,0700张家口市,0800承德市,0900沧州市,1000廊坊市,1100衡水市;14山西省:0100太原市,0200大同市,0300阳泉市,0400长治市,0500晋城市,0600朔州市,0700晋中市,0800运城市,0900忻州市,1000临汾市,1100吕梁市;15内蒙古自治区:0100呼和浩特市,0200包头市,0300乌海市,0400赤峰市,0500通辽市,0600鄂尔多斯市,0700呼伦贝尔市,0800巴彦淖尔市,0900乌兰察布市,2200兴安盟,2500锡林郭勒盟,2900阿拉善盟;21辽宁省:0100沈阳市,0200大连市,0300鞍山市,0400抚顺市,0500本溪市,0600丹东市,0700锦州市,0800营口市,0900阜新市,1000辽阳市,1100盘锦市,1200铁岭市,1300朝阳市,1400葫芦岛市;22吉林省:0100长春市,0200吉林市,0300四平市,0400辽源市,0500通化市,0600白山市,0700松原市,0800白城市,2400延边朝鲜族自治州;23黑龙江省:0100哈尔滨市,0200齐齐哈尔市,0300鸡西市,0400鹤岗市,0500双鸭山市,0600大庆市,0700伊春市,0800佳木斯市,0900七台河市,1000牡丹江市,1100黑河市,1200绥化市,2700大兴安岭地区;31上海市:0101黄浦区,0104徐汇区,0105长宁区,0106静安区,0107普陀区,0109虹口区,0110杨浦区,0112闵行区,0113宝山区,0114嘉定区,0115浦东新区,0116金山区,0117松江区,0118青浦区,0120奉贤区,0151崇明区;32江苏省:0100南京市,0200无锡市,0300徐州市,0400常州市,0500苏州市,0600南通市,0700连云港市,0800淮安市,0900盐城市,1000扬州市,1100镇江市,1200泰州市,1300宿迁市;33浙江省:0100杭州市,0200宁波市,0300温州市,0400嘉兴市,0500湖州市,0600绍兴市,0700金华市,0800衢州市,0900舟山市,1000台州市,1100丽水市;34安徽省:0100合肥市,0200芜湖市,0300蚌埠市,0400淮南市,0500马鞍山市,0600淮北市,0700铜陵市,0800安庆市,1000黄山市,1100滁州市,1200阜阳市,1300宿州市,1500六安市,1600亳州市,1700池州市,1800宣城市;35福建省:0100福州市,0200厦门市,0300莆田市,0400三明市,0500泉州市,0600漳州市,0700南平市,0800龙岩市,0900宁德市;36江西省:0100南昌市,0200景德镇市,0300萍乡市,0400九江市,0500新余市,0600鹰潭市,0700赣州市,0800吉安市,0900宜春市,1000抚州市,1100上饶市;37山东省:0100济南市,0200青岛市,0300淄博市,0400枣庄市,0500东营市,0600烟台市,0700潍坊市,0800济宁市,0900泰安市,1000威海市,1100日照市,1300临沂市,1400德州市,1500聊城市,1600滨州市,1700菏泽市;41河南省:0100郑州市,0200开封市,0300洛阳市,0400平顶山市,0500安阳市,0600鹤壁市,0700新乡市,0800焦作市,0900濮阳市,1000许昌市,1100漯河市,1200三门峡市,1300南阳市,1400商丘市,1500信阳市,1600周口市,1700驻马店市,9001济源市;42湖北省:0100武汉市,0200黄石市,0300十堰市,0500宜昌市,0600襄阳市,0700鄂州市,0800荆门市,0900孝感市,1000荆州市,1100黄冈市,1200咸宁市,1300随州市,2800恩施土家族苗族自治州,9004仙桃市,9005潜江市,9006天门市,9021神农架林区;43湖南省:0100长沙市,0200株洲市,0300湘潭市,0400衡阳市,0500邵阳市,0600岳阳市,0700常德市,0800张家界市,0900益阳市,1000郴州市,1100永州市,1200怀化市,1300娄底市,3100湘西土家族苗族自治州;44广东省:0100广州市,0200韶关市,0300深圳市,0400珠海市,0500汕头市,0600佛山市,0700江门市,0800湛江市,0900茂名市,1200肇庆市,1300惠州市,1400梅州市,1500汕尾市,1600河源市,1700阳江市,1800清远市,1900东莞市,2000中山市,5100潮州市,5200揭阳市,5300云浮市;45广西壮族自治区:0100南宁市,0200柳州市,0300桂林市,0400梧州市,0500北海市,0600防城港市,0700钦州市,0800贵港市,0900玉林市,1000百色市,1100贺州市,1200河池市,1300来宾市,1400崇左市;46海南省:0100海口市,0200三亚市,0300三沙市,0400儋州市,9001五指山市,9002琼海市,9005文昌市,9006万宁市,9007东方市,9021定安县,9022屯昌县,9023澄迈县,9024临高县,9025白沙黎族自治县,9026昌江黎族自治县,9027乐东黎族自治县,9028陵水黎族自治县,9029保亭黎族苗族自治县,9030琼中黎族苗族自治县;50重庆市:0101万州区,0102涪陵区,0103渝中区,0104大渡口区,0105江北区,0106沙坪坝区,0107九龙坡区,0108南岸区,0109北碚区,0110綦江区,0111大足区,0112渝北区,0113巴南区,0114黔江区,0115长寿区,0116江津区,0117合川区,0118永川区,0119南川区,0120璧山区,0151铜梁区,0152潼南区,0153荣昌区,0154开州区,0155梁平区,0156武隆区,0229城口县,0230丰都县,0231垫江县,0233忠县,0235云阳县,0236奉节县,0237巫山县,0238巫溪县,0240石柱土家族自治县,0241秀山土家族苗族自治县,0242酉阳土家族苗族自治县,0243彭水苗族土家族自治县;51四川省:0100成都市,0300自贡市,0400攀枝花市,0500泸州市,0600德阳市,0700绵阳市,0800广元市,0900遂宁市,1000内江市,1100乐山市,1300南充市,1400眉山市,1500宜宾市,1600广安市,1700达州市,1800雅安市,1900巴中市,2000资阳市,3200阿坝藏族羌族自治州,3300甘孜藏族自治州,3400凉山彝族自治州;52贵州省:0100贵阳市,0200六盘水市,0300遵义市,0400安顺市,0500毕节市,0600铜仁市,2300黔西南布依族苗族自治州,2600黔东南苗族侗族自治州,2700黔南布依族苗族自治州;53云南省:0100昆明市,0300曲靖市,0400玉溪市,0500保山市,0600昭通市,0700丽江市,0800普洱市,0900临沧市,2300楚雄彝族自治州,2500红河哈尼族彝族自治州,2600文山壮族苗族自治州,2800西双版纳傣族自治州,2900大理白族自治州,3100德宏傣族景颇族自治州,3300怒江傈僳族自治州,3400迪庆藏族自治州;54西藏自治区:0100拉萨市,0200日喀则市,0300昌都市,0400林芝市,0500山南市,0600那曲市,2500阿里地区;61陕西省:0100西安市,0200铜川市,0300宝鸡市,0400咸阳市,0500渭南市,0600延安市,0700汉中市,0800榆林市,0900安康市,1000商洛市;62甘肃省:0100兰州市,0200嘉峪关市,0300金昌市,0400白银市,0500天水市,0600武威市,0700张掖市,0800平凉市,0900酒泉市,1000庆阳市,1100定西市,1200陇南市,2900临夏回族自治州,3000甘南藏族自治州;63青海省:0100西宁市,0200海东市,2200海北藏族自治州,2300黄南藏族自治州,2500海南藏族自治州,2600果洛藏族自治州,2700玉树藏族自治州,2800海西蒙古族藏族自治州;64宁夏回族自治区:0100银川市,0200石嘴山市,0300吴忠市,0400固原市,0500中卫市;65新疆维吾尔自治区:0100乌鲁木齐市,0200克拉玛依市,0400吐鲁番市,0500哈密市,2300昌吉回族自治州,2700博尔塔拉蒙古自治州,2800巴音郭楞蒙古自治州,2900阿克苏地区,3000克孜勒苏柯尔克孜自治州,3100喀什地区,3200和田地区,4000伊犁哈萨克自治州,4200塔城地区,4300阿勒泰地区,9001石河子市,9002阿拉尔市,9003图木舒克市,9004五家渠市,9005北屯市,9006铁门关市,9007双河市,9008可克达拉市,9009昆玉市,9010胡杨河市,9011新星市,9012白杨市';
let regionCache = null;
function regionList() {
  if (regionCache) return regionCache;
  regionCache = REGION_TABLE.split(';').map((p) => {
    const [head, list] = p.split(':'), pc = head.slice(0, 2);
    return { code: pc + '0000', name: head.slice(2), cities: list.split(',').map((c) => ({ code: pc + c.slice(0, 4), name: c.slice(4) })) };
  });
  return regionCache;
}
// 代码换成「省 市」；直辖市只写一次；表里没有的返回空串
function regionName(province, city) {
  const p = regionList().find((x) => x.code === String(province));
  if (!p) return '';
  const c = p.cities.find((x) => x.code === String(city));
  const muni = /^(11|12|31|50)/.test(p.code);
  if (!c) return p.name;
  return muni ? p.name.replace(/市$/, '') + ' ' + c.name : p.name.replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '') + ' ' + c.name;
}

let uidCache = null;
async function uid() {
  if (uidCache) return uidCache;
  const p = (await api('/weapi/w/nuser/account/get')).profile; if (!p) throw new Error('登录已失效，请重新登录');
  uidCache = String(p.userId); return uidCache;
}
function saveCookie(text) {
  const m = {}; let x; const re = /(MUSIC_U|__csrf|MUSIC_A_T|MUSIC_R_T|NMTID)=([^;,\s]+)/g;
  while ((x = re.exec(text))) m[x[1]] = x[2];
  if (!m.MUSIC_U) throw new Error('没有拿到 MUSIC_U，请改用粘贴 Cookie');
  nk.store.set('cookie', Object.keys(m).map(k => k + '=' + m[k]).join('; ')); uidCache = null;
}
const weblog = (action, json) => api('/weapi/feedback/weblog', { logs: JSON.stringify([{ action, json }]) });

// ---------- 一起听 ----------
// 只替「一起听」插件转发下面这张表里的接口：对方给参数，这里负责登录和加密，只把接口返回的房间数据交回去，Cookie 不出这个插件。
// 路径和参数照开源项目 NeteaseCloudMusicApi 4.34.1（MIT）的 module/listentogether_*.js；除 status 外它都走客户端加密（eapi）
const TOGETHER_PEER = 'listen_together';
const LT = '/api/listen/together/';
const TOGETHER = {
  status: () => ['status/get', {}, true],
  create: () => ['room/create', { refer: 'songplay_more' }],
  check: (d) => ['room/check', { roomId: d.roomId }],
  end: (d) => ['end/v2', { roomId: d.roomId }],
  heartbeat: (d) => ['heartbeat', { roomId: d.roomId, songId: d.songId, playStatus: d.playStatus, progress: d.progress }],
  accept: (d) => ['play/invitation/accept', { refer: 'inbox_invite', roomId: d.roomId, inviterId: d.inviterId }],
  pull: (d) => ['sync/playlist/get', { roomId: d.roomId }],
  command: (d) => ['play/command/report', { roomId: d.roomId, commandInfo: JSON.stringify({
    commandType: d.commandType, progress: d.progress || 0, playStatus: d.playStatus, formerSongId: d.formerSongId || '-1', targetSongId: d.targetSongId, clientSeq: d.clientSeq }) }],
  list: (d) => ['sync/list/command/report', { roomId: d.roomId, playlistParam: JSON.stringify({
    commandType: 'REPLACE', version: [{ userId: d.userId, version: d.version }], anchorSongId: '', anchorPosition: -1, randomList: d.ids, displayList: d.ids }) }],
};
/** 转发一个接口：{ ok, code, message, data, now }，now 是响应头里的服务器时间（毫秒，用来推算对方放到哪；拿不到是 0） */
async function together(op, d) {
  if (!loggedIn()) return { ok: false, code: 301, message: '请先登录网易云音乐', data: null, now: 0 };
  const [path, body, web] = TOGETHER[op](d || {});
  const { j, now } = web ? await raw('/weapi/' + LT.slice(5) + path, body) : await eapiRaw(LT + path, body);
  const code = Number(j.code === undefined ? 200 : j.code);
  const risk = code === -460 || code === -462;
  return { ok: code === 200, code, message: risk ? '被网易云风控拦截，过一阵再试' : String(j.message || j.msg || ''), data: j.data === undefined ? null : j.data, now: now || 0 };
}
/** 分享出来的短链接只看它跳到哪，不打开页面；只认网易自己的域名 */
async function resolveShare(url) {
  let u = String(url || '').replace(/^http:/i, 'https:');
  for (let i = 0; i < 4; i++) {
    if (!/^https:\/\/(?:[\w-]+\.)*(?:163cn\.tv|music\.163\.com)(?:[/?#]|$)/i.test(u) || /[?&#]roomId=/i.test(u)) break;
    const r = await nk.http({ url: u, redirect: false, headers: { 'User-Agent': UA } });
    const loc = r.header('location'); if (!loc) break;
    u = /^https?:/i.test(loc) ? loc.replace(/^http:/i, 'https:') : u.replace(/^(https:\/\/[^/?#]+).*$/i, '$1') + loc;
  }
  return u;
}

// ---------- 私信 ----------
// 路径和参数照开源项目 NeteaseCloudMusicApi 4.34.1（MIT）的 module/msg_*.js、send_text.js；
// 返回的字段没有用真账号核对过，所以几种写法都认，认不出的只写一句「到网易云 App 里看」，不报错。
// 内容不写日志；只有宿主因为用户点了发送才会调 sendMessage，一次一个人，失败不换通道、不重发
const dmGet = (rel, data) => api('/weapi/' + rel, data);
const dmPost = async (data) => (await eapiRaw('/api/msg/private/send', data)).j;
const dmObj = (x) => { if (typeof x === 'string') { try { x = JSON.parse(x); } catch (e) { return null; } } return x && typeof x === 'object' ? x : null; };
const dmNamed = (o, key) => { const x = dmObj(o && o[key]); return x && x.id && x.name ? x : null; };
/** 一起听的邀请：消息里（文字、卡片的链接）同时有房间号和邀请人号，或者写着一起听又带短链接。短链接不去打开，用户点了进房才解析 */
function dmInvite(m) {
  let s = JSON.stringify(m).replace(/\\+/g, '');
  for (let i = 0; i < 3; i++) {
    const r = /room_?id["']?[=:]\s*["']?([\w-]{4,})/i.exec(s), u = /inviter_?(?:id|uid)["']?[=:]\s*["']?(\d{3,})/i.exec(s);
    if (r && u) return 'https://st.music.163.com/listen-together/share/?songId=&roomId=' + r[1] + '&inviterId=' + u[1];
    if (!/%[0-9a-f]{2}/i.test(s)) break;
    s = s.replace(/%([0-7][0-9a-f])/gi, (x, h) => String.fromCharCode(parseInt(h, 16)));
  }
  return /一起听/.test(s) ? (/https?:\/\/163cn\.tv\/\w+/i.exec(s) || [''])[0] : '';
}
/** 一条私信的内容（接口给的是一段 JSON 文本）→ { text, song?, playlist?, album?, open? } */
function dmBody(raw) {
  const m = dmObj(raw) || { msg: raw == null ? '' : String(raw) };
  const promo = dmObj(m.promotionUrl) || {}, gen = dmObj(m.generalMsg) || {};
  const say = [m.msg, promo.title, promo.text, gen.title, gen.subTitle, gen.inboxBriefContent, gen.noticeMsg].filter((x) => typeof x === 'string' && x.trim());
  const out = { text: typeof m.msg === 'string' && m.msg.trim() ? m.msg : Array.from(new Set(say)).join('\n') };
  const s = dmNamed(m, 'song'), p = dmNamed(m, 'playlist'), a = dmNamed(m, 'album'), to = dmInvite(m);
  if (to) out.open = { plugin: TOGETHER_PEER, action: 'join', name: '一起听', title: '一起听邀请', button: '进房', value: to };
  else if (s) out.song = song(s);
  else if (p) out.playlist = plOf(p);
  else if (a) out.album = albumOf(a);
  else if (!out.text) out.text = m.picInfo || m.picUrl ? '[图片]' : '[这条要到网易云 App 里看]';
  return out;
}
/** 会话列表里的一行字 */
function dmBrief(raw) {
  const b = dmBody(raw);
  if (b.open) return '[' + b.open.title + ']';
  const card = b.song ? '[单曲] ' + b.song.title : b.playlist ? '[歌单] ' + b.playlist.name : b.album ? '[专辑] ' + b.album.name : '';
  return [card, b.text].filter(Boolean).join(' ').slice(0, 120);
}
const dmUser = (u) => { const b = userBrief(u); return { uid: b.uid, name: b.name, avatar: b.avatar }; };
const dmList = (j, ...keys) => { const d = dmObj(j.data) || {}; for (const k of keys) { if (Array.isArray(j[k])) return j[k]; if (Array.isArray(d[k])) return d[k]; } return Array.isArray(j.data) ? j.data : []; };
const dmMore = (j) => !!(j.more !== undefined ? j.more : (dmObj(j.data) || {}).more);
function dmLogin() { if (!loggedIn()) throw new Error('请先登录网易云'); }

nk.register({
  // 「一起听」插件发来的请求（宿主 bus）：别的插件一律不理
  async onPluginMessage({ from, topic, data }) {
    if (from !== TOGETHER_PEER) return null;
    const d = data || {};
    if (Object.prototype.hasOwnProperty.call(TOGETHER, topic)) return together(topic, d);
    switch (topic) {
      case 'me': { if (!loggedIn()) return null; const a = await this.account(); return a && { uid: a.uid, name: a.name }; }
      case 'songs': return details((d.ids || []).map(String).filter((x) => /^\d+$/.test(x)).slice(0, 1000));
      case 'link': return resolveShare(d.url);
      default: return null;
    }
  },
  // 宿主媒体规则：封面 / 音频 / MV CDN 需要的请求头与封面缩略图尺寸参数（宿主 0.6.9+ 读取）
  media: [
    { hosts: ['126.net', '163.com'], headers: { Referer: 'https://music.163.com/', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
      image: { contains: '/obj/', query: 'imageView=1&thumbnail={s}x{s}&type=webp', sizes: [160, 256, 512, 768], keepHttp: true } },
    { hosts: ['music.126.net'], image: { query: 'param={s}y{s}', sizes: [160, 256, 512, 768], keepHttp: true } },
  ],
  // ---------- 搜索 ----------
  async search(q, type, page) {
    switch (type) {
      case 'album': return ((await searchRes(q, 10, page)).albums || []).map(albumOf);
      case 'playlist': return ((await searchRes(q, 1000, page)).playlists || []).map(plOf);
      case 'artist': return ((await searchRes(q, 100, page)).artists || []).map(o => artistOf(o));
      case 'user': return ((await searchRes(q, 1002, page)).userprofiles || []).map(userBrief);
      case 'lyric': return details(((await searchRes(q, 1006, page)).songs || []).map(s => String(s.id)));
      default: return details(((await searchRes(q, 1, page)).songs || []).map(s => String(s.id)));   // 搜索结果没有封面，补一次详情
    }
  },
  async suggest(q) { return [...new Set((((await api('/weapi/search/suggest/keyword', { s: q })).result || {}).allMatch || []).map(a => a.keyword).filter(Boolean))]; },
  async hotSearch() { return ((await api('/weapi/hotsearchlist/get')).data || []).map(a => a.searchWord).filter(Boolean); },
  async details(ids) { return details(ids); },

  // ---------- 播放 / 歌词 ----------
  async stream(id, quality) {
    let err = '没有可用的播放地址（无版权或需要 VIP）';
    for (let i = Math.min(Math.max(quality, 0), LEVELS.length - 1); i >= 0; i--) {
      try {
        const d = ((await api('/weapi/song/enhance/player/url/v1', { ids: `[${id}]`, level: LEVELS[i], encodeType: 'flac' })).data || [])[0];
        if (!d || !d.url) continue;
        if (d.freeTrialInfo) { err = '这首歌只有试听片段，需要 VIP'; continue; }
        return { url: d.url.replace(/^http:/, 'https:'), ext: (d.type || '').toLowerCase(), kbps: Math.round((d.br || 0) / 1000), level: d.level || LEVELS[i] };
      } catch (e) { err = e.message || err; }
    }
    return { error: err };
  },
  async lyric(id) {
    const j = await api('/weapi/song/lyric', { id, lv: -1, tv: -1, rv: -1, kv: -1, yv: -1, ytv: -1, _nmclfl: 1 });
    return { lrc: (j.lrc && j.lrc.lyric) || '', tr: (j.tlyric && j.tlyric.lyric) || null, yrc: (j.yrc && j.yrc.lyric) || null };
  },

  // ---------- 歌单 / 专辑 / 歌手 / 用户 ----------
  async playlist(id) {
    const ids = ((await api('/weapi/v6/playlist/detail', { id, n: 0, s: 0 })).playlist || {}).trackIds || [];
    return details(ids.map(x => String(x.id)));
  },
  async playlistSubscribed(id) { return !!(((await api('/weapi/v6/playlist/detail', { id, n: 0, s: 0 })).playlist || {}).subscribed); },
  async album(id) {
    const j = await api('/weapi/v1/album/' + id);
    if (!j.album) throw new Error('没有找到这张专辑');
    const al = albumOf(j.album);
    return { album: al, tracks: (j.songs || []).map(s => { const t = song(s); if (!t.cover) t.cover = al.cover; return t; }) };
  },
  async artist(id) {
    try {
      const j = await api('/weapi/v1/artist/' + id);
      if (!j.artist) return null;
      const a = j.artist;
      return { name: a.name, cover: pic(a.picUrl), desc: a.briefDesc || '', songs: a.musicSize || 0, albums: a.albumSize || 0, followed: !!a.followed, tracks: (j.hotSongs || []).map(song) };
    } catch (e) {
      // 没有这位歌手（id 不存在 404、id 不是数字 400）：返回 null，本体显示「歌手不存在」
      if (/（(404|400)）$/.test(e.message || '')) return null;
      // 老接口被拦时，换成 头部信息 + 热门 50 首
      const d = (await api('/weapi/artist/head/info/get', { id })).data; if (!d || !d.artist) throw e;
      const a = d.artist, hot = (await api('/weapi/artist/top/song', { id })).songs || [];
      return { name: a.name, cover: pic(a.cover || a.avatar), desc: a.briefDesc || '', songs: a.musicSize || 0, albums: a.albumSize || 0, followed: !!(d.user && d.user.followed), tracks: hot.map(song) };
    }
  },
  async artistAlbums(id, offset, limit) {
    const j = await api('/weapi/artist/albums/' + id, { limit: limit || 60, offset: offset || 0, total: true });
    return { items: (j.hotAlbums || []).map(albumOf), more: !!j.more };
  },
  async user(id) {
    const j = await api('/weapi/v1/user/detail/' + id), p = j.profile; if (!p) throw new Error('没有找到这个用户');
    return { uid: String(id), name: p.nickname, avatar: pic(p.avatarUrl), bg: pic(p.backgroundUrl), signature: p.signature || '', level: j.level || 0, listened: j.listenSongs || 0, follows: p.follows || 0, fans: p.followeds || 0, followed: !!p.followed, createDays: j.createDays || 0 };
  },
  // 关注 / 粉丝：都按最新关注的在前，offset 翻页
  async userFollows(u, offset, limit) {
    const j = await api('/weapi/user/getfollows/' + u, { offset: offset || 0, limit: limit || 30, order: true });
    return { items: (j.follow || []).map(userBrief), more: !!j.more };
  },
  async userFans(u, offset, limit) {
    const j = await api('/weapi/user/getfolloweds', { userId: u, time: '0', offset: offset || 0, limit: limit || 30, getcounts: 'true' });
    return { items: (j.followeds || []).map(userBrief), more: !!j.more };
  },
  async userPlaylists(u) {
    const a = (await api('/weapi/user/playlist', { uid: u, limit: 200, offset: 0, includeVideo: true })).playlist || [];
    return a.map((p, i) => Object.assign(plOf(p), { liked: i === 0 || p.specialType === 5, mine: String((p.creator || {}).userId) === String(u) }));
  },

  // ---------- 发现 ----------
  async daily() {
    if (loggedIn()) try { const d = ((await api('/weapi/v3/discovery/recommend/songs')).data || {}).dailySongs; if (d && d.length) return d.map(song); } catch (e) {}
    const a = (await api('/weapi/v1/discovery/new/songs', { areaId: 0, total: true })).data || [];
    return details(a.slice(0, 30).map(s => String(s.id)));
  },
  // 私人 FM：不带模式就是默认推荐；带模式走 radio/get 的 mode / subMode（场景模式写成 SCENE_RCMD:子模式）
  async fmModes() {
    return [
      { id: 'DEFAULT', name: '推荐' }, { id: 'FAMILIAR', name: '熟悉' }, { id: 'EXPLORE', name: '探索' },
      { id: 'SCENE_RCMD:EXERCISE', name: '运动' }, { id: 'SCENE_RCMD:FOCUS', name: '专注' }, { id: 'SCENE_RCMD:NIGHT_EMO', name: '夜晚' },
    ];
  },
  async fm(mode) {
    if (!mode || mode === 'DEFAULT') return ((await api('/weapi/v1/radio/get')).data || []).map(song);
    const [m, sub] = String(mode).split(':');
    const d = (await api('/weapi/v1/radio/get', sub ? { mode: m, subMode: sub, limit: 3 } : { mode: m, limit: 3 })).data || [];
    // 个别模式（账号听歌太少时）可能给空的：退回默认推荐，FM 不会断
    return d.length ? d.map(song) : ((await api('/weapi/v1/radio/get')).data || []).map(song);
  },
  async fmTrash(id) { await api('/weapi/radio/trash/add', { songId: id, alg: 'RT', time: 25 }); },
  async toplists() {
    let a; try { a = (await api('/weapi/toplist')).list; } catch (e) {}
    if (!a) a = (await plainGet('/api/toplist')).list || [];
    return a.map(o => Object.assign(plOf(o), { desc: o.updateFrequency || '' }));
  },
  async recPlaylists() { return ((await api('/weapi/personalized/playlist', { limit: 30, total: true, n: 1000 })).result || []).map(plOf); },
  async categories() {
    const l = (await api('/weapi/playlist/catalogue')).sub || [];
    return ['全部'].concat(l.filter(x => x.hot).concat(l.filter(x => !x.hot)).map(x => x.name));
  },
  async square(cat, offset) { const j = await api('/weapi/playlist/list', { cat, order: 'hot', limit: 30, offset, total: true }); return { items: (j.playlists || []).map(plOf), more: !!j.more }; },
  async newAlbums(area, offset) { return ((await api('/weapi/album/new', { limit: 30, offset, total: true, area })).albums || []).map(albumOf); },
  async newSongs(area) {
    const l = ((await api('/weapi/v1/discovery/new/songs', { areaId: area, total: true })).data || []).map(song);
    return l.some(t => !t.cover) ? details(l.map(t => t.id)) : l;
  },
  async historyDates() { if (!loggedIn()) throw new Error('请先登录'); return ((await api('/weapi/discovery/recommend/songs/history/recent')).data || {}).dates || []; },
  // 风格日推：风格分几组（曲风、情绪、场景、语种…），一次只能选同一组里的几个标签；选择存在账号上
  async dailyStyles() {
    if (!loggedIn()) throw new Error('请先登录');
    return (((await api('/weapi/homepage/daily/song/config/get')).data || {}).categorys || []).map(styleGroup).filter(g => g.id && g.tags.length);
  },
  async dailyStyleSongs() {
    if (!loggedIn()) throw new Error('请先登录');
    const d = (await api('/weapi/homepage/category/daily/song/list')).data || {};
    const g = d.tags ? styleGroup(d.tags) : null;
    return { items: (d.dailySongs || []).map(song), picked: g && g.id ? { group: g.id, tags: g.tags.map(t => t.id) } : null };
  },
  async setDailyStyle(group, tags) {
    const j = await api('/weapi/homepage/daily/song/tag/save', { tags: JSON.stringify({ tagIds: (tags || []).map(Number), categoryId: Number(group) }) });
    if (j.data && j.data.saveSuccess === false) throw new Error('网易云没有保存这个风格');
  },
  // 心动模式：以一首歌为起点，从歌单（通常是「我喜欢」）里挑歌，夹着相似推荐。
  // 推荐进来的曲目带 rec: true（本体在队列里标「荐」）：接口每项的 recommended 为 true 的就是；
  // 接口没给这个字段时，退回按歌单比对，不在歌单里的算推荐
  async heartbeat(id, playlistId) {
    if (!loggedIn()) throw new Error('请先登录');
    const d = ((await api('/weapi/playmode/intelligence/list', { songId: id, type: 'fromPlayOne', playlistId, startMusicId: id, count: 1 })).data || []).filter(o => o && o.songInfo);
    let isRec = (o) => o.recommended === true;
    if (d.length && !d.some(o => typeof o.recommended === 'boolean')) {
      const ids = new Set(((((await api('/weapi/v6/playlist/detail', { id: playlistId, n: 0, s: 0 })).playlist || {}).trackIds) || []).map(x => String(x.id)));
      isRec = (o) => ids.size > 0 && String(o.songInfo.id) !== String(id) && !ids.has(String(o.songInfo.id));
    }
    return d.map(o => isRec(o) ? Object.assign(song(o.songInfo), { rec: true }) : song(o.songInfo));
  },
  async historySongs(date) { return (((await api('/weapi/discovery/recommend/songs/history/detail', { date })).data || {}).songs || []).map(song); },
  async simiSongs(id) { return details(((await api('/weapi/v1/discovery/simiSong', { songid: id, limit: 50, offset: 0 })).songs || []).map(s => String(s.id))); },
  async simiArtists(id) { return ((await api('/weapi/discovery/simiArtist', { artistid: id })).artists || []).map(o => artistOf(o)); },
  /** 音乐百科：歌曲「相关信息」页里的 SONG_PLAY_ABOUT_SONG_BASIC 区块（曲风、推荐标签、语种、BPM、获奖、影视节目…），不登录也能拿 */
  async songWiki(id) {
    const j = await api('/weapi/song/play/about/block/page', { songId: String(id) });
    const blk = ((j.data || {}).blocks || []).find(b => b && b.code === 'SONG_PLAY_ABOUT_SONG_BASIC');
    if (!blk) return { items: [] };
    const txt = (a) => (a || []).map(x => x && (x.text || x.title)).filter(Boolean);
    // 乐谱 / 乐评只有数量和入口，脱离网易云 App 没有意义，不列
    const items = (blk.creatives || []).filter(cr => cr && !['sheet', 'songComment'].includes(cr.creativeType)).map(cr => {
      const ui = cr.uiElement || {};
      const res = (cr.resources || []).map(r => (((r || {}).uiElement || {}).mainTitle || {}).title);
      const values = [...new Set([...txt(ui.textLinks), ...txt(ui.labels), ...txt(ui.descriptions), ...txt(ui.buttons), ...res].map(v => String(v || '').trim()).filter(Boolean))];
      return { title: (ui.mainTitle || {}).title || '', values };
    }).filter(x => x.title && x.values.length);
    return { items };
  },
  async simiPlaylists(id) { return ((await api('/weapi/discovery/simiPlaylist', { songid: id, limit: 50, offset: 0 })).playlists || []).map(plOf); },

  // ---------- 评论 ----------
  async comments(id, hot, offset, before) {
    if (hot) try {
      const d = (await api('/weapi/v2/resource/comments', { threadId: 'R_SO_4_' + id, pageNo: Math.floor(offset / 20) + 1, pageSize: 20, cursor: 'normalHot#' + offset, sortType: 2, showInner: true })).data;
      if (d && d.comments) return { items: d.comments.map(commentOf), total: d.totalCount || 0 };
    } catch (e) {}
    const j = await api(hot ? '/weapi/v1/resource/hotcomments/R_SO_4_' + id : '/weapi/v1/resource/comments/R_SO_4_' + id, { rid: id, limit: 20, offset, beforeTime: before || 0 });
    return { items: ((hot ? j.hotComments : j.comments) || []).map(commentOf), total: j.total || 0 };
  },
  async commentFloor(id, parent, cursor) {
    const d = (await api('/weapi/resource/comment/floor/get', { parentCommentId: parent, threadId: 'R_SO_4_' + id, time: cursor, limit: 20 })).data || {};
    const items = (d.comments || []).map(commentOf);
    return { items, next: d.hasMore ? (d.time || (items.length ? items[items.length - 1].time : -1)) : -1 };
  },
  async commentLike(id, cid, on) { await api(`/weapi/v1/comment/${on ? 'like' : 'unlike'}`, { threadId: 'R_SO_4_' + id, commentId: cid }); },
  async commentPost(id, content, replyTo) {
    const d = { threadId: 'R_SO_4_' + id, content }; if (replyTo) d.commentId = replyTo;
    await api(`/weapi/resource/comments/${replyTo ? 'reply' : 'add'}`, d);
  },

  // ---------- 账号 ----------
  async account() {
    if (!loggedIn()) return null;
    // 接口正常但没有 profile：登录失效，返回 null（宿主据此显示未登录）；网络错误、风控照常抛错，宿主会沿用上次的账号并重试
    const p = (await api('/weapi/w/nuser/account/get')).profile; if (!p) return null;
    uidCache = String(p.userId);
    return { uid: uidCache, name: p.nickname, avatar: pic(p.avatarUrl) };
  },
  // ---------- 编辑个人资料（宿主 profile.edit） ----------
  async profileInfo() {
    const p = (await api('/weapi/w/nuser/account/get')).profile; if (!p) throw new Error('登录已失效，请重新登录');
    let d = {};
    try { d = await api('/weapi/v1/user/detail/' + p.userId); } catch (e) { d = {}; }
    const dp = d.profile || {};
    // 没填生日时网易云给负数或 1900 年前后，按没设置算
    const bd = Number(p.birthday);
    const ip = (d.ipLocation && d.ipLocation.location) || (dp.ipLocation && dp.ipLocation.location) || '';
    return {
      name: p.nickname || '', avatar: pic(p.avatarUrl), signature: p.signature || '', gender: p.gender || 0,
      uid: String(p.userId), birthday: bd > -2208988800000 ? bd : 0,
      province: Number(p.province) || 0, city: Number(p.city) || 0, region: regionName(p.province, p.city),
      createTime: Number(p.createTime || dp.createTime) || 0, level: Number(d.level) || 0, ipLocation: ip,
      fields: ['name', 'signature', 'gender', 'birthday', 'region'],
    };
  },
  // 地区选择器用的省市表
  async regions() { return regionList(); },
  // 网易云的资料接口要整份提交：先读一遍，只换掉这次传来的那几项
  async updateProfile(info) {
    info = info || {};
    const p = (await api('/weapi/w/nuser/account/get')).profile; if (!p) throw new Error('登录已失效，请重新登录');
    const { j } = await raw('/weapi/user/profile/update', {
      avatarImgId: '0',
      birthday: info.birthday != null ? Number(info.birthday) : p.birthday,
      province: info.province != null ? Number(info.province) : p.province,
      city: info.city != null ? Number(info.city) : p.city,
      gender: info.gender != null ? Number(info.gender) : (p.gender || 0),
      nickname: info.name != null ? String(info.name) : p.nickname,
      signature: info.signature != null ? String(info.signature) : (p.signature || ''),
    });
    if (j.code === 505) throw new Error('这个昵称已经有人用了');
    if (j.code !== 200) throw new Error((j.message || j.msg || '保存失败') + '（' + j.code + '）');
  },
  // 换头像：传图后把图片 id 设成头像
  async avatarUpload(jpegBase64) {
    await api('/weapi/user/avatar/upload/v1', { imgid: await nosUpload(jpegBase64, 'avatar_') });
  },
  // 自己的会员：黑胶 SVIP / 黑胶 VIP / 音乐包里还没过期的那个，带黑胶等级和到期时间；不是会员返回 null
  async vipInfo() {
    if (!loggedIn()) return null;
    const u = await uid(), now = Date.now();
    let d = null;
    try { d = (await api('/weapi/music-vip-membership/client/vip/info', { userId: u })).data; } catch (e) { d = null; }
    if (d) {
      const live = (o) => o && Number(o.expireTime) > now ? Number(o.expireTime) : 0;
      const level = Number(d.redVipLevel) > 0 ? Number(d.redVipLevel) : 0;
      const sv = live(d.redplus), v = live(d.associator), pk = live(d.musicPackage);
      if (sv) return { name: '黑胶 SVIP', level, expireAt: sv };
      if (v) return { name: '黑胶 VIP', level, expireAt: v };
      if (pk) return { name: '音乐包', level: 0, expireAt: pk };
      return null;
    }
    // 会员接口没拿到：退回账号里的会员类型（没有等级和到期时间）
    const a = (await api('/weapi/w/nuser/account/get')).account || {};
    if (a.vipType === 11) return { name: '黑胶 VIP' };
    if (a.vipType === 10) return { name: '音乐包' };
    return null;
  },
  async myPlaylists() { if (!loggedIn()) return []; const u = await uid(); return this.userPlaylists(u); },
  async like(id, on) { await api('/weapi/radio/like', { alg: 'itembased', trackId: id, like: on, time: '3' }); },
  async createPlaylist(name, priv) { const j = await api('/weapi/playlist/create', { name, privacy: priv ? '10' : '0', type: 'NORMAL' }); return String((j.playlist && j.playlist.id) || j.id || ''); },
  async deletePlaylist(id) { await api('/weapi/playlist/remove', { ids: `[${id}]` }); },
  async editPlaylist(pid, op, ids) {
    const { j } = await raw('/weapi/playlist/manipulate/tracks', { op, pid, trackIds: JSON.stringify(ids), imme: 'true' });
    if (j.code === 502) throw new Error('歌曲已经在歌单里了');
    if (j.code !== 200) throw new Error((j.message || '操作失败') + '（' + j.code + '）');
  },
  // ---------- 编辑自建歌单（宿主 playlist.edit） ----------
  async playlistInfo(id) {
    const p = (await api('/weapi/v6/playlist/detail', { id, n: 0, s: 0 })).playlist || {};
    return { name: p.name || '', cover: pic(p.coverImgUrl), desc: p.description || '' };
  },
  async updatePlaylist(id, info) {
    info = info || {};
    if (info.name != null) await api('/weapi/playlist/update/name', { id, name: String(info.name) });
    if (info.desc != null) await api('/weapi/playlist/desc/update', { id, desc: String(info.desc) });
  },
  // 换封面：先把 jpg 传到网易云的图床，再把图片 id 设成歌单封面。只有支持 nk.http bodyBase64 的宿主（playlist.edit）才会调它
  async playlistCover(id, jpegBase64) {
    await api('/weapi/playlist/cover/update', { id, coverImgId: await nosUpload(jpegBase64, 'cover_') });
  },
  // 歌单曲目顺序：ids 是完整的新顺序
  async reorderPlaylist(pid, ids) {
    const { j } = await raw('/weapi/playlist/manipulate/tracks', { op: 'update', pid, trackIds: JSON.stringify(ids.map(Number)), imme: 'true' });
    if (j.code !== 200) throw new Error((j.message || '调整顺序失败') + '（' + j.code + '）');
  },
  async subscribePlaylist(id, on) { await api(`/weapi/playlist/${on ? 'subscribe' : 'unsubscribe'}`, { id }); },
  async followArtist(id, on) { await api(`/weapi/artist/${on ? 'sub' : 'unsub'}`, { artistId: id, artistIds: `[${id}]` }); },
  async followUser(id, on) { await api(`/weapi/user/${on ? 'follow' : 'delfollow'}/${id}`); },
  async subAlbum(id, on) { await api(`/weapi/album/${on ? 'sub' : 'unsub'}`, { id }); },
  async subAlbums() { return ((await api('/weapi/album/sublist', { limit: 200, offset: 0, total: true })).data || []).map(albumOf); },
  async subArtists() { return ((await api('/weapi/artist/sublist', { limit: 200, offset: 0, total: true })).data || []).map(o => artistOf(o, true)); },
  async playRecord(u, week) {
    const j = await api('/weapi/v1/play/record', { uid: u, type: week ? 1 : 0 });
    return ((week ? j.weekData : j.allData) || []).map(o => ({ track: song(o.song), count: o.playCount || o.score || 0 }));
  },
  async signin() {
    const { j } = await raw('/weapi/point/dailyTask', { type: 1 });
    switch (j.code) { case 200: return { done: true, message: '签到成功，经验 +' + (j.point || 0) }; case -2: return { done: true, message: '今天已经签到过了' }; case 301: return { done: false, message: '请先登录' }; default: return { done: false, message: j.msg || '签到失败' }; }
  },
  async scrobbleStart(id) { await weblog('startplay', { id, type: 'song', mainsite: '1', mainsiteWeb: '1', content: 'id=' }); },
  async scrobble(id, seconds) { await weblog('play', { download: 0, end: 'playend', id, sourceId: '', time: seconds, type: 'song', wifi: 0, source: 'list', mainsite: '1', mainsiteWeb: '1', content: 'id=' }); },
  async cloud() {
    const out = [];
    for (let off = 0; off <= 3000;) {
      const j = await api('/weapi/v1/cloud/get', { limit: 200, offset: off }); const a = j.data || [];
      a.forEach(o => {
        const sim = o.simpleSong;
        if (sim && sim.name) { const t = song(sim); if (!t.cover && sim.al) t.cover = pic(sim.al.picUrl); out.push(t); }
        else out.push({ id: String(o.songId), title: o.songName || o.fileName, artist: o.artist || '未知艺人', album: o.album || '', duration: 0, cover: null });
      });
      if (!j.hasMore || !a.length) break; off += a.length;
    }
    return out;
  },

  // ---------- 私信（宿主 设置 → 尝鲜功能 里打开才会调） ----------
  /** 会话列表，新的在前 */
  async messageThreads(offset, limit) {
    dmLogin();
    const me = await uid(), j = await dmGet('msg/private/users', { offset: offset || 0, limit: limit || 30, total: 'true' });
    const items = dmList(j, 'msgs', 'users', 'list').map((x) => {
      const u = [x.fromUser, x.toUser, x.user].map(dmObj).find((o) => o && o.userId && String(o.userId) !== me);
      return u ? { user: dmUser(u), text: dmBrief(x.lastMsg !== undefined ? x.lastMsg : x.msg), time: Number(x.lastMsgTime || x.time) || 0, unread: Number(x.newMsgCount) || 0 } : null;
    }).filter(Boolean);
    return { items, more: dmMore(j) };
  },
  /** 和一个人的对话；before 是已经有的最早一条的时间，0 从最新的开始 */
  async messages(id, before, limit) {
    dmLogin();
    const me = await uid(), j = await dmGet('msg/private/history', { userId: id, limit: limit || 30, time: before || 0, total: 'true' });
    const items = dmList(j, 'msgs', 'list').map((x) => {
      const from = dmObj(x.fromUser) || {}, time = Number(x.time || x.lastMsgTime) || 0;
      return Object.assign({ id: String(x.id || x.msgId || ''), mine: String(from.userId || x.fromUserId || '') === me, time }, dmBody(x.msg !== undefined ? x.msg : x.lastMsg));
    });
    return { items, more: dmMore(j) };
  },
  /** 给一个人发一条文字 */
  async sendMessage(id, text) {
    dmLogin();
    const to = String(id), msg = String(text || '').trim();
    if (!/^\d+$/.test(to)) throw new Error('没有认出收信人');
    if (!msg) throw new Error('先写点什么');
    if (to === await uid()) throw new Error('网易云不能给自己发私信');
    const j = await dmPost({ type: 'text', msg, userIds: '[' + to + ']' });
    const code = Number(j.code === undefined ? 200 : j.code);
    if (code === -460 || code === -462) throw new Error('被网易云风控拦截（' + code + '），这条没有发出去，过一阵再试');
    if (code === 301) throw new Error('请先登录网易云');
    if (code !== 200) throw new Error((j.message || j.msg || '网易云没有发出去') + '（' + code + '）');
    const no = [].concat(j.sendblacklist || [], j.blacklist || []).map((x) => String((x && x.userId) || x));
    if (no.includes(to)) throw new Error('对方的设置不接收你的私信');
    return true;
  },
  /** 最近联系的人 */
  async messageContacts() {
    dmLogin();
    const me = await uid(), j = await dmGet('msg/recentcontact/get', {});
    return dmList(j, 'follow', 'follows', 'users', 'recentContacts', 'list').map((x) => dmObj(x && x.user) || x).filter((x) => x && x.userId && String(x.userId) !== me).map(dmUser);
  },

  // ---------- 尝鲜功能（宿主 设置 → 尝鲜功能 里打开才会调） ----------
  /** 账号最近播放：手机、电脑、网页上听过的都算，新的在前 */
  async recentPlays(limit) {
    const j = await api('/weapi/play-record/song/list', { limit: Math.max(1, Math.min(Number(limit) || 100, 300)) });
    return ((j.data || {}).list || []).map((x) => {
      const s = x.data || x.song || {};
      if (!s.id) return null;
      const m = x.multiTerminalInfo || {};
      return Object.assign(song(s), { playedAt: Number(x.playTime) || 0, device: m.osText || m.os || '' });
    }).filter(Boolean);
  },
  /** 副歌起止（毫秒），没有就是空数组 */
  async songChorus(id) {
    const j = await eapi('/api/song/chorus', { ids: JSON.stringify([Number(id)]) });
    return (j.chorus || j.data || []).filter((o) => String(o.id) === String(id) && o.startTime >= 0).map((o) => ({ start: o.startTime, end: o.endTime || 0 }));
  },
  /** 动态封面：没声音的短视频，没有就是 null */
  async dynamicCover(id) {
    const u = ((await eapi('/api/songplay/dynamic-cover', { songId: Number(id) })).data || {}).videoPlayUrl;
    return u ? { url: u.replace(/^http:/, 'https:') } : null;
  },
  /** 把一首本机的歌传到云盘；file 是宿主给的 {handle, name, ext, mime, size, md5, title, artist, album, bitrate}，文件内容由宿主按 handle 发出，不经过脚本 */
  async cloudUpload(file) {
    if (!loggedIn()) throw new Error('请先登录网易云');
    const bitrate = String(file.bitrate || 999000), bucket = 'jd-musicrep-privatecloud-audio-public';
    const base = file.name.replace(/\.[^.]+$/, '');
    const chk = await eapi('/api/cloud/upload/check', { bitrate, ext: '', length: file.size, md5: file.md5, songId: '0', version: 1 });
    const tok = (await api('/weapi/nos/token/alloc', { bucket, ext: file.ext, filename: base.replace(/\s/g, '').replace(/\./g, '_') || 'unknown', local: false, nos_product: 3, type: 'audio', md5: file.md5 })).result || {};
    if (!tok.resourceId) throw new Error('没有拿到上传凭证');
    if (chk.needUpload) {
      if (!tok.objectKey || !tok.token) throw new Error('没有拿到上传凭证');
      // 上传节点常是 http 的 IP 地址，照给的用，改成 https 证书对不上
      const l = await nk.http({ url: 'https://wanproxy.127.net/lbs?version=1.0&bucketname=' + bucket });
      let node = ''; try { node = (l.json().upload || [])[0] || ''; } catch (e) { /* 下面统一报 */ }
      if (!node) throw new Error('没有拿到上传服务器地址');
      const up = await nk.http({
        method: 'POST', url: node + '/' + bucket + '/' + tok.objectKey.replace(/\//g, '%2F') + '?offset=0&complete=true&version=1.0',
        headers: { 'x-nos-token': tok.token, 'Content-MD5': file.md5, 'Content-Type': file.mime || 'audio/mpeg' }, bodyFile: file.handle, timeout: 300,
      });
      if (up.status !== 200) throw new Error('文件上传失败（' + up.status + '）');
    }
    const info = await eapi('/api/upload/cloud/info/v2', {
      md5: file.md5, songid: chk.songId, filename: file.name, song: file.title || base, album: file.album || '未知专辑', artist: file.artist || '未知艺术家', bitrate, resourceId: tok.resourceId,
    });
    await eapi('/api/cloud/pub/v2', { songid: info.songId });
    // existed：网易云已经有这个文件，没有真的传
    return { id: String(info.songId || ''), existed: !chk.needUpload };
  },

  // ---------- MV / 电台 ----------
  async artistMvs(id) { return ((await api('/weapi/artist/mvs', { artistId: id, limit: 30, offset: 0, total: true })).mvs || []).map(mvOf); },
  async recMvs() { return ((await api('/weapi/personalized/mv')).result || []).map(mvOf); },
  async topMvs() { return ((await api('/weapi/mv/toplist', { limit: 50, offset: 0, total: true, area: '' })).data || []).map(mvOf); },
  async mvUrl(id) {
    for (const r of [1080, 720, 480]) { const u = ((await api('/weapi/song/enhance/play/mv/url', { id, r })).data || {}).url; if (u) return u.replace(/^http:/, 'https:'); }
    throw new Error('拿不到 MV 地址');
  },
  async hotRadios(offset) { return ((await api('/weapi/djradio/hot/v1', { limit: 30, offset })).djRadios || []).map(o => ({ id: String(o.id), name: o.name, cover: pic(o.picUrl), desc: o.rcmdtext || o.category || '', count: o.programCount || 0 })); },
  async radioPrograms(rid) {
    return ((await api('/weapi/dj/program/byradio', { radioId: rid, limit: 100, offset: 0, asc: false })).programs || []).filter(o => o.mainSong).map(o => {
      const t = song(o.mainSong);
      return Object.assign(t, { title: o.name || t.title, cover: pic(o.coverUrl) || t.cover, artist: (o.dj && o.dj.nickname) || t.artist, duration: o.duration || o.mainSong.duration || t.duration });
    });
  },

  // ---------- 登录 ----------
  async loginModes() { return [{ id: 'qr', name: '网易云音乐 App 扫码' }]; },
  async loginQr() {
    const key = (await api('/weapi/login/qrcode/unikey', { type: 1 })).unikey; if (!key) throw new Error('获取二维码失败');
    return { text: 'https://music.163.com/login?codekey=' + key, key, hint: '用网易云音乐 App 扫码，并在手机上确认' };
  },
  async loginCheck(key) {
    const { j, setCookie } = await raw('/weapi/login/qrcode/client/login', { key, type: 1 });
    switch (j.code) {
      case 800: return { state: 'expired' };
      case 802: return { state: 'scanned' };
      case 803: saveCookie(setCookie.join('; ') + ';' + (j.cookie || '')); return { state: 'done' };
      default: return { state: 'wait' };
    }
  },
  /** 粘贴 Cookie 登录（至少要有 MUSIC_U） */
  async setCookie(text) { saveCookie(text); return { state: 'done' }; },
  async logout() { nk.store.set('cookie', null); uidCache = null; },
});
