(() => {
  'use strict';

  // =========================================================
  //  ユーティリティ
  // =========================================================
  const PI = Math.PI, DEG = PI / 180;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const smooth = t => t * t * (3 - 2 * t);
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const approach = (cur, target, rate, dt) => mix(cur, target, 1 - Math.exp(-rate * dt));
  const hdist = p => Math.hypot(p[0], p[2]);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * PI * Math.random());
  const $ = id => document.getElementById(id);

  // =========================================================
  //  キャンバス
  // =========================================================
  const canvas = $('game');
  const ctx = canvas.getContext('2d');
  // iOS 15 以前の Safari には roundRect が無く、描画が例外で止まるので代わりを用意する
  if (!ctx.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
      r = Math.max(0, Math.min(+r || 0, Math.abs(w) / 2, Math.abs(h) / 2));
      this.moveTo(x + r, y);
      this.arcTo(x + w, y, x + w, y + h, r);
      this.arcTo(x + w, y + h, x, y + h, r);
      this.arcTo(x, y + h, x, y, r);
      this.arcTo(x, y, x + w, y, r);
      this.closePath();
    };
  }
  let W = 0, H = 0;
  const COARSE = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);
  function resize() {
    // 高精細な画面でも描画負荷を抑えるため 2 倍までにする（スマホを 1.5 倍に落とすとぼやけて見える）
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 200));
  resize();

  // =========================================================
  //  球場データ  (x:一塁側が+, y:上, z:センター方向が+, 本塁=原点)
  // =========================================================
  const BASES = [[0, 0, 0], [19.4, 0, 19.4], [0, 0, 38.8], [-19.4, 0, 19.4], [0, 0, 0]];
  const BALL_R = 0.037;
  const FAIR = PI / 4;
  const ZONE = { x0: -0.215, x1: 0.215, y0: 0.5, y1: 1.06 };
  const BATTER_X = -0.95;   // 打者の立ち位置（三塁側）
  // 自分が打つときの立ち位置のずらし (x: +でベース寄り, z: +で投手寄り)。CPU 打者は常に標準位置
  const STANCE_KEY = 'homerun-stadium-stance';
  const STANCE_X = 0.2, STANCE_Z = 0.45;
  const stance = { x: 0, z: 0 };
  try {
    const s = JSON.parse(localStorage.getItem(STANCE_KEY));
    if (s && Number.isFinite(s.x) && Number.isFinite(s.z)) { stance.x = Math.max(-STANCE_X, Math.min(STANCE_X, s.x)); stance.z = Math.max(-STANCE_Z, Math.min(STANCE_Z, s.z)); }
  } catch (e) { /* 保存領域が使えなくても標準位置で遊べる */ }
  const G = 9.8, DRAG = 0.0042;
  const POS_NAME = { P: 'ピッチャー', C: 'キャッチャー', '1B': 'ファースト', '2B': 'セカンド', SS: 'ショート', '3B': 'サード', LF: 'レフト', CF: 'センター', RF: 'ライト' };

  // =========================================================
  //  球場（試合ごとに天候と一緒にランダムで決まる。投球練習はいつも中央スタジアム）
  // =========================================================
  //   side / center: 両翼・中堅までの距離 (m), h: 外野フェンスの高さ, foulH: ファウルゾーンのフェンスの高さ
  //   left: レフト側だけ違う（side: 両翼の距離, h: レフトからセンター寄りまでの壁の高さ）
  //   slope / depth: スタンドの傾きと奥行き（打球が落ちる高さにも使う）
  //   bank: スタンドの代わりに芝の土手と木, roof: ドーム（天候の影響なし）, turf: 人工芝（ゴロがよく転がり、よく弾む）
  //   windK: 風の強さの倍率, noNight: ナイターなし, w: 出やすさ
  //   色: grass / stripe（芝の模様）/ track（フェンス際）/ dirt（内野の土）/ fence / fenceTop
  const FIELD_BASE = { side: 98, center: 122, h: 4, foulH: 2.4, slope: 0.6, depth: 42, windK: 1,
    grass: '#3c8a3a', stripe: '#47993f', track: '#b5865a', dirt: '#c4935f', infield: '#46963e', fence: '#1d5a3a', foulFence: '#2a6447', fenceTop: '#f2c230' };
  const FIELDS = [
    { id: 'std', w: 3, icon: '🏟', name: '中央スタジアム', desc: '両翼98m・中堅122m の標準的な球場' },
    { id: 'big', w: 1.5, icon: '🌲', name: 'グリーンパーク', side: 104, center: 128, h: 5, depth: 48, fence: '#1f3f66', foulFence: '#2a4b72',
      desc: '両翼104m・中堅128m の広い球場。フェンスも高く、ホームランが出にくい' },
    { id: 'small', w: 1.5, icon: '🏘', name: '下町球場', side: 88, center: 110, h: 3, slope: 0.8, depth: 24, fence: '#6b3a2a', foulFence: '#7a4632', fenceTop: '#f4f0e0',
      grass: '#438a3c', stripe: '#438a3c',
      desc: '両翼88m・中堅110m の狭い球場。ホームランが出やすい' },
    { id: 'wall', w: 1.2, icon: '🧱', name: 'レンガ球場', left: { side: 88, h: 11 }, fence: '#7d3526', foulFence: '#7d3526', fenceTop: '#f4f0e0',
      desc: 'レフトは88mと近いが、高さ11mのレンガの大壁がそびえる。ライトは標準' },
    { id: 'dome', w: 1.5, icon: '⛫', name: 'シティドーム', side: 100, center: 122, h: 4.2, roof: true, turf: true, noNight: true,
      grass: '#2f9a4a', stripe: '#36a552', track: '#2a7a3c', dirt: '#2f9a4a', infield: '#2f9a4a', fence: '#22324f', foulFence: '#2a3a58', fenceTop: '#f2c230',
      desc: '屋根つきの人工芝。天候の影響を受けず、ゴロがよく転がりよく弾む' },
    { id: 'river', w: 1.2, icon: '🌊', name: '河川敷グラウンド', side: 92, center: 115, h: 1.6, foulH: 1.2, slope: 0.28, depth: 30, bank: true, windK: 1.6, noNight: true,
      grass: '#4f9440', stripe: '#4f9440', track: '#a88458', dirt: '#b8875a', infield: '#4f9440', fence: '#3e6b4a', foulFence: '#3e6b4a', fenceTop: null,
      desc: 'スタンドのない土手のグラウンド。フェンスは低いが、川風が強い' },
  ].map(f => ({ ...FIELD_BASE, ...f }));
  let field = FIELDS[0];
  // タイトルで選んだ球場（'random' か FIELDS の id。保存しておく）。トーナメントでは使わず、いつもランダム
  const FIELD_KEY = 'homerun-stadium-field';
  let selField = 'random';
  try { const s = localStorage.getItem(FIELD_KEY); if (s === 'random' || FIELDS.some(f => f.id === s)) selField = s; } catch (e) { /* 保存領域が使えなければランダム */ }
  const LEFT_WALL = -12 * DEG;   // left.h の壁はここからレフトポールまで
  function wallR(th) {
    const a = Math.abs(th), F = field, side = th < 0 && F.left ? F.left.side : F.side;
    if (a <= FAIR) return side + (F.center - side) * Math.cos(2 * th);
    if (a <= PI / 2) return lerp(side, 26, smooth((a - FAIR) / (PI / 4)));
    return lerp(26, 18, (a - PI / 2) / (PI / 2));
  }
  const wallH = th => (Math.abs(th) > FAIR ? field.foulH : field.left && th <= LEFT_WALL ? field.left.h : field.h);
  // スタンドの一番手前の高さ（レフトの大壁の後ろもふつうの高さから始まり、壁の向こうに隠れる）
  const standH = th => (Math.abs(th) > FAIR ? field.foulH : field.h);
  const polar = (th, r, y) => [r * Math.sin(th), y, r * Math.cos(th)];

  // =========================================================
  //  難易度・球種
  // =========================================================
  const DIFFS = {
    easy:   { vmin: 95,  vmax: 118, brk: 0.55, rx: 0.23, ry: 0.14,  win: 0.32,  field: 0.85, types: ['ストレート', 'カーブ', 'チェンジアップ'] },
    normal: { vmin: 120, vmax: 145, brk: 1.0,  rx: 0.19, ry: 0.115, win: 0.26,  field: 1.0,  types: ['ストレート', 'カーブ', 'スライダー', 'フォーク', 'スプリット', 'チェンジアップ', 'シュート'] },
    hard:   { vmin: 135, vmax: 158, brk: 1.3,  rx: 0.16, ry: 0.095, win: 0.205, field: 1.06, types: ['ストレート', 'カーブ', 'スライダー', 'フォーク', 'スプリット', 'チェンジアップ', 'シュート', 'カットボール', 'ムービング'] },
  };
  // drop: 手元で落ちる量（途中まではストレートと同じ軌道を通り、本塁の直前で s^DROP_BEND で落ちる。正なら浮き上がる）
  const DROP_BEND = 5;
  const PITCHES = {
    'ストレート':   { sp: 1.0,  bx: 0.0,   by: -0.12, w: 3 },
    'カーブ':       { sp: 0.76, bx: 0.32,  by: -0.62, w: 1.2 },
    'スライダー':   { sp: 0.86, bx: 0.38,  by: -0.22, w: 1.5 },
    'フォーク':     { sp: 0.88, bx: 0.0,   by: -0.12, drop: -0.48, w: 1 },
    'スプリット':   { sp: 0.94, bx: 0.0,   by: -0.12, drop: -0.26, w: 1 },
    'チェンジアップ': { sp: 0.82, bx: -0.15, by: -0.35, w: 1 },
    'シュート':     { sp: 0.93, bx: -0.28, by: -0.15, w: 1 },
    'カットボール': { sp: 0.95, bx: 0.14,  by: -0.12, w: 1 },
    // moving: 投げるたびに左右・上下どちらかへ手元で小さく不規則に動く（向きは投げた本人にも読めない）
    'ムービング':   { sp: 0.97, bx: 0.0,   by: -0.12, w: 1.2, moving: true, rd: -0.15 },
    // 以下は主にピッチングモード用。w があるものは相手投手（軟投派の技巧校）も投げる (cost: スタミナ消費, ctl: ばらつき倍率, rd: 打者の見極め補正)
    '剛速球':       { sp: 1.137,bx: 0.0,   by: -0.06, cost: 2.8, ctl: 1.35, heat: true },
    'ライジング':   { sp: 0.99, bx: 0.0,   by: -0.12, drop: 0.3, cost: 2.0 },
    'ナックルカーブ': { sp: 0.8,  bx: 0.18,  by: -0.78, w: 1 },
    'スローカーブ': { sp: 0.62, bx: 0.26,  by: -0.8, w: 1 },
    // 縦スライダーは落ちる分の多くを手元の drop で表す（投げ方の倍率がかからず、アンダーでも鋭く落ちる）
    '縦スライダー': { sp: 0.87, bx: 0.12,  by: -0.28, drop: -0.35 },
    'スイーパー':   { sp: 0.84, bx: 0.55,  by: -0.12 },
    'シンカー':     { sp: 0.9,  bx: -0.26, by: -0.45, w: 1.2 },
    // ツーシーム: シュートより速く小さく、腕の側へ少し曲がって沈む。スクリュー: カーブと左右逆向きに大きく曲がって落ちる遅い球
    'ツーシーム':   { sp: 0.96, bx: -0.16, by: -0.25 },
    'スクリュー':   { sp: 0.74, bx: -0.36, by: -0.58, w: 1 },
    'ナックル':     { sp: 0.68, bx: 0.0,   by: 0.0,   cost: 1.2, rd: -0.5, knuckle: true, w: 0.8 },
    // arc: 山なりの高さ (m)。リリースと本塁上では 0 なので狙いの位置は変わらない
    'イーファス':   { sp: 0.48, bx: 0.0,   by: -0.1,  arc: 1.6, cost: 1.0, ctl: 1.25, w: 0.5 },
  };
  // 縦の変化（右投手基準・難易度などの倍率をかける前）
  //   by にはストレートと同じ分の重力が含まれているとみなし、投げ方の倍率 A.by は回転による分（ストレートとの差）だけにかける
  //   さらに遅い球ほど本塁までの時間が長く、重力で余計に落ちる（落ちる量は時間の2乗 ∝ 1/球速^2。ストレートとの差の分を足す）
  const GRAV_K = 0.2;
  function vBreak(def, A) {
    const base = PITCHES['ストレート'].by, sp = def.sp * A.sp;
    const grav = def.arc ? 0 : GRAV_K * (1 / (sp * sp) - 1);   // イーファスは山なり (arc) で表すので足さない
    return base + (def.by - base) * A.by - grav;
  }
  let D = DIFFS.normal;

  // ピッチングモード: 相手打者の強さ (rx/ry: バットの当たり範囲, read: 変化の見極め, adapt: 球速への対応)
  const PDIFFS = {
    easy:   { rx: 0.10, ry: 0.075, win: 0.07, read: 0.35, adapt: 0.55, field: 1.06 },
    normal: { rx: 0.12, ry: 0.09,  win: 0.08, read: 0.5,  adapt: 0.68, field: 1.0 },
    hard:   { rx: 0.14, ry: 0.105, win: 0.09, read: 0.62, adapt: 0.78, field: 0.95 },
  };
  // 試合モードの対戦校。bat: 自分が打つときの相手投手・守備（DIFFS と同じ形）、pit: 自分が投げるときの相手打線（PDIFFS と同じ形）
  // pit の rx/ry（当たり範囲）とパワー・走力は試合では使わず、打者ごとの能力（VS_LINEUP）で表す。read/adapt/win はチーム全体の巧さ
  const ALL_TYPES = DIFFS.hard.types;
  // def: 自分が打つときの相手守備
  //   field: 野手の走る速さ, react: 打球への反応の遅さ（倍率）, arm: 送球の速さ, hold: 捕ってから投げるまでの時間（倍率）, err: アウトになる打球でエラーする確率
  const KING_DEF = { field: 1.12, react: 0.82, arm: 1.15, hold: 0.82, err: 0.005 };   // 絶対王者の守備（鉄壁の守備校も同じ）
  // 軟投派の持ち球: 速い球は少なく、遅い球と大きな変化球で緩急をつける
  const SOFT_TYPES = ['ストレート', 'カーブ', 'スローカーブ', 'ナックルカーブ', 'スライダー', 'チェンジアップ', 'シンカー', 'スクリュー', 'ナックル', 'イーファス'];
  const SCHOOLS = {
    weak:   { name: '弱小校',     desc: '球は遅く打線も非力。守備もおぼつかない。のびのび打って投げよう', bat: DIFFS.easy, pit: PDIFFS.easy,
              def: { field: 0.85, react: 1.4, arm: 0.75, hold: 1.4, err: 0.12 } },
    mid:    { name: '中堅校',     desc: '投打のバランスが取れた手堅いチーム', bat: DIFFS.normal, pit: PDIFFS.normal,
              def: { field: 1.0, react: 1.0, arm: 1.0, hold: 1.0, err: 0.04 } },
    strong: { name: '強豪校',     desc: '甲子園常連。投打ともに隙がない', bat: DIFFS.hard, pit: { ...PDIFFS.hard, steal: 0.05 },
              def: { field: 1.06, react: 0.88, arm: 1.1, hold: 0.88, err: 0.015 } },
    slug:   { name: '強打の名門', desc: '投手はそこそこだが、長打力は絶対王者に並ぶ。守備は少し雑',
              bat: DIFFS.normal, pit: { rx: 0.15, ry: 0.11, win: 0.095, read: 0.6, adapt: 0.8, field: 0.95 },
              def: { field: 0.95, react: 1.12, arm: 1.0, hold: 1.12, err: 0.06 } },
    ace:    { name: '投手王国',   desc: '150km/h超えのエースと鋭い変化球。打線は並',
              bat: { ...DIFFS.hard, brk: 1.4 }, pit: PDIFFS.normal,
              def: { field: 1.04, react: 0.95, arm: 1.05, hold: 0.95, err: 0.025 } },
    speed:  { name: '機動力の雄', desc: '絶対王者に並ぶ俊足ぞろいで守備も堅い。内野ゴロでも気が抜けない',
              bat: DIFFS.hard, pit: { ...PDIFFS.hard, read: 0.66, steal: 0.12 },
              def: { field: 1.12, react: 0.85, arm: 1.08, hold: 0.82, err: 0.015 } },
    soft:   { name: '軟投派の技巧校', desc: '球は遅いが変化量は全国一。ナックルや超スローボールも交えて四隅を突き、緩急で翻弄する',
              bat: { ...DIFFS.normal, brk: 1.65, types: SOFT_TYPES, edge: 0.4 }, pit: PDIFFS.normal,
              def: { field: 1.0, react: 0.95, arm: 1.0, hold: 0.95, err: 0.025 } },
    wall:   { name: '鉄壁の守備校', desc: '守備は絶対王者に並ぶ堅さでエラーはほぼなし。打線は非力なので、少ない点を争う試合になる',
              bat: DIFFS.normal, pit: PDIFFS.normal,
              def: KING_DEF },
    king:   { name: '絶対王者',   desc: '全国制覇の最強校。投打走守すべてが超高校級',
              bat: { ...DIFFS.hard, brk: 1.45, types: ALL_TYPES }, pit: { rx: 0.155, ry: 0.115, win: 0.1, read: 0.72, adapt: 0.86, field: 0.92, steal: 0.12 },
              def: KING_DEF },
    pro:    { name: 'プロ',       desc: 'プロ野球チーム。打線は全員S以上、主軸はSS。180km/h級の剛速球と鋭い変化球、鉄壁の守備。点を取られるとギアチェンジしてさらに加速',
              bat: { ...DIFFS.hard, brk: 1.55, types: ALL_TYPES, edge: 0.5 }, pit: { rx: 0.16, ry: 0.12, win: 0.11, read: 0.8, adapt: 0.92, field: 0.9, steal: 0.12 },
              def: { field: 1.16, react: 0.75, arm: 1.25, hold: 0.75, err: 0.002 } },
  };
  let selSchool = 'mid';
  // 現在のモードで使う難易度（試合モードは対戦校から）
  // 試合モードで自分が打つときのバットの当たり範囲・タイミングの猶予は対戦校によらず一定（ノーマルと同じ）。
  // 対戦校の強さは投手の球速・変化量・球種と守備力で表現する
  const VS_BAT_ZONE = { rx: DIFFS.normal.rx, ry: DIFFS.normal.ry, win: DIFFS.normal.win };
  // 試合モードの相手投手の球速 (km/h)。vmax がストレートの最速（変化球はこれに球種ごとの倍率がかかる）
  const VS_VELO = {
    weak:   { vmin: 82,  vmax: 100 },
    soft:   { vmin: 105, vmax: 125 },
    slug:   { vmin: 115, vmax: 136 },
    wall:   { vmin: 118, vmax: 140 },
    mid:    { vmin: 120, vmax: 142 },
    speed:  { vmin: 128, vmax: 148 },
    strong: { vmin: 138, vmax: 155 },
    ace:    { vmin: 148, vmax: 163 },
    king:   { vmin: 155, vmax: 170 },
    pro:    { vmin: 160, vmax: 180 },
  };
  // プロは点を取られるとギアチェンジして球速が上がる（試合を通して持ち越す。投手が代わっても下がらない）
  //   kmh: 1段ごとの球速の上乗せ, brk: 1段ごとの変化量の上乗せ（倍率）
  const GEAR = { max: 3, kmh: 6, brk: 0.05 };
  let gear = 0, gearDue = false;
  const gearOn = () => vs && selSchool === 'pro';
  // 試合モードの相手打線は、打者ごとの能力（VS_LINEUP で作る ミート・パワー・走力）で強さを出すので、
  // チーム全体のバットの当たり範囲・パワー・走力の倍率は標準にそろえる（二重にかからないように）
  const VS_PIT_BASE = { rx: PDIFFS.normal.rx, ry: PDIFFS.normal.ry, pow: 1, spd: 1 };
  const diffFor = m => {
    if (!vs) return (m === 'pitch' ? PDIFFS : DIFFS)[selDiff];
    if (m === 'pitch') return { ...SCHOOLS[selSchool].pit, ...VS_PIT_BASE };
    const d = { ...SCHOOLS[selSchool].bat, ...VS_VELO[selSchool], ...SCHOOLS[selSchool].def, ...VS_BAT_ZONE };
    if (gearOn() && gear) {
      d.vmin += gear * GEAR.kmh; d.vmax += gear * GEAR.kmh;
      d.brk *= 1 + gear * GEAR.brk;
    }
    return d;
  };
  // 守備の補正（未指定なら標準）
  const THROW_V = 30;   // 送球の速さ (m/s)
  const armV = () => THROW_V * (D.arm || 1);
  const holdT = t => t * (D.hold || 1);
  const reactT = f => f.re * (D.react || 1);
  // 相手打線 (con: ミート, pow: パワー, eye: 選球眼)
  // spd: 走力（実際に走る速さはランクごとに FIRST_T で決まる）
  const LINEUP = [
    { con: 1.08, pow: 0.85, eye: 1.2,  spd: 1.18 }, { con: 1.04, pow: 0.88, eye: 1.1,  spd: 1.1 },  { con: 1.1,  pow: 1.05, eye: 1.15, spd: 1.02 },
    { con: 0.98, pow: 1.22, eye: 1.0,  spd: 0.86 }, { con: 0.97, pow: 1.12, eye: 0.95, spd: 0.92 }, { con: 1.0,  pow: 1.0,  eye: 1.0,  spd: 1.0 },
    { con: 0.94, pow: 0.95, eye: 0.9,  spd: 1.08 }, { con: 0.9,  pow: 0.88, eye: 0.85, spd: 0.95 }, { con: 0.84, pow: 0.8,  eye: 0.8,  spd: 0.9 },
  ];
  // 試合モードの対戦校ごとの打線。試合開始時に作る
  //   lv: チームの基本能力, lo/hi: 能力の下限・上限, add: チーム特有の上乗せ, as: その能力だけ別のチームの設定で作る
  //   ランクの目安は grade(): SS ≥1.26, S ≥1.15, A ≥1.07, B ≥1.0, C ≥0.93, D ≥0.86, E それ未満
  const VS_LINEUP = {
    weak:   { lv: 0.88, lo: 0.74, hi: 1.06 },                          // 最高でも B
    slug:   { lv: 0.99, lo: 0.82, hi: 1.22, as: { pow: 'king' } },    // パワーだけ絶対王者と同じ
    mid:    { lv: 0.98, lo: 0.8,  hi: 1.12 },                          // A がちらほら
    ace:    { lv: 0.98, lo: 0.8,  hi: 1.12 },                          // 打線は並
    speed:  { lv: 1.0,  lo: 0.84, hi: 1.2,  add: { pow: -0.04 }, as: { spd: 'king' } },   // 走力だけ絶対王者と同じ
    soft:   { lv: 0.98, lo: 0.8,  hi: 1.12, add: { con: 0.03, eye: 0.04, pow: -0.05 } },   // 中堅校より少し巧いが長打は少ない
    wall:   { lv: 0.93, lo: 0.78, hi: 1.08 },                          // 弱小校よりはまし、中堅校より非力
    strong: { lv: 1.04, lo: 0.88, hi: 1.14 },                          // A が多め（S はなし）
    king:   { lv: 1.11, lo: 1.07, hi: 1.25 },                          // 全能力 A 以上、得意な能力は S
    pro:    { lv: 1.22, lo: 1.18, hi: 1.36 },                          // 絶対王者 +0.11 = ちょうど1ランク上（A→S, S→SS）
  };
  // 打順ごとの役割（1・2番: 俊足巧打、3〜5番: クリーンナップ、下位打線は控えめ）
  const ORDER_ROLE = [
    { con: 0.04, pow: -0.1, eye: 0.1, spd: 0.12 }, { con: 0.03, pow: -0.08, eye: 0.06, spd: 0.06 }, { con: 0.07, pow: 0.05, eye: 0.06, spd: 0 },
    { con: 0.02, pow: 0.14, eye: 0, spd: -0.1 }, { con: 0.01, pow: 0.1, eye: -0.02, spd: -0.06 }, { con: 0, pow: 0, eye: 0, spd: 0 },
    { con: -0.03, pow: -0.04, eye: -0.05, spd: 0.04 }, { con: -0.06, pow: -0.08, eye: -0.08, spd: -0.02 }, { con: -0.1, pow: -0.12, eye: -0.12, spd: -0.05 },
  ];
  function makeLineup(school) {
    const as = VS_LINEUP[school].as || {};
    return ORDER_ROLE.map(r => {
      const b = {};
      for (const k of ['con', 'pow', 'eye', 'spd']) {
        const L = VS_LINEUP[as[k] || school];
        b[k] = Math.round(clamp(L.lv + r[k] + ((L.add && L.add[k]) || 0) + rand(-0.03, 0.03), L.lo, L.hi) * 100) / 100;
      }
      return b;
    });
  }
  let vsLineup = LINEUP;
  const lineup = () => (vs ? vsLineup : LINEUP);
  const P_TYPES = ['ストレート', '剛速球', 'ライジング','カーブ', 'スローカーブ', 'ナックルカーブ', 'スライダー', '縦スライダー', 'スイーパー', 'フォーク', 'スプリット', 'チェンジアップ', 'シュート', 'シンカー', 'カットボール', 'ムービング', 'ナックル', 'イーファス', 'ツーシーム', 'スクリュー'];   // 後から足した球種は最後に並べて、既存の球種のキーを変えない
  const P_SHORT = { 'ナックルカーブ': 'ナックルC', 'スローカーブ': 'スローC', '縦スライダー': '縦スラ', 'チェンジアップ': 'チェンジ', 'カットボール': 'カット', 'スプリット': 'スプリ' };
  // 12番目は JIS キーボードの「^」（US 配列では「=」）、13番目は「¥」（US 配列では「\」）、14番目は「@」（US 配列では「[」）、15番目は「[」（US 配列では「]」）、16番目は「;」、17番目は「:」（US 配列では「'」）、18〜20番目は「,」「.」「/」
  const P_DESC = {
    '剛速球': '最速170km/h。スタミナ消費大で荒れやすい',
    'ライジング': 'ストレートの軌道から手元でホップする',
    'カーブ': '大きく曲がりながら落ちる遅い球',
    'スローカーブ': '山なりの超スロー。球速差でタイミングを外す',
    'ナックルカーブ': '縦に鋭く落ちるカーブ',
    'スライダー': '横に鋭く曲がる',
    '縦スライダー': '斜め下へ落ちるスライダー',
    'スイーパー': '横へ大きく滑るように曲がる',
    'フォーク': 'ストレートの軌道から手元でストンと落ちる',
    'スプリット': '速いまま、ストレートの軌道から小さく鋭く落ちる',
    'チェンジアップ': '腕の振りはそのまま、遅く沈む',
    'シュート': '右打者の内角へ食い込む',
    'シンカー': '内角へ曲がりながら沈む',
    'カットボール': '速くて小さく曲がる',
    'ムービング': 'ストレートの球速で、手元で左右や下へ小さく不規則に動く',
    'ナックル': '揺れて行き先が読めない魔球',
    'イーファス': '高く山なりに放る超スローボール。タイミングを大きく外す',
    'ツーシーム': 'ストレートに近い速さで、内角へ少し食い込みながら沈む',
    'スクリュー': 'カーブと逆向き。内角へ大きく曲がりながら落ちる遅い球',
  };
  // 左投げのときに説明が変わる球種（相手は右打者）
  const P_DESC_L = {
    'シュート': '右打者の外角へ逃げていく',
    'シンカー': '外角へ逃げながら沈む',
    'ツーシーム': 'ストレートに近い速さで、外角へ少し逃げながら沈む',
    'スクリュー': 'カーブと逆向き。外角へ大きく逃げながら落ちる遅い球',
  };
  // 持ち球: ストレート + 試合前に選ぶ5球種
  const ARSENAL_SIZE = 5;
  const ARSENAL_KEY = 'homerun-stadium-arsenal';
  let arsenal = ['カーブ', 'スライダー', 'フォーク', 'チェンジアップ', 'シュート'];
  try {
    const saved = JSON.parse(localStorage.getItem(ARSENAL_KEY));
    if (Array.isArray(saved) && saved.length === ARSENAL_SIZE && saved.every(n => P_DESC[n])) arsenal = saved;
  } catch (e) { /* 保存領域が使えなくても既定の持ち球で遊べる */ }
  // いま投げている投手の持ち球（arsenal は先発の持ち球。投手交代すると curArsenal だけ変わる）
  let curArsenal = arsenal.slice();
  let myPitches = [];
  const P_CODES = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal', 'IntlYen', 'BracketLeft', 'BracketRight', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash'];
  const P_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '^', '¥', '@', '[', ';', ':', ',', '.', '/'];
  // P_VMAX: ストレートの最高球速, P_BRK: 変化量の倍率, P_BEND: 曲がり始めの遅さ（大きいほど手元で鋭く曲がる）
  const P_VMAX = 148, P_BRK = 2.1, P_BEND = 3, INNINGS = 3;
  // 落ちる球の倍率は P_BRK より小さくする（落ち幅が大きすぎると、途中のストレート軌道が上向きになり浮いてから落ちて見える）
  const P_DROP = 1.3;
  const dropK = d => (d < 0 ? P_DROP : P_BRK);
  let mode = 'bat', selDiff = 'normal';
  // 投球練習: ピッチングモードの一種（打者なし・全球種・スタミナ無限）
  let practice = false;
  const prac = { strikes: 0, perfect: 0, best: 0, miss: 0 };   // miss: 狙いからのズレの合計 (m)
  // 試合: CPUと対戦（first: 'bat' なら自分が先攻＝表に打つ、'pitch' なら後攻＝表に投げる）
  let vs = false;
  // トーナメント: 試合の一種（vs も true）。対戦校は抽選の組み合わせで決まり、引き分けなし
  let tourOn = false;
  // line: イニングごとの得点, saved: 攻守それぞれの成績, skip: 最終回裏なし, walkoff: サヨナラ
  const vsm = { innings: 3, first: 'bat', line: { me: [], cpu: [] }, saved: {}, skip: false, walkoff: false };
  const isTop = () => mode === vsm.first;                          // いまが表か
  const sideOf = m => (m === 'bat' ? 'me' : 'cpu');                // その攻守で点を取るのはどちらか
  const topSide = () => sideOf(vsm.first), bottomSide = () => (topSide() === 'me' ? 'cpu' : 'me');
  const SIDE_KEYS = ['runs', 'hits', 'hrs', 'best', 'ks', 'bb', 'pitches', 'batter'];
  const sum = a => a.reduce((s, v) => s + (v || 0), 0);
  const vsTotals = () => ({ me: sum(vsm.line.me), cpu: sum(vsm.line.cpu) });
  // 最終回の裏を終えて試合を終えてよいか（トーナメントは同点なら延長戦へ）
  const decided = t => !tourOn || t.me !== t.cpu;

  // =========================================================
  //  カメラ & 投影
  // =========================================================
  const NEAR = 0.05;
  const BAT_CAM = { pos: [0, 1.45, -3.1], tgt: [0, 0.38, 6.9], fs: 1.35 };
  const PITCH_CAM = { pos: [0, 3.2, 27], tgt: [0, 0.85, 0], fs: 3.6 };
  // 投球前後の定位置カメラ（ピッチングはバックスクリーン側から望遠）
  function homeCam() {
    if (mode !== 'pitch') return BAT_CAM;
    return { pos: PITCH_CAM.pos, tgt: PITCH_CAM.tgt, fs: PITCH_CAM.fs * (W < H ? 1.3 : H < 500 ? 1.6 : 1) };   // 横向きスマホは高さが低いので寄る
  }
  // 縦長画面では横幅基準で少しズームしてゾーンを大きく見せる
  const baseF = () => Math.min(H, W * (W < H ? 1.3 : 0.9));
  const cam = { pos: [0, 30, -20], tgt: [0, 0, 45], fs: 0.85, f: 1, cx: 0, cy: 0, fwd: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] };

  function updateBasis() {
    cam.fwd = norm(sub(cam.tgt, cam.pos));
    cam.right = norm(cross([0, 1, 0], cam.fwd));
    cam.up = cross(cam.fwd, cam.right);
    cam.f = baseF() * cam.fs;
    cam.cx = W / 2; cam.cy = H / 2;
  }
  function toCam(p) {
    const d0 = p[0] - cam.pos[0], d1 = p[1] - cam.pos[1], d2 = p[2] - cam.pos[2];
    const r = cam.right, u = cam.up, f = cam.fwd;
    return [d0 * r[0] + d1 * r[1] + d2 * r[2], d0 * u[0] + d1 * u[1] + d2 * u[2], d0 * f[0] + d1 * f[1] + d2 * f[2]];
  }
  const proj = c => [cam.cx + cam.f * c[0] / c[2], cam.cy - cam.f * c[1] / c[2]];

  function clipNear(cs) {
    const out = [];
    for (let i = 0; i < cs.length; i++) {
      const a = cs[i], b = cs[(i + 1) % cs.length];
      const ain = a[2] > NEAR, bin = b[2] > NEAR;
      if (ain) out.push(a);
      if (ain !== bin) {
        const t = (NEAR - a[2]) / (b[2] - a[2]);
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, NEAR]);
      }
    }
    return out;
  }
  function polyPath(pts) {
    const cs = clipNear(pts.map(toCam));
    if (cs.length < 3) return false;
    ctx.beginPath();
    for (let i = 0; i < cs.length; i++) {
      const s = proj(cs[i]);
      if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]);
    }
    ctx.closePath();
    return true;
  }
  function fillPoly(pts, color) {
    if (polyPath(pts)) { ctx.fillStyle = color; ctx.fill(); }
  }
  // 太さをメートルで指定する3D線分
  function limb(a, b, w, col) {
    let ca = toCam(a), cb = toCam(b);
    if (ca[2] < NEAR && cb[2] < NEAR) return;
    if (ca[2] < NEAR) ca = mix(ca, cb, (NEAR - ca[2]) / (cb[2] - ca[2]));
    else if (cb[2] < NEAR) cb = mix(cb, ca, (NEAR - cb[2]) / (ca[2] - cb[2]));
    const sa = proj(ca), sb = proj(cb);
    ctx.strokeStyle = col;
    ctx.lineWidth = Math.max(1, cam.f * w * 2 / (ca[2] + cb[2]));
    ctx.beginPath(); ctx.moveTo(sa[0], sa[1]); ctx.lineTo(sb[0], sb[1]); ctx.stroke();
  }
  function groundEllipse(x, z, r, style) {
    const c = toCam([x, 0.02, z]);
    if (c[2] < NEAR) return;
    const s = proj(c);
    const fh = norm([cam.fwd[0], 0, cam.fwd[2]]);
    const rh = [fh[2], 0, -fh[0]];
    const cx = toCam([x + rh[0] * r, 0.02, z + rh[2] * r]);
    const cz = toCam([x + fh[0] * r, 0.02, z + fh[2] * r]);
    if (cx[2] < NEAR || cz[2] < NEAR) return;
    const px = proj(cx), pz = proj(cz);
    const rx = Math.max(1, Math.hypot(px[0] - s[0], px[1] - s[1]));
    const ry = Math.max(0.5, Math.abs(pz[1] - s[1]));
    ctx.fillStyle = style;
    ctx.beginPath(); ctx.ellipse(s[0], s[1], rx, ry, 0, 0, PI * 2); ctx.fill();
  }

  // =========================================================
  //  ジオメトリ構築
  // =========================================================
  const GEO = { far: [], lights: [] };
  const farSorted = [];   // GEO.far を奥から並べ替えたもの（描画のたびに並べ直す）
  function circle(cx, cz, r, n = 36) {
    const pts = [];
    for (let i = 0; i < n; i++) { const a = (i / n) * PI * 2; pts.push([cx + Math.cos(a) * r, 0, cz + Math.sin(a) * r]); }
    return pts;
  }
  function lineQuad(a, b, w) {
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
    const px = -dz / l * w / 2, pz = dx / l * w / 2;
    return [[a[0] + px, 0, a[1] + pz], [b[0] + px, 0, b[1] + pz], [b[0] - px, 0, b[1] - pz], [a[0] - px, 0, a[1] - pz]];
  }
  function rectLines(x0, z0, x1, z1, w) {
    return [lineQuad([x0, z0], [x1, z0], w), lineQuad([x1, z0], [x1, z1], w), lineQuad([x1, z1], [x0, z1], w), lineQuad([x0, z1], [x0, z0], w)];
  }
  // k: 明るさ, m: グレーに寄せる割合
  function shade(hex, k, m = 0) {
    const n = parseInt(hex.slice(1), 16);
    const gray = 96;
    const ch = v => Math.round(lerp(v, gray, m) * k);
    const r = ch((n >> 16) & 255), g = ch((n >> 8) & 255), b = ch(n & 255);
    return `rgb(${clamp(r, 0, 255)},${clamp(g, 0, 255)},${clamp(b, 0, 255)})`;
  }

  function buildField() {
    const F = field;
    GEO.far = [];
    farSorted.length = 0;
    const STEP = 2 * DEG;
    const N = Math.round(2 * PI / STEP);

    GEO.outline = [];
    const outer = [], inner = [];
    for (let i = 0; i <= N; i++) {
      const th = -PI + i * STEP, R = wallR(th);
      if (i < N) GEO.outline.push(polar(th, R, 0));
      outer.push(polar(th, R, 0));
      inner.push(polar(th, Math.max(R - 4.5, 6), 0));
    }
    GEO.track = outer.concat(inner.reverse());

    // 芝の刈り込み模様
    GEO.stripes = [];
    for (let k = 0; k < 10; k++) {
      const r1 = 30 + k * 10, r2 = r1 + 5, o = [], n = [];
      for (let th = -FAIR; th <= FAIR + 1e-6; th += STEP) {
        const lim = wallR(th) - 4.5;
        o.push(polar(th, Math.min(r2, lim), 0));
        n.push(polar(th, Math.min(r1, lim), 0));
      }
      GEO.stripes.push(o.concat(n.reverse()));
    }

    // 内野の土
    const dirt = [[2.6, 0, -1.2]];
    for (let a = 76; a >= -76; a -= 2) { const t = a * DEG; dirt.push([29 * Math.sin(t), 0, 18.44 + 29 * Math.cos(t)]); }
    dirt.push([-2.6, 0, -1.2]);
    GEO.dirt = dirt;
    GEO.infieldGrass = [[0, 0, 1.8], [17.6, 0, 19.4], [0, 0, 37.0], [-17.6, 0, 19.4]];
    GEO.homeDirt = circle(0, 0, 4.0, 40);
    // 人工芝は塁のまわりだけ土
    GEO.baseDirt = F.turf ? [1, 2, 3].map(i => circle(BASES[i][0], BASES[i][2], 2.2, 24)) : [];
    GEO.mound = circle(0, 18.44, 2.74, 32);
    GEO.rubber = [[-0.3, 0, 18.3], [0.3, 0, 18.3], [0.3, 0, 18.46], [-0.3, 0, 18.46]];
    GEO.plate = [[-0.215, 0, 0.215], [0.215, 0, 0.215], [0.215, 0, 0], [0, 0, -0.215], [-0.215, 0, 0]];
    GEO.bases = [1, 2, 3].map(i => { const c = BASES[i], h = 0.27; return [[c[0], 0, c[2] + h], [c[0] + h, 0, c[2]], [c[0], 0, c[2] - h], [c[0] - h, 0, c[2]]]; });

    // ライン
    const L = [];
    const fl = wallR(FAIR);
    L.push(lineQuad([0, 0], [fl * Math.sin(FAIR), fl * Math.cos(FAIR)], 0.12));
    L.push(lineQuad([0, 0], [-fl * Math.sin(FAIR), fl * Math.cos(FAIR)], 0.12));
    L.push(...rectLines(-1.55, -0.9, -0.35, 0.9, 0.07));
    L.push(...rectLines(0.35, -0.9, 1.55, 0.9, 0.07));
    GEO.lines = L;

    // 外野フェンス・スタンド
    const crowd = ['#b85450', '#d8d4cc', '#46619c', '#c9a24a', '#6f5687', '#3d7d6c', '#9099a8', '#c87444', '#5a6273', '#d9b99a', '#a03838', '#2f4a7a'];
    let seed = 12345;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const S = F.slope, DEP = F.depth, ROWS = 6, RW = DEP / ROWS;
    const topY = th => standH(th) + DEP * S;   // スタンド（土手）の一番上の高さ
    for (let i = 0; i < N; i++) {
      const t1 = -PI + i * STEP, t2 = t1 + STEP, tm = t1 + STEP / 2;
      const R1 = wallR(t1), R2 = wallR(t2), h = standH(tm), wh = wallH(tm), fair = Math.abs(tm) <= FAIR;
      const brick = F.left && fair && tm <= LEFT_WALL;
      GEO.far.push({ pts: [polar(t1, R1, 0), polar(t2, R2, 0), polar(t2, R2, wh), polar(t1, R1, wh)],
        color: brick ? (i % 2 ? '#7d3526' : '#74301f') : fair ? F.fence : F.foulFence, top: fair ? F.fenceTop : null });
      const aisle = !F.bank && i % 12 === 0;
      for (let k = 0; k < ROWS; k++) {
        const ra = k * RW, rb = ra + RW;
        const col = F.bank ? shade(k % 2 ? '#5d9a48' : '#57923f', 0.9 + 0.1 * rnd() - k * 0.02)   // 芝の土手
          : shade(aisle ? '#8d8f96' : crowd[Math.floor(rnd() * crowd.length)], 0.85 + 0.2 * rnd() - k * 0.03, 0.4);
        GEO.far.push({ pts: [polar(t1, R1 + ra, h + ra * S), polar(t2, R2 + ra, h + ra * S), polar(t2, R2 + rb, h + rb * S), polar(t1, R1 + rb, h + rb * S)], color: col, seam: true });
      }
      if (F.bank) continue;
      const yb = h + DEP * S;
      GEO.far.push({ pts: [polar(t1, R1 + DEP, yb), polar(t2, R2 + DEP, yb), polar(t2, R2 + DEP, yb + 5), polar(t1, R1 + DEP, yb + 5)], color: '#39404d', seam: true });
    }
    if (F.bank) {
      // 土手の上の並木（幹と、ホームに向いた丸い葉）
      for (let a = -132; a <= 132; a += 8) {
        const th = (a + (rnd() - 0.5) * 4) * DEG, r = wallR(th) + DEP + 3, y = topY(th), s = 2.6 + rnd() * 1.6;
        const tan = [Math.cos(th), 0, -Math.sin(th)], c = polar(th, r, y + 3 + s);
        GEO.far.push({ pole: true, a: polar(th, r, y), b: polar(th, r, y + 3 + s * 0.5), color: '#5b4330' });
        GEO.far.push({ pts: Array.from({ length: 8 }, (_, k) => { const q = k / 8 * PI * 2; return add(c, add(mul(tan, Math.cos(q) * s), [0, Math.sin(q) * s * 0.9, 0])); }),
          color: shade(rnd() < 0.5 ? '#2f6b34' : '#3a7a3c', 0.9 + 0.15 * rnd()) });
      }
    } else {
      // バックスクリーン
      const rS = wallR(0) + DEP + 1.5, y0 = topY(0) - 1;
      GEO.far.push({ pts: [polar(-11 * DEG, rS, y0 - 2), polar(11 * DEG, rS, y0 - 2), polar(11 * DEG, rS, y0 + 20), polar(-11 * DEG, rS, y0 + 20)], color: '#1e232b' });
      GEO.far.push({ pts: [polar(-9.5 * DEG, rS - 0.6, y0 + 1), polar(9.5 * DEG, rS - 0.6, y0 + 1), polar(9.5 * DEG, rS - 0.6, y0 + 17), polar(-9.5 * DEG, rS - 0.6, y0 + 17)], color: '#123826' });
    }
    if (F.roof) {
      // ドームの屋根: スタンドの上の縁から中心の頂上へ、明暗の帯を交互に並べる
      const RINGS = 5, APEX = 70, AS = 10 * DEG;
      for (let th = -PI; th < PI - 1e-6; th += AS) {
        const th2 = th + AS;
        for (let k = 0; k < RINGS; k++) {
          const ring = (j, t) => { const u = j / RINGS, R0 = wallR(t) + DEP, y0 = topY(t) + 5; return polar(t, R0 * (1 - u), lerp(y0, APEX, Math.sin(u * PI / 2))); };
          const lit = (Math.round(th / AS) + k) % 2;
          GEO.far.push({ pts: [ring(k, th), ring(k, th2), ring(k + 1, th2), ring(k + 1, th)], color: shade(lit ? '#d4d8de' : '#c3c8cf', 0.78 + k * 0.05), seam: true });
        }
      }
    }
    // ポール
    for (const s of [-1, 1]) {
      const th = s * FAIR, r = wallR(th) + 0.3;
      GEO.far.push({ pole: true, a: polar(th, r, 0), b: polar(th, r, Math.max(wallH(th * 0.99) + 6, F.bank ? 10 : 22)), color: '#f5d000' });
    }
    // ナイターの照明塔: スタンドの一番後ろに立てる（角度は真上から見た向き。0 がセンター）
    GEO.lights = F.noNight ? [] : [-75, -42, -14, 14, 42, 75].map(a => {
      const th = a * DEG, r = wallR(th) + DEP + 2, y0 = topY(th) + 4;
      return { base: polar(th, r, y0), top: polar(th, r, y0 + 20) };
    });
    for (const q of GEO.far) {
      if (q.pole) { q.c = mix(q.a, q.b, 0.5); continue; }
      q.c = mul(q.pts.reduce((s, p) => add(s, p), [0, 0, 0]), 1 / q.pts.length);
    }
  }
  buildField();

  // =========================================================
  //  サウンド (Web Audio)
  // =========================================================
  let AC = null, NOISE = null, MASTER = null;
  // 音のオン・オフ（保存しておく）。オフの間は新しい音を作らず、鳴っている途中の音（歓声の余韻など）も MASTER で消す
  const SOUND_KEY = 'homerun-stadium-sound';
  let soundOn = true;
  try { soundOn = localStorage.getItem(SOUND_KEY) !== 'off'; } catch (e) { /* 保存領域が使えなければオン */ }
  function setSound(on) {
    soundOn = on;
    try { localStorage.setItem(SOUND_KEY, on ? 'on' : 'off'); } catch (e) { /* 保存できなくても続行 */ }
    if (MASTER) MASTER.gain.setValueAtTime(on ? 1 : 0, AC.currentTime);
    document.querySelectorAll('.sound-btn').forEach(b => {
      b.textContent = on ? '🔊 音 ON' : '🔇 音 OFF';
      b.setAttribute('aria-pressed', on);
      b.classList.toggle('off', !on);
    });
  }
  function ac() {
    if (!soundOn && !AC) return null;   // 一度も鳴らしていなければ AudioContext も作らない
    if (!AC) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      AC = new C();
      MASTER = AC.createGain();
      MASTER.connect(AC.destination);
      const len = AC.sampleRate * 2;
      NOISE = AC.createBuffer(1, len, AC.sampleRate);
      const d = NOISE.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (AC.state === 'suspended') AC.resume();
    return AC;
  }
  function noise(o) {
    if (!soundOn) return;
    const a = ac(); if (!a) return;
    const t = a.currentTime + (o.delay || 0);
    const src = a.createBufferSource(); src.buffer = NOISE; src.loop = true;
    const flt = a.createBiquadFilter(); flt.type = o.type || 'bandpass';
    flt.frequency.setValueAtTime(o.f || 1000, t);
    if (o.f2) flt.frequency.exponentialRampToValueAtTime(o.f2, t + o.dur);
    flt.Q.value = o.q || 1;
    const g = a.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.gain || 0.5, t + (o.at || 0.003));
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    src.connect(flt); flt.connect(g); g.connect(MASTER);
    src.start(t, Math.random()); src.stop(t + o.dur + 0.05);
  }
  function tone(o) {
    if (!soundOn) return;
    const a = ac(); if (!a) return;
    const t = a.currentTime + (o.delay || 0);
    const os = a.createOscillator(); os.type = o.type || 'sine';
    os.frequency.setValueAtTime(o.f, t);
    if (o.f2) os.frequency.exponentialRampToValueAtTime(o.f2, t + o.dur);
    const g = a.createGain();
    g.gain.setValueAtTime(o.gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    os.connect(g); g.connect(MASTER);
    os.start(t); os.stop(t + o.dur + 0.02);
  }
  const sfx = {
    bat(q) { noise({ f: 2400, q: 0.7, dur: 0.18, gain: 0.35 + 0.5 * q }); noise({ f: 900, q: 1.4, dur: 0.09, gain: 0.4 }); tone({ f: 1500, f2: 450, dur: 0.07, gain: 0.15 + 0.25 * q, type: 'triangle' }); },
    swing() { noise({ f: 300, f2: 1600, q: 1.2, dur: 0.22, gain: 0.16, at: 0.08 }); },
    // バント: 当てるだけの軽く詰まった音
    bunt() { noise({ f: 1200, q: 1.2, dur: 0.07, gain: 0.35 }); tone({ f: 700, f2: 300, dur: 0.05, gain: 0.12, type: 'triangle' }); },
    mitt() { noise({ type: 'lowpass', f: 700, dur: 0.1, gain: 0.8 }); tone({ f: 160, f2: 70, dur: 0.08, gain: 0.35 }); },
    // 剛速球: 空気を裂く音と重い捕球音
    // lv: 速さの段階（1 剛速球 〜 4 190km/h 以上）。速いほど鋭く大きく、長く裂ける
    heat(lv = 1) {
      const k = lv - 1;
      noise({ f: 1800 + k * 400, f2: 5000 + k * 1500, q: 2, dur: 0.3 + k * 0.08, gain: 0.22 + k * 0.07, at: 0.04 });
      if (lv >= 3) tone({ f: 2400 + k * 400, f2: 600, dur: 0.25, gain: 0.05 * k, type: 'sawtooth' });
    },
    bigMitt() { noise({ type: 'lowpass', f: 1200, dur: 0.14, gain: 1.0 }); tone({ f: 120, f2: 45, dur: 0.16, gain: 0.6 }); },
    glove() { noise({ type: 'lowpass', f: 900, dur: 0.07, gain: 0.35 }); },
    hbp() { noise({ type: 'lowpass', f: 450, dur: 0.12, gain: 0.9 }); tone({ f: 220, f2: 90, dur: 0.1, gain: 0.4 }); },
    cheer(d) { noise({ f: 1100, q: 0.6, dur: d, gain: 0.3, at: 0.3 }); noise({ f: 2400, q: 0.7, dur: d * 0.9, gain: 0.12, at: 0.4 }); noise({ f: 500, q: 0.5, dur: d, gain: 0.18, at: 0.5 }); },
    ooh() { noise({ f: 650, q: 0.8, dur: 1.2, gain: 0.14, at: 0.25 }); },
    // 得点: 明るいファンファーレと歓声
    score() {
      [784, 988, 1175, 1568].forEach((f, i) => tone({ f, dur: i === 3 ? 0.5 : 0.18, gain: 0.16, type: 'triangle', delay: i * 0.09 }));
      tone({ f: 392, dur: 0.6, gain: 0.08, type: 'square', delay: 0.27 });
      sfx.cheer(1.8);
    },
    // 失点: 下がっていく音とため息
    lose() {
      [523, 415, 330].forEach((f, i) => tone({ f, dur: 0.28, gain: 0.12, type: 'sawtooth', delay: i * 0.16 }));
      sfx.ooh();
    },
    // ギアチェンジ: エンジンが唸りを上げる音と、空気を裂く音・重い衝撃
    gear() {
      tone({ f: 70, f2: 520, dur: 0.7, gain: 0.16, type: 'sawtooth' });
      tone({ f: 105, f2: 780, dur: 0.7, gain: 0.08, type: 'square' });
      noise({ f: 1800, f2: 6000, q: 2, dur: 0.5, gain: 0.25, at: 0.05, delay: 0.55 });
      noise({ type: 'lowpass', f: 900, dur: 0.3, gain: 1.0, delay: 0.7 });
      tone({ f: 110, f2: 40, dur: 0.4, gain: 0.6, delay: 0.7 });
      sfx.cheer(1.6);
    },
    // アウト: good はアウトを取った側（ピッチング）、last は3アウト目
    out(good, last) {
      const fs = good ? [660, 990] : [330, 220];
      if (last) fs.push(good ? 1320 : 165);
      fs.forEach((f, i) => tone({ f, dur: 0.22, gain: good ? 0.14 : 0.18, type: good ? 'triangle' : 'square', delay: i * 0.14 }));
      if (good && last) sfx.cheer(1.2);
    },
  };

  // =========================================================
  //  ゲーム状態
  // =========================================================
  const game = { state: 'title', st: 0, betweenDur: 1, outs: 0, balls: 0, strikes: 0, runs: 0, hits: 0, hrs: 0, best: 0, inning: 1, ks: 0, bb: 0, pitches: 0, batter: 0 };
  let runners = [];           // {b:塁位置(0..4), target, speed, delay, out, batter}
  let pitch = null, play = null;
  let ballPos = null, ballTrail = [];
  let swingStart = -1, swingCY = 0.8, batterVisible = true;
  let paused = false, pauseAt = 0, pauseOff = 0;
  const clock = () => (paused ? pauseAt : performance.now()) - pauseOff;   // 一時停止中は止まるゲーム内時計
  let lastCross = null;
  let flash = 0;
  const particles = [];
  const cursor = { x: 0, y: 0.78 };
  let mouse = null;
  const keys = {};
  let catcherMitt = [0, 0.75, -0.9];
  let selPitch = P_TYPES[0], stamina = 100, meter = null;
  const cpuMem = { kmh: 146, last: '' };   // 打者が覚えている直近の球速・球種
  // バッティング時の相手投手が左投げか（イニングごとに決め直す）
  const LEFTY_RATE = 0.35;
  let oppLefty = false;
  // 相手投手の投げ方（オーバー・サイド・アンダー）
  //   rel: リリース位置 (x は右投手基準, y は高さ), sp: 球速の倍率, bx/by: 横・縦の変化量の倍率, rate: 出現率
  const ARM_STYLES = {
    over:  { name: '',             rel: [-0.4, 1.85],  sp: 1,    bx: 1,    by: 1,    rate: 0.65 },
    side:  { name: 'サイドスロー',   rel: [-0.9, 1.25],  sp: 0.97, bx: 1.3,  by: 0.8,  rate: 0.22 },
    under: { name: 'アンダースロー', rel: [-0.55, 0.55], sp: 0.9,  bx: 1.15, by: 0.65, rate: 0.13 },
  };
  let oppArm = 'over';
  // 自分が投げるときのフォーム（タイトルで選び、保存しておく）
  const ARM_KEY = 'homerun-stadium-arm';
  const ARM_DESC = {
    over:  '標準のフォーム。球速が出て、縦の変化が大きい',
    side:  '横から投げる。横の変化が大きくなるが、縦の変化と球速は少し落ちる',
    under: '下から浮き上がる軌道。球速は落ちるが、低いリリースから横に曲がる球で打者を惑わせる',
  };
  let myArm = 'over';
  try { const a = localStorage.getItem(ARM_KEY); if (ARM_STYLES[a]) myArm = a; } catch (e) { /* 保存領域が使えなければオーバー */ }
  const armKey = () => (mode === 'bat' ? oppArm : myArm);
  const armStyle = () => ARM_STYLES[armKey()];
  // 左右・投げ方が変わったら true を返す
  const rollLefty = () => {
    const was = (oppLefty ? 'L' : 'R') + oppArm;
    oppLefty = Math.random() < LEFTY_RATE;
    let r = Math.random();
    oppArm = 'over';
    for (const k in ARM_STYLES) { r -= ARM_STYLES[k].rate; if (r < 0) { oppArm = k; break; } }
    return was !== (oppLefty ? 'L' : 'R') + oppArm;
  };
  const handLbl = () => (oppLefty ? '左' : '右') + (ARM_STYLES[oppArm].name ? 'の' + ARM_STYLES[oppArm].name : '投手');
  // ピッチング時の自分の利き腕（タイトルで選び、保存しておく）
  const HAND_KEY = 'homerun-stadium-hand';
  let myLefty = false;
  try { myLefty = localStorage.getItem(HAND_KEY) === 'L'; } catch (e) { /* 保存領域が使えなければ右投げ */ }
  // タイトルで選んだ先発投手の腕・フォーム（myLefty / myArm はいま投げている投手。投手交代で変わる）
  let prefLefty = myLefty, prefArm = myArm;
  const pitcherLbl = (lefty, arm) => (lefty ? '左' : '右') + (ARM_STYLES[arm].name ? 'の' + ARM_STYLES[arm].name : 'のオーバースロー');
  // 投手交代: 1試合でブルペンから送り出せる人数
  const RELIEVERS = 3;
  let relievers = RELIEVERS;
  // いま投げている投手が左投げか
  const isLefty = () => (mode === 'pitch' ? myLefty : oppLefty);

  const SWING_LEAD = 0.12;    // スイング開始からミートまでの時間
  const HIT_LEAD = 0.05;      // 打撃判定で使うボタンからミートまでの時間（体感に合わせて短め）
  const WINDUP = 1.25;
  const REL = [-0.4, 1.85, 18.3 - 0.85];

  const FIELD_DEF = [
    { id: 'P',  x: 0,     z: 18.3,  sp: 5.5, re: 0.42, reach: 0.95 },
    { id: 'C',  x: 0,     z: -1.15, sp: 5.0, re: 0.5,  reach: 1.0, air: true },
    { id: '1B', x: 20.0,  z: 25.5,  sp: 6.6, re: 0.25, reach: 1.1, inf: true },
    { id: '2B', x: 9.5,   z: 35.5,  sp: 6.6, re: 0.25, reach: 1.1, inf: true },
    { id: 'SS', x: -9.5,  z: 35.5,  sp: 6.6, re: 0.25, reach: 1.1, inf: true },
    { id: '3B', x: -20.0, z: 25.5,  sp: 6.6, re: 0.25, reach: 1.1, inf: true },
    { id: 'LF', x: -52,   z: 74,    sp: 7.6, re: 0.35, reach: 1.2, of: true },
    { id: 'CF', x: 0,     z: 93,    sp: 7.6, re: 0.35, reach: 1.2, of: true },
    { id: 'RF', x: 52,    z: 74,    sp: 7.6, re: 0.35, reach: 1.2, of: true },
  ];
  const fielders = FIELD_DEF.map(d => ({ ...d, hx: d.x, hz: d.z, face: Math.atan2(-d.x, -d.z), moving: false, phase: 0, hasBall: false }));
  function resetFielders(snap) {
    for (const f of fielders) {
      if (snap) { f.x = f.hx; f.z = f.hz; }
      f.moving = false; f.hasBall = false;
      f.face = Math.atan2(-f.hx, -f.hz);
    }
  }

  // =========================================================
  //  HUD
  // =========================================================
  let msgTimer = 0;
  function showMsg(main, sub, cls, dur = 1.6) {
    // ピッチングでは打たれる＝悪い、アウト＝良い
    if (mode === 'pitch') cls = { good: 'bad', bad: 'good', hr: 'bad' }[cls] || cls;
    const m = $('msg');
    $('msgMain').textContent = main;
    $('msgSub').textContent = sub || '';
    m.className = '';
    void m.offsetWidth;
    m.className = 'show ' + (cls || '');
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => { m.className = ''; }, dur * 1000);
  }
  const setSub = t => { $('msgSub').textContent = t; };
  function dots(id, n, max) {
    $(id).innerHTML = Array.from({ length: max }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('');
  }
  const grade = v => (v >= 1.26 ? 'SS' : v >= 1.15 ? 'S' : v >= 1.07 ? 'A' : v >= 1.0 ? 'B' : v >= 0.93 ? 'C' : v >= 0.86 ? 'D' : 'E');
  const inningLbl = () => game.inning + '回' + (vs ? (isTop() ? '表' : '裏') : '');
  // 球種ボタンと、右上の投手交代・申告敬遠は、狙いを決めている間だけ押せる
  function lockPitchUI(on) {
    $('pitchSel').classList.toggle('lock', on);
    $('pitchCmds').classList.toggle('lock', on);
  }
  function updateHUD() {
    $('runs').textContent = game.runs;
    dots('ballDots', game.balls, 3);
    dots('strikeDots', game.strikes, 2);
    dots('outDots', game.outs, 2);
    for (let b = 1; b <= 3; b++) $('base' + b).classList.toggle('on', runners.some(r => !r.out && Math.round(r.b) === b));
    if (practice) {
      $('runs').textContent = game.pitches;
      const rate = game.pitches ? Math.round(prac.strikes / game.pitches * 100) + '%' : '-';
      $('stats').innerHTML = `ストライク率 <b>${rate}</b> PERFECT <b>${prac.perfect}</b> 最速 <b>${prac.best ? prac.best + 'km/h' : '-'}</b>`;
    } else if (mode === 'pitch') {
      $('stats').innerHTML = `<b>${inningLbl()}</b> <b>${game.ks}K</b> 被安打 <b>${game.hits}</b> 球数 <b>${game.pitches}</b>`;
      const n = game.batter % lineup().length, b = lineup()[n];
      $('batterInfo').innerHTML = `${n + 1}番打者　ミート <b>${grade(b.con)}</b> パワー <b>${grade(b.pow)}</b> 走力 <b>${grade(b.spd)}</b>`;
      const bar = $('staBar');
      bar.style.width = stamina + '%';
      bar.style.background = stamina > 50 ? '#5fe07a' : stamina > 25 ? '#ffd84a' : '#ff5a5a';
      $('reliefLeft').textContent = relievers;
      $('reliefBtn').disabled = relievers <= 0;
      $('reliefBtn').classList.toggle('warn', relievers > 0 && stamina <= 25);   // バテてきたら交代をうながす
    } else {
      $('stats').innerHTML = `${vs ? `<b>${inningLbl()}</b> ` : ''}<b>${handLbl()}</b>${gearOn() && gear ? ` <b class="gearTag">GEAR${gear}</b>` : ''} 安打 <b>${game.hits}</b> 本塁打 <b>${game.hrs}</b> 最長 <b>${game.best ? Math.round(game.best) + 'm' : '-'}</b>`;
    }
    if (vs) { const t = vsTotals(); $('runs').textContent = `${t.me}-${t.cpu}`; }
    $('stealBtn').disabled = !stealSign && !stealRunner();
    $('weather').textContent = practice ? weather.lbl : `${weather.fieldLbl}　${weather.lbl}`;
    $('weather').title = [weather.field.desc, weather.sub].filter(Boolean).join('\n');
  }
  // =========================================================
  //  得点・アウトの演出（画面中央の帯テロップ・スコアボードの光・効果音）
  // =========================================================
  let bannerTimer = 0;
  const burst = { n: 0, t: 0 };   // 続けて入った得点の数（ホームランなどでまとめて表示）
  function banner(main, sub, cls, dur) {
    const b = $('banner');
    $('bnMain').textContent = main;
    $('bnSub').textContent = sub || '';
    b.className = '';
    void b.offsetWidth;
    b.className = 'show ' + cls;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => { b.className = ''; }, dur * 1000);
  }
  // CSS アニメーションをかけ直す
  function pulse(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
  function runFx() {
    if (practice) return;
    const good = mode === 'bat', now = performance.now();
    burst.n = now - burst.t < 1500 ? burst.n + 1 : 1;
    burst.t = now;
    const t = vs && vsTotals();
    const sub = vs ? `自分 ${t.me} - ${t.cpu} CPU` : good ? `${game.runs}点目` : `${game.runs}失点`;
    banner(good ? (burst.n > 1 ? `${burst.n}点追加!` : '得点!') : (burst.n > 1 ? `${burst.n}失点` : '失点'), sub, good ? 'score' : 'lose', 2);
    pulse($('board'), good ? 'fx-gold' : 'fx-red');
    pulse($('runs'), 'fx-bump');
    const plus = $('runsPlus');
    plus.textContent = '+' + burst.n;
    plus.classList.toggle('lose', !good);
    pulse(plus, 'fx-float');
    // 同時に何点も入るときは音を重ねない
    if (burst.n === 1) { if (good) { sfx.score(); confetti(70); } else sfx.lose(); }
  }
  function outFx() {
    if (practice) return;
    const o = game.outs, good = mode === 'pitch', last = o >= 3;
    let sub = '';
    if (last) {
      const t = vs && vsTotals();
      const end = !vs ? mode === 'bat' || game.inning >= INNINGS
        : !isTop() ? game.inning >= vsm.innings && decided(t) : game.inning >= vsm.innings && t[bottomSide()] > t[topSide()];
      const extra = vs && !isTop() && game.inning >= vsm.innings && !decided(t);
      sub = end ? 'ゲームセット' : extra ? '延長戦へ' : vs ? 'チェンジ' : `${game.inning + 1}回へ`;
    }
    banner(last ? 'スリーアウト' : `${Math.min(o, 3)}アウト`, sub, good ? 'out-good' : 'out', last ? 2.4 : 1.5);
    pulse($('board'), good ? 'fx-blue' : 'fx-red');
    pulse($('outDots'), 'fx-shake');
    sfx.out(good, last);
  }

  function setLive(text) {
    const el = $('live');
    if (text) { el.textContent = text; el.classList.add('show'); } else el.classList.remove('show');
  }

  // =========================================================
  //  天候（試合ごとにランダムで決まる。投球練習はいつも晴れ）
  // =========================================================
  //   wind: 風 [x, z] (m/s。+z がセンター方向、+x がライト方向)。打球の空気抵抗を風との相対速度で計算する
  //   rain: ボールが滑って両チームの投手の制球が乱れ、守備のエラーが増え、ゴロが転がりにくい
  //   heat: 猛暑で自分の投手のスタミナの減りが早い
  const WEATHERS = [
    { id: 'sunny', w: 4,   icon: '☀', name: '晴れ' },
    { id: 'tail',  w: 1.5, icon: '🌬', name: '追い風' },
    { id: 'head',  w: 1.5, icon: '🌬', name: '向かい風' },
    { id: 'cross', w: 1.2, icon: '🌬', name: '横風' },
    { id: 'rain',  w: 1.2, icon: '☔', name: '雨', rain: true },
    { id: 'heat',  w: 1,   icon: '🔥', name: '猛暑', heat: true },
  ];
  const RAIN_CTL = 1.35, RAIN_ERR = 0.03, HEAT_COST = 1.3;
  //   night: ナイター（見た目だけ。夜空に照明が灯る）。天候とは別に抽選し、どの天候とも組み合わさる
  const NIGHT_RATE = 0.3;
  const INDOOR = { id: 'indoor', icon: '🏠', name: '屋内' };   // ドームの中（風・雨・暑さなし）
  const makeWeather = (def, wind = [0, 0], night = false, fld = FIELDS[0]) => {
    const ms = Math.round(Math.hypot(wind[0], wind[1]));
    const fieldLbl = `${fld.icon} ${fld.name}`;
    // 矢印は打席から見た向き（↑ センター方向・↓ ホーム方向・→ ライト方向・← レフト方向）
    const arrow = wind[1] > 0 ? '↑' : wind[1] < 0 ? '↓' : wind[0] > 0 ? '→' : wind[0] < 0 ? '←' : '';
    const sub = ms ? `${wind[1] > 0 ? 'センター方向' : wind[1] < 0 ? 'ホーム方向' : wind[0] > 0 ? 'ライト方向' : 'レフト方向'}へ ${ms}m の風。${wind[1] > 0 ? '打球がよく伸びる' : wind[1] < 0 ? '打球が押し戻される' : '打球が流される'}`
      : def.rain ? 'ボールが滑って制球が乱れ、エラーも増える。ゴロは転がりにくい'
      : def.heat ? '投手のスタミナの減りが早い' : '';
    return { ...def, wind, ms, arrow, sub, night, field: fld, fieldLbl, lbl: night && def.id === 'sunny' ? '🌙 ナイター'   // 晴れの夜は太陽を出さない
      : `${night ? '🌙 ナイター　' : ''}${def.icon} ${def.name}${ms ? ` ${arrow}${ms}m` : ''}` };
  };
  let weather = makeWeather(WEATHERS[0]);
  let nextWeather = null;   // 持ち球を選ぶ画面で先に決めて見せておく、次の試合の天候と球場
  const pickW = list => {
    let r = Math.random() * list.reduce((s, w) => s + w.w, 0);
    for (const w of list) { r -= w.w; if (r <= 0) return w; }
    return list[0];
  };
  // 球場を決めてから、その球場に合わせて天候を決める（ドームは屋内、河川敷は風が強くナイターなし）
  function rollWeather() {
    if (practice) return makeWeather(WEATHERS[0]);
    const fld = !tourOn && FIELDS.find(f => f.id === selField) || pickW(FIELDS);   // トーナメントはいつもランダム
    if (fld.roof) return makeWeather(INDOOR, [0, 0], false, fld);
    const def = pickW(WEATHERS);
    const ms = Math.round(rand(3, 7) * fld.windK);
    const wind = def.id === 'tail' ? [0, ms] : def.id === 'head' ? [0, -ms] : def.id === 'cross' ? [Math.random() < 0.5 ? ms : -ms, 0] : [0, 0];
    return makeWeather(def, wind, !fld.noNight && Math.random() < NIGHT_RATE, fld);
  }
  // 球場を切り替えて、地面・フェンス・スタンドを作り直す
  function setField(f) {
    if (field === f) return;
    field = f;
    buildField();
  }

  // =========================================================
  //  投球
  // =========================================================
  function inZone(x, y) {
    return x >= ZONE.x0 - BALL_R && x <= ZONE.x1 + BALL_R && y >= ZONE.y0 - BALL_R && y <= ZONE.y1 + BALL_R;
  }
  function makePitch() {
    const total = D.types.reduce((s, n) => s + PITCHES[n].w, 0);
    let r = Math.random() * total, name = D.types[0];
    for (const n of D.types) { r -= PITCHES[n].w; if (r <= 0) { name = n; break; } }
    const def = PITCHES[name];
    const A = armStyle();
    const kmh = rand(D.vmin, D.vmax) * def.sp * A.sp;
    let tx, ty;
    if (D.edge && Math.random() < D.edge) [tx, ty] = edgeTarget();
    else if (Math.random() < 0.6) { tx = rand(-0.2, 0.2); ty = rand(0.52, 1.04); }
    else if (Math.random() < 0.04) { tx = rand(-1.0, -0.82); ty = rand(0.5, 1.4); }   // すっぽ抜けて打者の体へ
    else { do { tx = rand(-0.5, 0.5); ty = rand(0.25, 1.35); } while (inZone(tx, ty)); }
    if (weather.rain) { tx += gauss() * 0.06; ty += gauss() * 0.06; }   // 雨でボールが滑る
    if (def.knuckle) return knucklePitch(name, kmh, [tx, ty, 0], D.brk);
    if (def.moving) return buildPitch(name, kmh, [tx, ty, 0], movingBrk(def.by, D.brk), MOVING_BEND);
    const brk = [def.bx * A.bx * D.brk * rand(0.8, 1.15), vBreak(def, A) * D.brk * rand(0.8, 1.15), 0];
    return buildPitch(name, kmh, [tx, ty, 0], brk, 2, (def.drop || 0) * D.brk * rand(0.8, 1.15));
  }
  // ストライクゾーンの際（四辺の枠線ぎりぎり）を狙う。枠線から内側 7cm〜外側 4cm の帯のどこか
  function edgeTarget() {
    const d = rand(-0.07, 0.04);   // 枠線からのずれ（負: ゾーンの内側）
    const x = rand(ZONE.x0, ZONE.x1), y = rand(ZONE.y0, ZONE.y1);
    switch (Math.floor(Math.random() * 4)) {
      case 0: return [ZONE.x0 - d, y];   // 左
      case 1: return [ZONE.x1 + d, y];   // 右
      case 2: return [x, ZONE.y0 - d];   // 低め
      default: return [x, ZONE.y1 + d];  // 高め
    }
  }
  // ナックル: 行き先が少しぶれ、途中で揺れる。k: 揺れの大きさの倍率
  function knucklePitch(name, kmh, tgt, k) {
    const brk = [rand(-0.18, 0.18), rand(-0.25, 0.05), 0];
    const p = buildPitch(name, kmh, add(tgt, brk), brk);
    p.wob = { ax: rand(0.04, 0.08) * k * (Math.random() < 0.5 ? -1 : 1), ay: rand(0.03, 0.06) * k, f: rand(2, 3.5) * PI * 2, ph: rand(0, PI * 2) };
    return p;
  }
  // ムービングの変化: 向き（シュート・カット・沈む方向のどれか寄り）と大きさを毎回ランダムに。手元で急に効く
  const MOVING_BEND = 4;
  function movingBrk(by, k) {
    const a = rand(-PI, 0);   // 左右〜下方向（浮き上がりはしない）
    const m = rand(0.07, 0.15) * k;
    return [Math.cos(a) * m, by * k + Math.sin(a) * m, 0];
  }
  // tgt: 本塁上を通過する位置, brk: 変化量（右投手基準）, bend: 変化の効き始め（s^bend で曲がる）, drop: 手元での落ち幅
  // 左投手はリリース位置と横の変化を左右反転する（本塁上の通過位置 tgt は変わらない）
  function buildPitch(name, kmh, tgt, brk, bend = 2, drop = 0) {
    const hand = isLefty() ? -1 : 1;
    brk = [brk[0] * hand, brk[1], brk[2]];
    const aim = sub(tgt, brk);
    aim[1] -= drop;
    const rel = armStyle().rel;
    return { name, kmh: Math.round(kmh), rel: [rel[0] * hand, rel[1], REL[2]], aim, brk, bend, drop, arc: PITCHES[name].arc || 0, T: REL[2] / (kmh / 3.6), sEnd: 1 + 0.95 / REL[2], t0: 0, t: 0, crossed: false, swung: false, swingT: 0, cross: null, inZone: false, cpu: null, wob: null };
  }
  function pitchPos(p, s) {
    const k = Math.pow(s, p.bend);
    const pos = [
      p.rel[0] + (p.aim[0] - p.rel[0]) * s + p.brk[0] * k,
      p.rel[1] + (p.aim[1] - p.rel[1]) * s + p.brk[1] * k + p.drop * Math.pow(s, DROP_BEND) + p.arc * 4 * s * (1 - s),
      p.rel[2] + (p.aim[2] - p.rel[2]) * s,
    ];
    if (p.wob) {
      // ナックルの揺れ（リリース直後と本塁上では 0）
      const w = p.wob, k = 4 * s * (1 - s);
      pos[0] += w.ax * k * Math.sin(w.f * s + w.ph);
      pos[1] += w.ay * k * Math.sin(w.f * 1.3 * s + w.ph * 0.7);
    }
    return pos;
  }
  // 速さの演出の段階: 0 ふつう / 1 剛速球 / 2 170km/h〜 / 3 180km/h〜 / 4 190km/h〜（プロのギアチェンジなど）
  function speedFx(p) {
    return p.kmh >= 190 ? 4 : p.kmh >= 180 ? 3 : p.kmh >= 170 ? 2 : PITCHES[p.name].heat ? 1 : 0;
  }
  // 段階ごとの残像の長さ・太さ・色・濃さ、集中線の本数
  const FX = [
    { len: 6,  w: 1.6, rgb: '255,255,255', a: 0.45, lines: 0 },
    { len: 14, w: 2.2, rgb: '140,215,255', a: 0.8,  lines: 0 },
    { len: 18, w: 2.7, rgb: '110,235,255', a: 0.9,  lines: 12 },   // 青白く光る
    { len: 23, w: 3.2, rgb: '255,190,70',  a: 0.95, lines: 26 },   // 炎のような橙
    { len: 30, w: 3.8, rgb: '255,80,210',  a: 1,    lines: 48 },   // 紫がかった閃光
  ];
  function releasePitch(now, p) {
    pitch = p || makePitch();
    pitch.fx = speedFx(pitch);
    if (pitch.fx >= 2) sfx.heat(pitch.fx);
    pitch.t0 = now;
    pitch.hbpS = hbpS(pitch);
    if (mode === 'bat' && !practice) pitch.steal = mySteal();   // 盗塁のサインが出ていれば投球と同時にスタート
    ballPos = pitch.rel.slice();
    ballTrail = [];
    game.state = 'pitch'; game.st = 0;
    $('pitchName').textContent = pitch.name;
    $('pitchSpeed').textContent = pitch.kmh + ' km/h';
    $('pSpeed').innerHTML = `${pitch.name} <b>${pitch.kmh}</b> km/h`;
    $('pitchInfo').classList.add('show');
  }

  function swing() {
    if (game.state !== 'pitch' || pitch.swung) return;
    // バントの構え中は、スイングの操作で「バットを引く」（見送り）
    if (bunt) { if (!pitch.contact && !pitch.pulled) { pitch.pulled = true; setLive('引いた'); } return; }
    const now = clock();
    pitch.swung = true;
    pitch.swingT = (now - pitch.t0) / 1000;
    swingStart = now;
    swingCY = cursor.y;
    sfx.swing();
    // ボールが打撃面を通過した後の振り遅れでも、許容幅の内なら当てる
    if (pitch.contact) tryHit(pitch.contact, hitEarly());
  }
  // 打者の位置（自分の打撃時だけ立ち位置を反映）
  const myStance = () => mode === 'bat' && !practice;
  const bX = () => BATTER_X + (myStance() ? stance.x : 0);
  const bZ = () => (myStance() ? stance.z : 0);
  // 打撃面: 前に立つほど早く（変化しきる前に）、後ろに立つほど遅く（ボールを長く見て）打つ
  const hitS = () => 1 - bZ() / REL[2];
  const hitEarly = () => pitch.T * hitS() - (pitch.swingT + HIT_LEAD);
  // タイミングガイド（打ち頃に打撃の枠が光る）のオン・オフ。保存しておく
  const TIMING_KEY = 'homerun-stadium-timing';
  let timingAid = true;
  try { timingAid = localStorage.getItem(TIMING_KEY) !== 'off'; } catch (e) { /* 保存領域が使えなければオン */ }
  function setTimingAid(on) {
    timingAid = on;
    try { localStorage.setItem(TIMING_KEY, on ? 'on' : 'off'); } catch (e) { /* 保存できなくても続行 */ }
    const b = $('timingBtn');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
    $('timingState').textContent = on ? 'ON' : 'OFF';
  }
  function moveStance(dx, dz) {
    if (!myStance() || !['between', 'windup'].includes(game.state)) return;
    stance.x = clamp(Math.round((stance.x + dx) * 100) / 100, -STANCE_X, STANCE_X);
    stance.z = clamp(Math.round((stance.z + dz) * 100) / 100, -STANCE_Z, STANCE_Z);
    if (dx === 0 && dz === 0) stance.x = stance.z = 0;
    try { localStorage.setItem(STANCE_KEY, JSON.stringify(stance)); } catch (e) { /* 保存できなくても続行 */ }
    updateStanceLabel();
  }
  function updateStanceLabel() {
    const cm = v => Math.round(Math.abs(v) * 100) + 'cm';
    const fz = stance.z > 0 ? '前 ' + cm(stance.z) : stance.z < 0 ? '後ろ ' + cm(stance.z) : '前後 標準';
    const fx = stance.x > 0 ? 'ベース寄り ' + cm(stance.x) : stance.x < 0 ? '離れて ' + cm(stance.x) : '左右 標準';
    $('stanceLbl').textContent = `${fz} ／ ${fx}`;
  }

  // =========================================================
  //  ピッチングモード
  // =========================================================
  const RING0 = 0.45, RING_HIT = 0.06;   // 縮むリングの初期半径・的の半径 (m)
  const ringR = st => RING0 * (1 - (st - 0.1) / 1.05);

  function selectPitch(name) {
    selPitch = name;
    document.querySelectorAll('#pitchBtns button').forEach(b => b.classList.toggle('sel', b.dataset.p === name));
    // キーで選んだ球種が枠の外（スクロールで隠れている所）にあれば、見える位置までスクロールする
    const box = $('pitchBtns'), b = box.querySelector('button.sel');
    if (!b || !box.clientHeight) return;
    if (b.offsetTop < box.scrollTop) box.scrollTop = b.offsetTop - 3;
    else if (b.offsetTop + b.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = b.offsetTop + b.offsetHeight - box.clientHeight + 3;
    updatePitchBar();
  }
  // 球種ボタンの自前スクロールバー（ブラウザのものはスマホなどで勝手に消えるため）。スクロールできるときは常に表示する
  function updatePitchBar() {
    const box = $('pitchBtns'), wrap = $('pitchBox'), bar = $('pitchBar');
    const can = box.clientHeight > 0 && box.scrollHeight > box.clientHeight + 1;
    wrap.classList.toggle('scrollable', can);
    if (!can) return;
    const th = bar.clientHeight, h = Math.max(20, th * box.clientHeight / box.scrollHeight);
    const top = (th - h) * box.scrollTop / (box.scrollHeight - box.clientHeight);
    bar.firstChild.style.height = h + 'px';
    bar.firstChild.style.transform = `translateY(${top}px)`;
  }
  {
    const box = $('pitchBtns'), bar = $('pitchBar');
    box.addEventListener('scroll', updatePitchBar, { passive: true });
    window.addEventListener('resize', updatePitchBar);
    // 画面に出た・ボタンが入れ替わった・枠の大きさが変わったときにも描き直す
    if (window.ResizeObserver) new ResizeObserver(updatePitchBar).observe(box);
    if (window.MutationObserver) new MutationObserver(updatePitchBar).observe(box, { childList: true });
    // つまみのドラッグ・溝のタップ: 指の位置につまみの中心が来るようにスクロールする
    let dragId = null;
    const scrollTo = e => {
      const r = bar.getBoundingClientRect(), h = bar.firstChild.offsetHeight;
      const k = clamp((e.clientY - r.top - h / 2) / Math.max(1, r.height - h), 0, 1);
      box.scrollTop = k * (box.scrollHeight - box.clientHeight);
    };
    bar.addEventListener('pointerdown', e => { dragId = e.pointerId; bar.setPointerCapture(e.pointerId); scrollTo(e); e.preventDefault(); e.stopPropagation(); });
    bar.addEventListener('pointermove', e => { if (e.pointerId === dragId) scrollTo(e); });
    const end = e => { if (e.pointerId === dragId) dragId = null; };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
  }
  function idealPitch(name) {
    const def = PITCHES[name], A = armStyle();
    return buildPitch(name, P_VMAX * def.sp * A.sp, [cursor.x, cursor.y, 0], [def.bx * P_BRK * A.bx, vBreak(def, A) * P_BRK, 0], P_BEND, (def.drop || 0) * dropK(def.drop));
  }
  function makePlayerPitch() {
    const def = PITCHES[selPitch], acc = meter.acc, sta = stamina / 100, A = armStyle();
    const sd = (0.025 + (1 - acc) * 0.17 + (1 - sta) * 0.06) * (def.ctl || 1) * (weather.rain ? RAIN_CTL : 1);
    const tgt = [cursor.x + gauss() * sd, cursor.y + gauss() * sd, 0];
    const kmh = P_VMAX * def.sp * A.sp * (0.94 + 0.06 * acc) * (0.92 + 0.08 * sta) * rand(0.985, 1.01);
    if (def.knuckle) return knucklePitch(selPitch, kmh, tgt, P_BRK);   // 投げた本人にも行き先が読めない
    if (def.moving) {
      // 狙った位置からどちらへずれるかは投げた本人にも読めない
      const brk = movingBrk(def.by, P_BRK);
      const want = [def.bx * P_BRK, def.by * P_BRK, 0];
      return buildPitch(selPitch, kmh, add(tgt, sub(brk, want)), brk, MOVING_BEND);
    }
    return buildPitch(selPitch, kmh, tgt, [def.bx * P_BRK * A.bx * rand(0.9, 1.1), vBreak(def, A) * P_BRK * rand(0.9, 1.1), 0], P_BEND, (def.drop || 0) * dropK(def.drop) * rand(0.9, 1.1));
  }

  // CPU打者: 見えたコースと予想タイミングからスイングを決める
  function planBatter(p) {
    const b = lineup()[game.batter % lineup().length];
    const def = PITCHES[p.name];
    const cross = pitchPos(p, 1);
    // 遅い球ほど変化を見極めやすく、同じ球種が続くと慣れる
    const read = clamp(D.read * b.con + (1 - def.sp) * 1.2 + (def.rd || 0) + (p.name === cpuMem.last ? 0.12 : 0), 0, 0.95);
    // 見た目の変化量を増やしても打者の騙されやすさは変えない（変化量 1.5 倍のときの 0.45 が基準）
    const mis = (1 - read) * 0.45 * 1.5 / P_BRK;
    // 真ん中から離れるほど芯で捉えにくい
    const loc = Math.min(1.5, Math.hypot(cross[0] / 0.3, (cross[1] - 0.78) / 0.4));
    const sd = 0.022 + 0.07 * loc;
    // 落ち幅も倍率で割り戻して、P_DROP を変えても騙されやすさが変わらないようにする
    const misD = mis * P_BRK / dropK(p.drop);
    const perc = [cross[0] - p.brk[0] * mis + gauss() * sd, cross[1] - p.brk[1] * mis - p.drop * misD + gauss() * sd];
    const two = game.strikes >= 2, wait = game.balls === 3 && !two;
    let ps;
    if (inZone(perc[0], perc[1])) ps = two ? 0.92 : wait ? 0.55 : game.balls + game.strikes === 0 ? 0.6 : 0.75;
    else {
      const dx = Math.max(ZONE.x0 - perc[0], 0, perc[0] - ZONE.x1), dy = Math.max(ZONE.y0 - perc[1], 0, perc[1] - ZONE.y1);
      ps = 0.42 * Math.exp(-Math.hypot(dx, dy) / 0.09) * (two ? 1.5 : 1) * (wait ? 0.5 : 1) / b.eye;
    }
    const Tavg = REL[2] / (cpuMem.kmh / 3.6);
    const Texp = lerp(Tavg, p.T, clamp(D.adapt * b.con, 0, 0.95)) + gauss() * (0.018 + Math.max(0, p.kmh - 120) * 0.0004);
    // 体に向かってくる球は振らずによける
    return { swing: p.hbpS == null && Math.random() < ps, perc, Texp, early: p.T - Texp, bat: { x: perc[0], y: perc[1], rx: D.rx * b.con, ry: D.ry * b.con, win: D.win, pow: b.pow * (D.pow || 1) } };
  }
  function cpuSwing(now) {
    pitch.swung = true;
    swingStart = now;
    swingCY = pitch.cpu.perc[1];
    sfx.swing();
  }

  function throwPitch() {
    game.state = 'windup'; game.st = 0;
    meter = { acc: null, grade: '' };
    lockPitchUI(true);
  }
  function lockMeter(auto) {
    if (!meter || meter.acc !== null || game.st < 0.1) return;
    meter.acc = auto ? 0 : clamp(1 - Math.abs(ringR(game.st) - RING_HIT) / 0.16, 0, 1);
    meter.grade = meter.acc > 0.85 ? 'PERFECT' : meter.acc > 0.55 ? 'GOOD' : 'BAD';
    setLive(meter.grade);
  }
  function releasePlayerPitch(now) {
    if (meter.acc === null) lockMeter(true);
    releasePitch(now, makePlayerPitch());
    const def = PITCHES[pitch.name];
    if (def.heat && pitch.fx < 2) sfx.heat(1);   // 170km/h 以上は releasePitch で鳴らしている
    game.pitches++;
    if (practice) { updateHUD(); return; }
    pitch.cpu = planBatter(pitch);
    pitch.steal = startSteal();
    if (pitch.steal) pitch.cpu.swing = false;   // 走者が走った球は打者は見送って援護する
    cpuMem.kmh = lerp(cpuMem.kmh, pitch.kmh, 0.5);
    cpuMem.last = pitch.name;
    stamina = Math.max(0, stamina - (def.cost || (def.sp < 0.9 ? 1.9 : 1.4)) * (weather.heat ? HEAT_COST : 1));
    updateHUD();
  }
  // =========================================================
  //  盗塁（試合で自分が投げるとき、対戦校の steal があれば時々走ってくる）
  // =========================================================
  //   一塁→二塁が中心。二塁→三塁は少なめ。2ストライクからは走らない
  //   試みる確率: steal × 走力^4（俊足ほどよく走る）。成功率は走力・球速・球種で決まる
  const STEAL_SPEED = 0.3;
  // 盗塁できる走者: 一塁（二塁が空いている）→ なければ二塁（三塁が空いている）。塁に着いている走者だけ
  function stealRunner() {
    const on = b => runners.find(r => !r.out && r.target === b);
    const r = on(1) && !on(2) ? on(1) : on(2) && !on(3) ? on(2) : null;
    return r && r.b === r.target ? r : null;
  }
  function beginSteal(r) {
    const from = r.b;
    r.target = from + 1; r.speed = STEAL_SPEED; r.delay = 0;
    return { r, from };
  }
  function startSteal() {
    if (!vs || !D.steal || game.strikes >= 2) return null;
    const r = stealRunner();
    if (!r) return null;
    const rate = D.steal * Math.pow(r.spd || 1, 4) * (r.b === 2 ? 0.35 : 1);
    if (Math.random() >= rate) return null;
    return beginSteal(r);
  }
  // 捕球した時点で判定する。アウトなら true
  //   自分の走者（盗塁のサイン）は相手の捕手の肩（arm）と投手のクイック（hold）でも変わる
  function resolveSteal(sl) {
    const def = PITCHES[pitch.name];
    const base = 0.6 + ((sl.r.spd || 1) - 1) * 1.6 + (def.sp < 0.9 ? 0.1 : 0) - (pitch.kmh - 140) * 0.004 - (sl.from === 2 ? 0.08 : 0);
    const p = clamp(base + (sl.mine ? 0.08 - ((D.arm || 1) - 1) * 0.8 + ((D.hold || 1) - 1) * 0.3 : 0), sl.mine ? 0.2 : 0.25, 0.92);
    if (Math.random() < p) return false;
    sl.r.out = true;
    game.outs++;
    return true;
  }
  // ---- 盗塁のサイン（自分が打つとき）。次の1球で走者がスタートする ----
  let stealSign = false;
  const canSteal = () => mode === 'bat' && !practice && ['between', 'windup'].includes(game.state) && !!stealRunner();
  function setStealSign(on) {
    if (on && !canSteal()) return;
    stealSign = on;
    const b = $('stealBtn');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
    $('stealState').textContent = on ? 'ON' : 'OFF';
  }
  // 相手投手が投げた瞬間にサインどおり走らせる
  function mySteal() {
    if (!stealSign) return null;
    setStealSign(false);
    const r = stealRunner();
    if (!r) return null;
    showMsg('スタート！', `${r.b}塁走者が${r.b + 1}塁へ`, 'neutral', 0.9);
    return { ...beginSteal(r), mine: true };
  }
  // 盗塁の走者が走っている球を打ったとき（エンドラン）: 打球の判定は元の塁から行い、
  // ヒット・ゴロで先の塁へ進むなら、走っていた分だけ先の位置から走り出す（フライのときは元の塁へ戻る）
  function stealContact(plan) {
    const sl = pitch.steal;
    if (!sl) return plan();
    const r = sl.r, run = r.b - sl.from;
    r.b = r.target = sl.from;
    pitch.steal = null;
    const pl = plan();
    if (pl.kind !== 'flyout' && r.target > sl.from) { r.b = Math.min(r.target, sl.from + run); r.delay = 0; }
    return pl;
  }
  function startAim() {
    startWindup();
    game.state = 'aim';
    meter = null;
    setLive('');
    lockPitchUI(false);
  }
  function nextInning() {
    game.inning++; game.outs = 0; game.balls = game.strikes = 0;
    runners = []; setStealSign(false);
    stamina = Math.min(100, stamina + 8);
    const sub = mode === 'bat' && rollLefty() ? handLbl() + 'に交代' : '';
    updateHUD();
    showMsg(game.inning + '回', sub, 'neutral', 1.4);
    toBetween(1.6);
  }
  const startNext = () => (mode === 'pitch' ? startAim() : startWindup());

  // 試合: 攻守交代（成績・打順は攻守ごとに持ち越す）
  const pickSide = () => Object.fromEntries(SIDE_KEYS.map(k => [k, game[k]]));
  const SIDE0 = Object.fromEntries(SIDE_KEYS.map(k => [k, 0]));
  function switchSide(next) {
    vsm.saved[mode] = pickSide();
    mode = next;
    Object.assign(game, vsm.saved[mode] || SIDE0);
    D = diffFor(mode);
    game.outs = game.balls = game.strikes = 0;
    runners = []; pitch = null; play = null; ballPos = null; ballTrail = []; lastCross = null; meter = null;
    setBunt(false); setStealSign(false);
    $('pitchInfo').classList.remove('show');
    if (mode === 'pitch' && game.inning > 1) stamina = Math.min(100, stamina + 8);
    startHalf();
  }
  function startHalf() {
    const side = vsm.line[mode === 'bat' ? 'me' : 'cpu'];
    side[game.inning - 1] = side[game.inning - 1] || 0;
    cursor.x = 0; cursor.y = 0.78;
    lockPitchUI(true);
    $('pSpeed').textContent = '';
    resetFielders(true);
    const change = mode === 'bat' && pitcherDue(game.inning);
    if (change) changePitcher(game.inning <= 1);
    opp.inn = 0;
    // トーナメントの延長戦はタイブレーク: 無死一・二塁から始める（走者は前の打順の2人。自分の打線の走力は標準）
    const tb = tourOn && game.inning > vsm.innings;
    if (tb) {
      const L = lineup(), n = L.length;
      const spd = k => (mode === 'pitch' ? rankSpd(L[((game.batter - k) % n + n) % n].spd) * (D.spd || 1) : 1);
      runners = [2, 1].map(b => ({ b, target: b, speed: 0.27, delay: 0, out: false, batter: false, spd: spd(b) }));
    }
    applyModeUI();
    updateHUD();
    const sub = (tb ? 'タイブレーク　無死一・二塁から'
      : mode !== 'bat' ? '守備' : change && game.inning > 1 ? '投手交代　' + handLbl() : '攻撃　相手は' + handLbl())
      + (game.inning === 1 && isTop() ? `　${weather.fieldLbl}　${weather.lbl}` : '');   // 試合の最初に球場と天候を知らせる
    showMsg(inningLbl(), sub, 'neutral', tb ? 2 : 1.6);
    toBetween(tb ? 2.2 : 1.8);
  }
  // =========================================================
  //  試合の相手投手の交代（回と失点で決める）
  // =========================================================
  // 先発の目安はイニング数の半分強（9回→5回、7回→4回、5回→3回）。3イニング以下の試合は毎回交代
  //   先発: 無失点なら +2回、1失点なら +1回長く投げる。3失点で1回早く、4失点以上なら次の回の頭で降板
  //   リリーフ: 2回まで。2失点以上したら次の回の頭で降板
  //   回の途中でも、その回3失点か、先発6失点・リリーフ3失点で KO（新しい打者を迎える前に交代）
  const starterInn = n => (n <= 3 ? 1 : Math.round(n * 0.55));
  const opp = { from: 1, runs: 0, inn: 0, starter: true };   // 今の相手投手: 登板した回, 失点, この回の失点, 先発か
  function pitcherDue(inn) {
    const n = vsm.innings;
    if (inn <= 1 || n <= 3) return true;
    const went = inn - opp.from;   // 投げ終えたイニング数
    if (opp.starter) {
      if (opp.runs >= 4) return true;
      const limit = starterInn(n) + (opp.runs === 0 ? 2 : opp.runs === 1 ? 1 : opp.runs >= 3 ? -1 : 0);
      return inn > limit;
    }
    return went >= 2 || opp.runs >= 2;
  }
  function changePitcher(starter = false) {
    rollLefty();
    Object.assign(opp, { from: game.inning, runs: 0, inn: 0, starter });
  }
  // 回の途中の KO。交代したら true
  function koCheck() {
    if (!vs || mode !== 'bat' || game.outs >= 3 || game.balls || game.strikes) return false;
    if (opp.inn < 3 && opp.runs < (opp.starter ? 6 : 3)) return false;
    changePitcher();
    updateHUD();
    showMsg('投手交代', handLbl() + 'がマウンドへ', 'neutral', 1.8);
    sfx.ooh();
    toBetween(2);
    return true;
  }
  // 点を取られたプロ投手のギアチェンジ（次の投球の前に演出）。演出したら true
  function gearCheck() {
    if (!gearDue || mode !== 'bat') return false;
    gearDue = false;
    gear = Math.min(GEAR.max, gear + 1);
    D = diffFor(mode);
    $('grMeter').innerHTML = Array.from({ length: GEAR.max }, (_, i) => `<i class="${i < gear ? 'on' : ''}${i === gear - 1 ? ' new' : ''}"></i>`).join('');
    $('grSub').textContent = `GEAR ${gear}　最速 ${D.vmax} km/h`;
    pulse($('gear'), 'show');
    $('pSpeed').textContent = '';
    sfx.gear();
    updateHUD();
    toBetween(2.6);
    return true;
  }
  function endHalf() {
    const t = vsTotals();
    const other = mode === 'bat' ? 'pitch' : 'bat';
    if (isTop()) {
      // 最終回の表を終えて後攻がリードしていれば裏は行わない
      if (game.inning >= vsm.innings && t[bottomSide()] > t[topSide()]) { vsm.skip = true; gameOver(); return; }
      switchSide(other);
    } else {
      if (game.inning >= vsm.innings && decided(t)) { gameOver(); return; }
      game.inning++;
      switchSide(other);
    }
  }
  function renderLine() {
    // 延長戦があればその回まで並べる
    const L = vsm.line, n = Math.max(vsm.innings, L.me.length, L.cpu.length);
    const cell = (side, i) => {
      const v = L[side][i];
      if (side === bottomSide() && i === n - 1) { if (vsm.skip) return 'X'; if (vsm.walkoff) return v + 'x'; }
      return v == null ? '' : v;
    };
    const cols = f => Array.from({ length: n }, (_, i) => f(i)).join('');
    const NAME = { me: '自分', cpu: SCHOOLS[selSchool].name };
    const row = side => `<tr><th>${NAME[side]}</th>${cols(i => `<td>${cell(side, i)}</td>`)}<td class="tot">${sum(L[side])}</td></tr>`;
    // 先攻を上の段に
    $('ovLine').innerHTML = `<table><tr><th></th>${cols(i => `<th>${i + 1}</th>`)}<th>計</th></tr>${row(topSide())}${row(bottomSide())}</table>`;
  }

  function endPitch() {
    if (!pitch.hbp) { if (pitch.fx >= 1) sfx.bigMitt(); else sfx.mitt(); }
    setLive('');
    lastCross = { p: pitch.cross, strike: pitch.swung || pitch.inZone };
    if (practice) { practicePitchResult(); return; }
    let walk = false;
    if (pitch.hbp) {
      walk = true;
      showMsg('デッドボール', '', 'good');
    } else if (pitch.swung) {
      game.strikes++;
      if (game.strikes >= 3) showMsg('三振', mode === 'pitch' ? `空振り ${game.ks + 1}K` : '空振り', 'bad'); else showMsg('空振り', '', 'strike', 1.1);
    } else if (pitch.inZone) {
      game.strikes++;
      if (game.strikes >= 3) showMsg('見逃し三振', mode === 'pitch' ? `${game.ks + 1}K` : '', 'bad'); else showMsg('ストライク', '', 'strike', 1.1);
    } else {
      game.balls++;
      if (game.balls >= 4) { walk = true; showMsg('フォアボール', '', 'good'); } else showMsg('ボール', '', 'neutral', 1.1);
    }
    const k3 = game.strikes >= 3;
    if (k3) { game.outs++; game.ks++; game.batter++; game.balls = game.strikes = 0; }
    // 盗塁の判定（フォアボールなら成功扱い、デッドボールはボールデッドで元の塁へ戻る）
    const sl = pitch.steal;
    let stealOut = false;
    if (sl && pitch.hbp) { sl.r.b = sl.r.target = sl.from; }
    else if (sl && !walk && game.outs < 3) {
      stealOut = resolveSteal(sl);
      const was = $('msgMain').textContent;
      if (stealOut) showMsg('盗塁死', was, 'bad');
      else showMsg('盗塁成功', `${was}　${sl.from + 1}塁へ`, 'good');
    }
    if (walk) forceWalk();
    updateHUD();
    if (k3 || stealOut) outFx();
    if (k3 || walk) setBunt(false);
    const dur = walk ? 2.6 : (k3 || stealOut) && game.outs >= 3 ? 2.2 : sl && !pitch.hbp ? 1.8 : 1.2;
    // 走っている走者が次の投球までに塁に着くように速さを合わせる
    if (sl && !pitch.hbp) sl.r.speed = Math.max(STEAL_SPEED, (sl.r.target - sl.r.b) / (dur * 0.85) / (sl.r.spd || 1));
    toBetween(dur);
  }

  // 四死球・申告敬遠: 打者を一塁へ。詰まっている走者だけ押し出す
  function forceWalk() {
    const spd = batterSpd();   // 打順を進める前に四死球の打者の走力を取る
    game.bb++; game.batter++;  // bb: 四死球の数
    game.balls = game.strikes = 0;
    const sorted = runners.filter(r => !r.out).sort((a, b) => a.b - b.b);
    let need = 1;
    for (const r of sorted) { if (r.b === need) { r.target = r.b + 1; r.speed = 0.35; r.delay = 0; need++; } else break; }
    runners.push({ b: 0, target: 1, speed: 0.35, delay: 0, out: false, batter: false, spd });
    batterVisible = false;
  }
  // 申告敬遠（自分が投げるとき、狙いを決めている間だけ）: 投げずに打者を一塁へ歩かせる。球数・スタミナは使わない
  function intentionalWalk() {
    if (practice || mode !== 'pitch' || game.state !== 'aim' || paused) return;
    lockPitchUI(true);
    meter = null;
    forceWalk();
    showMsg('申告敬遠', '打者は一塁へ', 'neutral', 1.6);
    updateHUD();
    toBetween(2.6);
  }
  // パス（自分が打つとき、投球の前だけ）: 打席を飛ばしてアウトにする
  function passBat() {
    if (practice || mode !== 'bat' || paused || game.outs >= 3 || !['between', 'windup'].includes(game.state)) return;
    pitch = null; ballPos = null; ballTrail = [];
    game.outs++; game.batter++;
    game.balls = game.strikes = 0;
    setBunt(false);
    showMsg('パス', 'アウト', 'bad', 1.3);
    updateHUD();
    outFx();
    toBetween(game.outs >= 3 ? 2.6 : 1.4);
  }

  // デッドボール: 打者の体を太さのある線分（カプセル）の集まりで表し、投球の軌道が実際に触れるかを調べる
  // 形は drawBatter / drawPerson の構えた姿勢と同じ（ローカル座標 → ワールド: 打者は本塁の方を向く）
  // 腕・バットは含めない（振っていればストライク、構えた腕に当たる球はほぼ体にも当たる）
  function batterBody() {
    const W = l => [bX() + l[2], l[1], bZ() - l[0]];
    const C = (a, b, w) => ({ a: W(a), b: W(b), r: w / 2 });
    const hipL = [-0.11, 0.88, -0.05], hipR = [0.11, 0.88, -0.05];
    const knL = [-0.255, 0.47, 0.13], knR = [0.245, 0.47, 0.105];
    const chest = [0, 1.155, -0.0335], sh = [0, 1.38, -0.02], head = [-0.04, 1.58, 0.02];
    return [
      C(hipL, knL, 0.14), C(hipR, knR, 0.14),                        // もも
      C(knL, [-0.4, 0, 0.05], 0.11), C(knR, [0.38, 0, 0], 0.11),     // すね
      C([-0.06, 0.88, -0.05], [0.06, 0.88, -0.05], 0.17),            // 腰
      C([0, 0.98, -0.05], chest, 0.28), C(chest, sh, 0.32),          // 胴体
      C([-0.19, 1.34, -0.02], [0.19, 1.34, -0.02], 0.12),            // 肩
      C(head, head, 0.23),                                           // 頭
    ];
  }
  function segDist(p, a, b) {
    const ab = sub(b, a), t = clamp(dot(sub(p, a), ab) / (dot(ab, ab) || 1), 0, 1);
    const q = add(a, mul(ab, t));
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  }
  // 投球が打者の体に触れる位置の s（最初に触れた所）。触れなければ null
  function hbpS(p) {
    if (practice) return null;
    const body = batterBody();
    const zs = REL[2];
    const step = 0.02 / zs;   // 2cm 刻み
    for (let s = Math.max(0, 1 - (bZ() + 0.7) / zs); s <= p.sEnd; s += step) {
      const b = pitchPos(p, s);
      for (const c of body) if (segDist(b, c.a, c.b) <= c.r + BALL_R) return s;
    }
    return null;
  }
  function startHBP() {
    pitch.hbp = true;
    if (!pitch.cross) pitch.cross = pitchPos(pitch, 1);
    sfx.hbp();
    flash = 0.35;
    ballPos = pitchPos(pitch, pitch.hbpS);
    ballTrail = [];
    // 体に当たって跳ね返る
    pitch.vel = [rand(0.8, 1.6), rand(1.0, 2.0), rand(2.0, 3.5)];
    lastCross = { p: pitch.cross, strike: false };
    game.state = 'hbp'; game.st = 0;
  }

  // 投球練習: カウントは進めず、球速と狙いからのズレを見せる（狙いのカーソルは投球中は動かない）
  function practicePitchResult() {
    const miss = Math.hypot(pitch.cross[0] - cursor.x, pitch.cross[1] - cursor.y);
    if (pitch.inZone) prac.strikes++;
    if (meter.grade === 'PERFECT') prac.perfect++;
    prac.best = Math.max(prac.best, pitch.kmh);
    prac.miss += miss;
    showMsg(pitch.inZone ? 'ストライク' : 'ボール', `${pitch.kmh} km/h ／ 狙いから ${Math.round(miss * 100)} cm`, pitch.inZone ? 'strike' : 'neutral', 1.1);
    updateHUD();
    toBetween(1.0);
  }
  function quitPractice() {
    if (!practice || game.state === 'title' || game.state === 'over') return;
    gameOver();
  }

  function toBetween(dur) {
    game.state = 'between'; game.st = 0; game.betweenDur = dur;
  }

  // =========================================================
  //  打球
  // =========================================================
  // プレイヤーのミート範囲の内側（ry に対する倍率）。HR_R: ホームランの円の半径, HIT_SQ: ヒットの四角の半分の幅
  const HR_R = 0.32, HIT_SQ = 0.8;
  // 打撃の四角の向き（a: 長い辺の傾き。+ は右上がり）。R キーか右上のボタンで切り替え、保存しておく
  const ROTS = [{ a: 0, lbl: '横' }, { a: 45, lbl: '／' }, { a: 90, lbl: '縦' }, { a: -45, lbl: '＼' }];
  const ROT_KEY = 'homerun-stadium-rot';
  let rotI = 0;
  try { const r = +localStorage.getItem(ROT_KEY); if (ROTS[r]) rotI = r; } catch (e) { /* 保存領域が使えなければ横 */ }
  const batRot = () => ROTS[rotI].a * DEG;
  function setRot(i) {
    rotI = (i + ROTS.length) % ROTS.length;
    try { localStorage.setItem(ROT_KEY, rotI); } catch (e) { /* 保存できなくても続行 */ }
    $('rotState').textContent = ROTS[rotI].lbl;
  }
  // カーソルからのずれ (dx, dy) を、回した四角の向きの座標 (長い辺の方向, 短い辺の方向) に直す
  const toBox = (dx, dy, a) => { const c = Math.cos(a), s = Math.sin(a); return [dx * c + dy * s, -dx * s + dy * c]; };
  // 回した四角の4つの角（ゾーン平面上）
  function boxPts(cx, cy, hw, hh, a) {
    const c = Math.cos(a), s = Math.sin(a);
    return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([u, v]) => [cx + u * c - v * s, cy + u * s + v * c, 0]);
  }
  // bat: ミートの中心・範囲とパワー（省略時はプレイヤーのカーソル）
  // rect: ミート範囲を四角にする（プレイヤー。rot だけ回す）。CPU打者は楕円のまま
  function tryHit(cp, early, bat = { x: cursor.x, y: cursor.y, rx: D.rx, ry: D.ry, win: D.win, pow: 1, rect: true, rot: batRot() }) {
    if (Math.abs(early) > bat.win) return false;
    const launch = (ev, la, spray) => {
      const L = la * DEG, S = spray * DEG;
      return [ev * Math.cos(L) * Math.sin(S), ev * Math.sin(L), ev * Math.cos(L) * Math.cos(S)];
    };
    const spray0 = -(early / bat.win) * 52;
    let v0 = null, la = 0, spray = 0, q = 0;
    if (bat.rect) {
      // プレイヤー: ボールが円に触れたらホームラン、内側の四角に触れたらヒットになる打球を選ぶ
      const dx = cp[0] - bat.x, dy = cp[1] - bat.y, [u, v] = toBox(dx, dy, bat.rot);
      const want = Math.hypot(dx, dy) <= bat.ry * HR_R + BALL_R ? 'hr'
        : Math.max(Math.abs(u), Math.abs(v)) <= bat.ry * HIT_SQ + BALL_R ? 'hit' : '';
      if (want) {
        for (let i = 0; i < 40 && !v0; i++) {
          // 引っ張り・流しの向きはタイミングのまま（試すたびに少しずつ中央寄りにして確実にフェアへ）
          const sp = clamp(spray0 * (1 - i / 50), -38, 38) + rand(-6, 6);
          const l = want === 'hr' ? rand(22, 34) : rand(-4, 20) + i * 0.1;
          const e = want === 'hr' ? rand(47, 56) + i * 0.2 : rand(32, 44);
          const v = launch(e, l, sp);
          if (predictPlay(simulate(cp, v)) === want) { v0 = v; la = l; spray = sp; q = want === 'hr' ? 1 : 0.8; }
        }
      }
    }
    if (!v0) {
      const sx = bat.rect ? BALL_R : 0;   // プレイヤーの四角はボールが触れていれば当たる
      const dx = cp[0] - bat.x, dy = cp[1] - bat.y;
      const [u, v] = bat.rect ? toBox(dx, dy, bat.rot || 0) : [dx, dy];
      const ex = u / (bat.rx + sx), ey = v / (bat.ry + sx);
      const e = bat.rect ? Math.max(Math.abs(ex), Math.abs(ey)) : Math.hypot(ex, ey);
      if (e > 1) return false;
      const qt = 1 - Math.abs(early) / bat.win;
      q = (1 - Math.pow(e, 1.7)) * (0.5 + 0.5 * Math.pow(qt, 0.6));
      let ev = (19 + 33 * q) * lerp(1, bat.pow, 0.6);
      // 打球の角度は四角の向きによらず、ボールとカーソルの上下のずれで決める（縦・斜めで長く伸びた先は大きく上がる・叩きつける）
      const lift = bat.rect ? clamp(dy / (bat.ry + sx), -1.3, 1.3) : ey;
      la = 13 + lift * 50 + rand(-4, 4);
      spray = spray0 + rand(-3, 3);
      if (e > 0.82 && Math.random() < 0.6) { // バットの芯を外したファウル
        spray = (Math.random() < 0.5 ? -1 : 1) * rand(95, 165);
        la = rand(15, 65);
        ev = rand(16, 26);
      }
      la = clamp(la, -40, 75);
      v0 = launch(ev, la, spray);
    }
    play = stealContact(() => planPlay(cp.slice(), v0, la, spray * DEG));
    sfx.bat(q);
    flash = 0.6 + q * 0.4;
    ballPos = cp.slice();
    ballTrail = [];
    game.state = 'hitstop'; game.st = 0;
    return true;
  }

  // =========================================================
  //  バント
  // =========================================================
  // 当たる範囲: ストライクゾーンの横幅いっぱい × 高さの 1/3（寝かせたバット）。ボールが触れていれば当たる
  const BUNT = { rx: (ZONE.x1 - ZONE.x0) / 2, ry: (ZONE.y1 - ZONE.y0) / 6 };
  let bunt = false, buntK = 0;   // buntK: 構えの見た目の切り替わり具合 (0〜1)
  const canBunt = () => mode === 'bat' && !practice && (['between', 'windup'].includes(game.state) || (game.state === 'pitch' && !pitch.swung && !pitch.contact));
  function setBunt(on) {
    if (on && !canBunt()) return;
    bunt = on;
    const b = $('buntBtn');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
    $('buntState').textContent = on ? 'ON' : 'OFF';
  }
  // バントの構え中のボールが打撃面に来たとき。バットに触れていれば転がす
  function tryBunt(cp) {
    // 帯は打撃の四角と同じ向きに回す（ex: バットに沿った位置, ey: バットと直角の方向のずれ）
    const dx = cp[0] - cursor.x, dy = cp[1] - cursor.y, [u, v] = toBox(dx, dy, batRot());
    const ex = u / (BUNT.rx + BALL_R), ey = v / (BUNT.ry + BALL_R);
    if (Math.abs(ex) > 1 || Math.abs(ey) > 1) return false;
    // 転がる向きはバットに沿った左右のずれ、上がり方はバットの芯との上下のずれで決める
    const side = clamp(dx / (BUNT.rx + BALL_R), -1, 1), lift = clamp(dy / (BUNT.ry + BALL_R), -1.3, 1.3);
    pitch.swung = true;
    let ev, la, spray;
    if (Math.max(Math.abs(ex), Math.abs(ey)) > 0.8 && Math.random() < 0.5) {
      // バットの端・上下の縁に当たるとファウル
      spray = (Math.random() < 0.5 ? -1 : 1) * rand(55, 130);
      la = rand(-10, 45);
      ev = rand(6, 12);
    } else {
      // 当てたバットの位置で転がる向きが変わる（一塁側の端なら一塁線へ）。ボールの下を当てると小フライ
      ev = rand(6.5, 10) + Math.abs(ex) * 2;
      la = clamp(lift * 30 - 10 + rand(-6, 6), -30, 50);
      spray = side * 38 + rand(-6, 6);
    }
    const L = la * DEG, S = spray * DEG;
    const v0 = [ev * Math.cos(L) * Math.sin(S), ev * Math.sin(L), ev * Math.cos(L) * Math.cos(S)];
    play = stealContact(() => planPlay(cp.slice(), v0, la, S, true));
    sfx.bunt();
    flash = 0.2;
    ballPos = cp.slice();
    ballTrail = [];
    game.state = 'hitstop'; game.st = 0;
    return true;
  }

  // 打球の軌道をあらかじめシミュレート
  function simulate(p0, v0) {
    const dt = 1 / 240, SUBS = 2;
    const p = p0.slice(), v = v0.slice();
    const S = [];
    const r = { S, sdt: dt * SUBS, firstT: -1, firstPos: null, overT: -1, overFair: false, landT: -1, landPos: null };
    let over = false, rest = false, t = 0;
    const steps = 240 * 14;
    for (let i = 0; i <= steps; i++, t += dt) {
      if (i % SUBS === 0) S.push([p[0], p[1], p[2]]);
      if (rest) continue;
      const rolling = !over && p[1] <= BALL_R + 1e-4 && v[1] === 0;
      if (!rolling) {
        // 空気抵抗は風との相対速度で受ける（追い風なら伸び、向かい風なら押し戻され、横風なら流される）
        const ax = v[0] - weather.wind[0], az = v[2] - weather.wind[1], sp = Math.hypot(ax, v[1], az);
        v[0] -= DRAG * sp * ax * dt;
        v[1] -= (G + DRAG * sp * v[1]) * dt;
        v[2] -= DRAG * sp * az * dt;
      } else {
        const hs = Math.hypot(v[0], v[2]), dec = (weather.rain ? 5.2 : field.turf ? 3.3 : 4.2) * dt;   // 雨の芝はゴロが止まりやすく、人工芝はよく転がる
        if (hs <= dec) { v[0] = v[2] = 0; rest = true; continue; }
        v[0] *= (hs - dec) / hs; v[2] *= (hs - dec) / hs;
      }
      p[0] += v[0] * dt; p[1] += v[1] * dt; p[2] += v[2] * dt;
      const rr = Math.hypot(p[0], p[2]), th = Math.atan2(p[0], p[2]), R = wallR(th);
      if (!over) {
        if (rr >= R - BALL_R) {
          if (p[1] < wallH(th)) { // フェンス直撃
            const n = [p[0] / rr, 0, p[2] / rr];
            const vn = v[0] * n[0] + v[2] * n[2];
            if (vn > 0) { v[0] -= n[0] * vn * 1.4; v[2] -= n[2] * vn * 1.4; v[0] *= 0.8; v[1] *= 0.8; v[2] *= 0.8; }
            const k = (R - BALL_R - 0.02) / rr; p[0] *= k; p[2] *= k;
            if (r.firstT < 0) { r.firstT = t; r.firstPos = p.slice(); }
          } else { over = true; r.overT = t; r.overFair = Math.abs(th) <= FAIR; }
        }
        if (!over && p[1] < BALL_R) {
          p[1] = BALL_R;
          if (r.firstT < 0) { r.firstT = t; r.firstPos = p.slice(); }
          if (v[1] < 0) {
            if (v[1] < -1.5) { v[1] = -v[1] * (field.turf ? 0.52 : 0.42); v[0] *= field.turf ? 0.78 : 0.7; v[2] *= field.turf ? 0.78 : 0.7; } else v[1] = 0;
          }
        }
      } else {
        const sy = standH(th) + clamp(rr - R, 0, field.depth) * field.slope;
        if (p[1] < sy) {
          p[1] = sy;
          if (r.landT < 0) { r.landT = t; r.landPos = p.slice(); }
          v[0] *= 0.3; v[1] = Math.abs(v[1]) * 0.25; v[2] *= 0.3;
          if (Math.hypot(v[0], v[1], v[2]) < 2) { v[0] = v[1] = v[2] = 0; rest = true; }
        }
      }
    }
    return r;
  }
  function sampleAt(sim, t) {
    const f = t / sim.sdt, i = Math.floor(f), S = sim.S;
    if (i >= S.length - 1) return S[S.length - 1].slice();
    if (i < 0) return S[0].slice();
    return mix(S[i], S[i + 1], f - i);
  }
  // 走力のランクごとの、打ってから一塁に到達するまでの時間 (秒)。同じランクなら同じ速さで走る
  const FIRST_T = { SS: 3.4, S: 3.7, A: 3.95, B: 4.2, C: 4.45, D: 4.75, E: 5.1 };
  const START_T = 0.5, BASE_T = 3.7;   // 走り出すまでの時間, 標準（B）の走者が塁間を走る時間
  const rankSpd = v => BASE_T / (FIRST_T[grade(v)] - START_T);   // 走力 → ランクで決まる走る速さの倍率（B が 1）
  // 打者の走る速さ（バッティングモードの自分は 1 = B）
  const batterSpd = () => (mode === 'pitch' ? rankSpd(lineup()[game.batter % lineup().length].spd) * (D.spd || 1) : 1);
  const runT = n => START_T + n * BASE_T / batterSpd();   // 打者走者が n 塁に到達する時刻

  // 打球にいちばん早く追いつける野手（捕球位置・時刻）。誰も追いつけなければ null
  function findCatch(sim, fair) {
    let best = null;
    fielders.forEach((f, i) => {
      const airOnly = !fair || f.air;
      const spd = f.sp * D.field, re = reactT(f);
      for (let j = 0; j < sim.S.length; j++) {
        const t = j * sim.sdt;
        if (t < re) continue;
        if (airOnly && sim.firstT >= 0 && t >= sim.firstT) break;
        if (sim.overT >= 0 && t >= sim.overT) break;
        const b = sim.S[j];
        if (b[1] > 2.5) continue;
        const d = Math.hypot(b[0] - f.hx, b[2] - f.hz) - f.reach;
        if (d <= spd * (t - re)) { if (!best || t < best.t) best = { i, t, pos: b.slice() }; break; }
      }
    });
    return best;
  }
  // 打球の結果を先読みする（エラーは含めない）: 'hr' | 'hit' | 'out' | 'foul'
  function predictPlay(sim) {
    const overFirst = sim.overT >= 0 && (sim.firstT < 0 || sim.overT < sim.firstT);
    if (overFirst) return sim.overFair ? 'hr' : 'foul';
    if (sim.firstT < 0 || Math.abs(Math.atan2(sim.firstPos[0], sim.firstPos[2])) > FAIR) return 'foul';
    const best = findCatch(sim, true);
    if (sim.overT >= 0) return best && best.t < sim.firstT ? 'out' : 'hit';   // エンタイトルツーベース
    if (!best || best.t < sim.firstT) return 'out';
    const thr = best.t + holdT(0.65) + Math.hypot(BASES[1][0] - best.pos[0], BASES[1][2] - best.pos[2]) / armV();
    return runT(1) < thr - 0.15 ? 'hit' : 'out';
  }

  function planPlay(p0, v0, la, spray, isBunt = false) {
    const sim = simulate(p0, v0);
    const pl = { bunt: isBunt, sim, t: 0, events: [], kind: '', best: null, holder: -1, thr: null, endT: 3, camDir: [Math.sin(spray), Math.cos(spray)], liveEnd: 0, bases: 0, dist: 0, fair: false };
    const ev = (t, fn) => pl.events.push({ t, fn, done: false });

    const overFirst = sim.overT >= 0 && (sim.firstT < 0 || sim.overT < sim.firstT);
    let fair, decT;
    if (overFirst) { fair = sim.overFair; decT = sim.overT; }
    else if (sim.firstT >= 0) { fair = Math.abs(Math.atan2(sim.firstPos[0], sim.firstPos[2])) <= FAIR; decT = sim.firstT; }
    else { fair = false; decT = 1; }
    pl.fair = fair;

    // 野手の捕球判定
    let best = findCatch(sim, fair);
    if (!best && fair && !overFirst && sim.overT < 0) {
      // 念のため: 誰も間に合わない場合は最後に止まった位置へ一番近い野手
      const last = sim.S[sim.S.length - 1];
      let bi = 2, bd = Infinity;
      fielders.forEach((f, i) => { const d = Math.hypot(last[0] - f.hx, last[2] - f.hz); if (i > 1 && d < bd) { bd = d; bi = i; } });
      best = { i: bi, t: (sim.S.length - 1) * sim.sdt, pos: last.slice() };
    }
    const air = best && (sim.firstT < 0 || best.t < sim.firstT);
    const deep = best && hdist(best.pos) > 42;
    // 守備のエラー（アウトになるはずのフェアの打球で起こる）
    const error = fair && Math.random() < (D.err || 0) + (weather.rain ? RAIN_ERR : 0);
    const errTone = mode === 'bat' ? 'good' : 'bad';

    if (air) {
      // フライ・ライナーアウト（エラーなら落球で打者は一塁へ）
      const drop = error;
      pl.kind = drop ? 'error' : 'flyout'; pl.best = best;
      pl.dist = hdist(best.pos);
      const name = POS_NAME[fielders[best.i].id];
      const label = !fair ? 'ファウルフライ' : name + (la < 12 ? 'ライナー' : 'フライ');
      ev(best.t, () => { catchBall(best.i); if (drop) showMsg('エラー', name + 'の落球', errTone, 2); else showMsg('アウト', label, 'bad'); });
      pl.liveEnd = best.t;
      if (deep) {
        const to = [BASES[2][0], 1.4, BASES[2][2]];
        const dur = Math.max(0.35, Math.hypot(to[0] - best.pos[0], to[2] - best.pos[2]) / armV());
        pl.thr = { start: best.t + holdT(drop ? 1.2 : 0.7), to, dur };
        pl.endT = pl.thr.start + dur + 0.7;
      } else pl.endT = best.t + 1.6;
      if (drop) { pl.bases = 1; advanceAll(1); pl.endT = Math.max(pl.endT, runT(1) + 0.3); }
      else {
        if (fair && deep && game.outs < 2) tagUp(pl, best.t);
        if (fair) runners.push({ b: 0, target: 1, speed: 0.27, delay: 0.5, out: true, batter: true, spd: batterSpd() });
      }
    } else if (!fair) {
      pl.kind = 'foul';
      ev(decT, () => { showMsg('ファウル', '', 'neutral', 1.2); sfx.ooh(); });
      pl.liveEnd = decT;
      pl.endT = decT + 1.3;
    } else if (overFirst) {
      // ホームラン
      pl.kind = 'hr';
      const lt = sim.landT >= 0 ? sim.landT : sim.overT + 1.5;
      pl.dist = hdist(sim.landT >= 0 ? sim.landPos : sampleAt(sim, lt));
      ev(sim.overT, () => { showMsg('ホームラン!!', '', 'hr', 4.2); sfx.cheer(4); if (mode === 'bat') confetti(); });
      ev(lt, () => setSub(`飛距離 ${Math.round(pl.dist)}m`));
      pl.liveEnd = lt;
      pl.endT = lt + 2.6;
      for (const r of runners) if (!r.out) { r.target = 4; r.speed = 0.24; r.delay = 0.6; }
      runners.push({ b: 0, target: 4, speed: 0.24, delay: 0.8, out: false, batter: true, spd: batterSpd() });
      pl.bases = 4;
    } else if (sim.overT >= 0) {
      // ワンバウンドでスタンドイン
      pl.kind = 'hit'; pl.bases = 2;
      pl.dist = hdist(sim.firstPos);
      ev(sim.overT, () => showMsg('エンタイトルツーベース', '', 'good', 2));
      pl.liveEnd = sim.firstT;
      pl.endT = Math.max(sim.overT + 2.2, runT(2) * 0.6);
      advanceAll(2);
    } else {
      // ゴロ・ヒット
      const f = fielders[best.i];
      pl.best = best;
      pl.dist = hdist(sim.firstPos);
      let n = 0;
      for (let k = 1; k <= 3; k++) {
        const thr = best.t + holdT(0.65) + Math.hypot(BASES[k][0] - best.pos[0], BASES[k][2] - best.pos[2]) / armV();
        if (runT(k) < thr - 0.15) n = k; else break;
      }
      // ゴロのエラー（アウトのはずが悪送球で打者は一塁セーフ）
      const bad = n === 0 && error;
      if (bad) n = 1;
      pl.bases = n;
      // バントでは併殺を狙わず一塁へ投げる（そのぶん走者は進める＝送りバント）
      if (!isBunt && !bad && n === 0 && tryDoublePlay(pl, f, best)) return pl;
      pl.kind = bad ? 'error' : n === 0 ? 'groundout' : 'hit';
      const sac = isBunt && n === 0 && !bad && game.outs < 2 && runners.some(r => !r.out);
      const tb = n === 0 || bad ? BASES[1] : BASES[Math.min(n + 1, 4)];
      const to = bad ? [tb[0] + 4, 0.6, tb[2] - 3] : [tb[0], 1.3, tb[2]];   // 悪送球は一塁手の後ろへ逸れる
      const dur = Math.max(0.3, Math.hypot(to[0] - best.pos[0], to[2] - best.pos[2]) / armV());
      pl.thr = { start: best.t + holdT(0.65), to, dur };
      const thrEnd = pl.thr.start + dur;
      ev(best.t, () => {
        catchBall(best.i);
        if (n > 0 && !bad) showMsg(isBunt ? 'バントヒット' : ['', 'ヒット', 'ツーベースヒット', 'スリーベースヒット'][n], la > 8 && !isBunt ? `飛距離 ${Math.round(pl.dist)}m` : '', 'good', 2);
      });
      ev(thrEnd, () => {
        if (bad) { showMsg('エラー', POS_NAME[f.id] + 'の悪送球', errTone, 2); return; }
        sfx.glove();
        if (sac) showMsg('送りバント成功', '走者が進塁', 'neutral', 1.8);
        else if (n === 0) showMsg('アウト', POS_NAME[f.id] + 'ゴロ', 'bad');
      });
      // 送りバント: 走者はそれぞれ1つ先の塁へ
      if (sac) for (const r of runners) if (!r.out) { r.target = Math.min(4, Math.round(r.b) + 1); r.speed = 0.27; r.delay = 0.2; }
      pl.liveEnd = la > 8 ? sim.firstT : 0;
      pl.endT = Math.max(thrEnd + 0.9, Math.min(runT(Math.max(n, 1)) + 0.3, thrEnd + 2.6));
      if (n === 0) runners.push({ b: 0, target: 1, speed: 0.27, delay: 0.5, out: true, batter: true, spd: batterSpd() });
      else advanceAll(n);
    }
    if (runners.some(r => r.batter)) batterVisible = false;
    return pl;
  }
  // 併殺: 一塁走者がいて、内野手（投手含む）が素早く捕れたゴロなら 二塁→一塁 と転送して2アウト
  function tryDoublePlay(pl, f, best) {
    if (game.outs >= 2 || f.of || f.id === 'C') return false;
    const live = runners.filter(r => !r.out);
    const on = b => live.find(r => Math.round(r.b) === b);
    const r1 = on(1);
    if (!r1) return false;
    const to2 = [BASES[2][0], 1.3, BASES[2][2]], to1 = [BASES[1][0], 1.3, BASES[1][2]];
    const start = best.t + holdT(0.55);
    const dur2 = Math.max(0.3, Math.hypot(to2[0] - best.pos[0], to2[2] - best.pos[2]) / armV());
    const end2 = start + dur2;
    const relay = end2 + holdT(0.45);
    const dur1 = Math.hypot(to1[0] - to2[0], to1[2] - to2[2]) / armV();
    const end1 = relay + dur1;
    const r1Arrive = 0.3 + 1 / (0.27 * (r1.spd || 1));
    if (r1Arrive < end2 + 0.1 || end1 > runT(1) - 0.3) return false;   // どちらかが間に合わなければ通常のゴロ

    pl.kind = 'dp';
    pl.thr = { start, to: to2, dur: dur2 };
    pl.thr2 = { start: relay, to: to1, dur: dur1 };
    const ev = (t, fn) => pl.events.push({ t, fn, done: false });
    ev(best.t, () => catchBall(best.i));
    ev(end2, () => { sfx.glove(); showMsg('アウト', '二塁フォースアウト', 'bad', 1.2); });
    ev(end1, () => { sfx.glove(); showMsg('ダブルプレー', POS_NAME[f.id] + 'ゴロ', 'bad', 2); });
    pl.liveEnd = 0;
    pl.endT = end1 + 1.2;
    // 一塁走者は二塁でアウト。無死なら押し出される走者は1つ進む（2アウト目で攻撃終了ならそのまま）
    r1.out = true; r1.target = 2; r1.speed = 0.27; r1.delay = 0.3;
    if (game.outs === 0) {
      const r2 = on(2);
      if (r2) {
        r2.target = 3; r2.speed = 0.27; r2.delay = 0.3;
        const r3 = on(3);
        if (r3) { r3.target = 4; r3.speed = 0.27; r3.delay = 0.3; }
      }
    }
    runners.push({ b: 0, target: 1, speed: 0.27, delay: 0.5, out: true, batter: true, spd: batterSpd() });
    batterVisible = false;
    return true;
  }
  // 外野フライのタッチアップ: 捕球後に塁を離れ、飛距離が十分なら次の塁へ進む
  // （前の走者が進まない限り後ろの走者は進めない）
  const TAG_DIST = { 3: 50, 2: 72, 1: 95 };   // 元の塁ごとに必要な飛距離 (m)。走力で割るので、俊足ほど浅いフライでも進める
  function tagUp(pl, catchT) {
    const live = runners.filter(r => !r.out).sort((a, b) => b.b - a.b);
    let open = true, lead = null, arrive = 0;
    for (const r of live) {
      const from = Math.round(r.b);
      if (!open || pl.dist < TAG_DIST[from] / (r.spd || 1)) { open = false; continue; }
      r.target = from + 1; r.speed = 0.3; r.delay = catchT + 0.15;
      arrive = Math.max(arrive, r.delay + 1 / (r.speed * (r.spd || 1)));
      if (!lead) lead = r;
    }
    if (!lead) return;
    const scored = lead.target >= 4;
    pl.events.push({ t: arrive, done: false, fn: () => showMsg(scored ? '犠牲フライ' : 'タッチアップ', scored ? 'タッチアップで1点' : '進塁', scored ? 'good' : 'neutral', 1.8) });
    pl.endT = Math.max(pl.endT, arrive + 0.6);
  }
  function advanceAll(n) {
    for (const r of runners) if (!r.out) { r.target = Math.min(4, r.b + n); r.speed = 0.27; r.delay = 0.3; }
    runners.push({ b: 0, target: n, speed: 0.27, delay: 0.5, out: false, batter: true, spd: batterSpd() });
  }
  function catchBall(i) {
    play.holder = i;
    fielders[i].hasBall = true;
    sfx.glove();
  }
  function playBallPos() {
    const pl = play;
    if (pl.holder >= 0) {
      const f = fielders[pl.holder];
      if (pl.thr2 && pl.t >= pl.thr2.start) {   // 併殺の一塁への転送
        const u = clamp((pl.t - pl.thr2.start) / pl.thr2.dur, 0, 1);
        const p = mix(pl.thr.to, pl.thr2.to, u);
        p[1] += u * (1 - u) * 4 * Math.min(5, pl.thr2.dur * 2);
        return p;
      }
      if (pl.thr && pl.t >= pl.thr.start) {
        if (!pl.thr.from) { pl.thr.from = [f.x, 1.7, f.z]; f.hasBall = false; }
        const u = clamp((pl.t - pl.thr.start) / pl.thr.dur, 0, 1);
        const p = mix(pl.thr.from, pl.thr.to, u);
        p[1] += u * (1 - u) * 4 * Math.min(5, pl.thr.dur * 2);
        return p;
      }
      return [f.x + Math.sin(f.face) * 0.3, 1.2, f.z + Math.cos(f.face) * 0.3];
    }
    return sampleAt(pl.sim, pl.t);
  }

  function finishPlay() {
    const k = play.kind;
    // 2ストライクからのバントのファウルは三振（スリーバント失敗）
    const k3 = k === 'foul' && play.bunt && game.strikes >= 2;
    if (k3) {
      game.outs++; game.ks++; game.batter++; game.balls = game.strikes = 0;
      showMsg('スリーバント失敗', '三振', 'bad');
    } else if (k === 'foul') {
      if (game.strikes < 2) game.strikes++;
    } else {
      game.balls = game.strikes = 0;
      game.batter++;
      if (k === 'flyout' || k === 'groundout') game.outs++;
      if (k === 'dp') game.outs += 2;
      if (k === 'hit' || k === 'hr') {
        game.hits++;
        if (k === 'hr') game.hrs++;
        game.best = Math.max(game.best, play.dist);
      }
    }
    settleRunners();
    setLive('');
    updateHUD();
    const out = k3 || k === 'flyout' || k === 'groundout' || k === 'dp';
    if (out) outFx();
    // 打席が終わったらバントの構えを解く（ファウルなら同じ打席なので続ける）
    if (k !== 'foul' || k3) setBunt(false);
    toBetween(out && game.outs >= 3 ? 2.6 : 1.9);
  }
  function settleRunners() {
    const keep = [];
    for (const r of runners) {
      if (r.out) continue;
      r.b = r.target;
      if (r.b >= 4) { scoreRun(r); continue; }
      r.batter = false;
      keep.push(r);
    }
    runners = keep;
  }
  // ランナーがホームを踏んだ瞬間に得点する（1人につき1回だけ）
  function scoreRun(r) {
    if (r.scored) return;
    r.scored = true;
    game.runs++;
    if (vs && mode === 'bat') { opp.runs++; opp.inn++; }
    if (mode === 'bat' && gearOn() && gear < GEAR.max) gearDue = true;
    if (vs) { const side = vsm.line[mode === 'bat' ? 'me' : 'cpu']; side[game.inning - 1] = (side[game.inning - 1] || 0) + 1; }
    updateHUD();
    runFx();
  }
  function updateRunners(dt, t) {
    for (const r of runners) {
      if (r.b < r.target && t >= r.delay) r.b = Math.min(r.target, r.b + r.speed * (r.spd || 1) * dt);
      if (!r.out && r.b >= 4) scoreRun(r);
    }
  }
  function runnerPos(b) {
    const i = clamp(Math.floor(b), 0, 3), u = b - i;
    return mix(BASES[i], BASES[i + 1], clamp(u, 0, 1));
  }

  // =========================================================
  //  守備の動き
  // =========================================================
  function moveToward(f, tx, tz, spd, stop, dt) {
    const dx = tx - f.x, dz = tz - f.z, d = Math.hypot(dx, dz);
    if (d > stop + 0.05) {
      const step = Math.min(d - stop, spd * dt);
      f.x += dx / d * step; f.z += dz / d * step;
      f.face = Math.atan2(dx, dz);
      f.moving = true; f.phase += step * 2.4;
    } else f.moving = false;
  }
  function updateFielders(dt) {
    const pl = play, b = ballPos;
    fielders.forEach((f, i) => {
      if (pl.t < reactT(f)) return;
      const spd = f.sp * D.field;
      if (pl.best && i === pl.best.i) {
        if (pl.holder !== i) moveToward(f, pl.best.pos[0], pl.best.pos[2], spd, 0, dt);
        else f.moving = false;
      } else if (pl.holder < 0 && (f.of || (f.inf && hdist(b) < 40))) {
        moveToward(f, b[0], b[2], spd * 0.7, 7, dt);
      } else f.moving = false;
      if (!f.moving) {
        if (pl.thr && pl.holder === i && !pl.thr.from) f.face = Math.atan2(pl.thr.to[0] - f.x, pl.thr.to[2] - f.z);
        else f.face = Math.atan2(b[0] - f.x, b[2] - f.z);
      }
    });
  }

  // =========================================================
  //  入力
  // =========================================================
  function canAim() {
    const st = game.state;
    return mode === 'pitch' ? st === 'aim' : st === 'windup' || st === 'pitch';
  }
  // ピッチャー視点では画面の左右と x 軸が逆になる
  const sideSign = () => (mode === 'pitch' ? -1 : 1);
  function action() {
    if (paused) return;
    ac();
    if (mode === 'bat') swing();
    else if (game.state === 'aim') throwPitch();
    else if (game.state === 'windup') lockMeter(false);
  }
  function updateCursorFromMouse() {
    if (!mouse || paused || !canAim()) return;
    updateBasis();
    const dx = (mouse.x - cam.cx) / cam.f, dy = -(mouse.y - cam.cy) / cam.f;
    const dir = add(add(cam.fwd, mul(cam.right, dx)), mul(cam.up, dy));
    if (Math.abs(dir[2]) < 1e-6) return;
    const t = -cam.pos[2] / dir[2];
    if (t <= 0) return;
    cursor.x = clamp(cam.pos[0] + dir[0] * t, -0.7, 0.7);
    cursor.y = clamp(cam.pos[1] + dir[1] * t, 0.15, 1.5);
  }
  canvas.addEventListener('mousemove', e => { mouse = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('mousedown', e => { if (e.button === 0) { ac(); mouse = { x: e.clientX, y: e.clientY }; updateCursorFromMouse(); action(); } });
  // タッチ: 画面をなぞるとカーソルが相対移動（指でゾーンが隠れない）、ボタンでスイング・投球
  function enableTouch() {
    if (document.body.classList.contains('touch')) return;
    document.body.classList.add('touch');
    applyModeUI();
  }
  window.addEventListener('touchstart', enableTouch, { passive: true });
  let drag = null;
  canvas.addEventListener('touchstart', e => {
    e.preventDefault(); ac();
    mouse = null;
    if (!drag) { const t = e.changedTouches[0]; drag = { id: t.identifier, x: t.clientX, y: t.clientY }; }
  }, { passive: false });
  canvas.addEventListener('touchmove', e => {
    e.preventDefault();
    if (!drag || paused) return;
    for (const t of e.changedTouches) {
      if (t.identifier !== drag.id) continue;
      if (mode === 'bat' || canAim()) {
        const hc = homeCam();
        const k = (mode === 'pitch' ? 1.1 : 1.5) * Math.abs(hc.pos[2]) / (baseF() * hc.fs);   // 画面px → ゾーン面のm
        cursor.x = clamp(cursor.x + (t.clientX - drag.x) * k * sideSign(), -0.7, 0.7);
        cursor.y = clamp(cursor.y - (t.clientY - drag.y) * k, 0.15, 1.5);
      }
      drag.x = t.clientX; drag.y = t.clientY;
    }
  }, { passive: false });
  const endDrag = e => { for (const t of e.changedTouches) if (drag && t.identifier === drag.id) drag = null; };
  canvas.addEventListener('touchend', endDrag);
  canvas.addEventListener('touchcancel', endDrag);

  const swingBtn = $('swingBtn');
  swingBtn.addEventListener('touchstart', e => { e.preventDefault(); swingBtn.classList.add('press'); action(); }, { passive: false });
  const release = () => swingBtn.classList.remove('press');
  swingBtn.addEventListener('touchend', release);
  swingBtn.addEventListener('touchcancel', release);
  swingBtn.addEventListener('mousedown', e => { e.preventDefault(); action(); });
  window.addEventListener('keydown', e => {
    // 投手交代の画面を開いている間は Esc で閉じるだけ
    if (arsMode === 'relief') { if (e.code === 'Escape') closeRelief(); return; }
    if (e.code === 'KeyP' || (e.code === 'Escape' && (!practice || paused))) { togglePause(); return; }
    if (e.code === 'KeyM') { toggleSound(); return; }
    if (paused) return;
    if (e.code === 'KeyC' && mode === 'pitch') { openRelief(); return; }
    if (e.code === 'KeyE' && mode === 'pitch') { intentionalWalk(); return; }
    if (e.code === 'KeyX' && mode === 'bat') { passBat(); return; }
    const sm = { KeyI: [0, 0.05], KeyK: [0, -0.05], KeyJ: [-0.05, 0], KeyL: [0.05, 0], KeyO: [0, 0] }[e.code];
    if (sm) { moveStance(sm[0], sm[1]); return; }
    if (e.code === 'KeyT' && mode === 'bat') { setTimingAid(!timingAid); return; }
    if (e.code === 'KeyB' && mode === 'bat') { setBunt(!bunt); return; }
    if (e.code === 'KeyG' && mode === 'bat') { setStealSign(!stealSign); return; }
    if (e.code === 'KeyR' && mode === 'bat') { setRot(rotI + (e.shiftKey ? -1 : 1)); return; }
    keys[e.code] = true;
    if (e.code === 'Space') { e.preventDefault(); action(); }
    if (e.code === 'Escape') quitPractice();
    const pi = P_CODES.indexOf(e.code.replace('NumpadSubtract', 'Minus').replace('Numpad', 'Digit').replace('Backslash', 'IntlYen'));
    if (mode === 'pitch' && game.state === 'aim' && pi >= 0 && pi < myPitches.length) selectPitch(myPitches[pi]);
    if (e.code.startsWith('Arrow') || ['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) mouse = null;
  });
  window.addEventListener('keyup', e => { keys[e.code] = false; });

  // =========================================================
  //  更新
  // =========================================================
  function update(dt, now) {
    const st = game.state;
    game.st += dt;

    if (canAim()) {
      const kx = ((keys.ArrowRight || keys.KeyD ? 1 : 0) - (keys.ArrowLeft || keys.KeyA ? 1 : 0)) * sideSign();
      const ky = (keys.ArrowUp || keys.KeyW ? 1 : 0) - (keys.ArrowDown || keys.KeyS ? 1 : 0);
      cursor.x = clamp(cursor.x + kx * 1.1 * dt, -0.7, 0.7);
      cursor.y = clamp(cursor.y + ky * 1.1 * dt, 0.15, 1.5);
      updateCursorFromMouse();
    }

    if (st === 'windup') {
      if (mode === 'pitch') {
        if (meter.acc === null && ringR(game.st) <= 0) lockMeter(true);
        if (game.st >= WINDUP) releasePlayerPitch(now);
      } else if (game.st >= WINDUP) releasePitch(now);
    } else if (st === 'pitch') {
      pitch.t = (now - pitch.t0) / 1000;
      const s = pitch.t / pitch.T;
      const cpu = pitch.cpu;
      if (cpu && cpu.swing && !pitch.swung && pitch.t >= cpu.Texp - SWING_LEAD) cpuSwing(now);
      // 振っていなければ、体に触れた瞬間にデッドボール
      if (!pitch.swung && pitch.hbpS != null && s >= pitch.hbpS) { startHBP(); return; }
      // 自分の打撃は立ち位置に合わせた打撃面で判定する
      if (mode === 'bat' && !pitch.contact && s >= hitS()) {
        pitch.contact = pitchPos(pitch, hitS());
        if (pitch.swung && tryHit(pitch.contact, hitEarly())) return;
        if (bunt && !pitch.pulled && !pitch.swung && tryBunt(pitch.contact)) return;
      }
      if (!pitch.crossed && s >= 1) {
        pitch.crossed = true;
        pitch.cross = pitchPos(pitch, 1);
        pitch.inZone = inZone(pitch.cross[0], pitch.cross[1]);
        if (cpu) {
          if (cpu.swing) {
            if (!pitch.swung) cpuSwing(now);
            if (tryHit(pitch.cross, cpu.early, cpu.bat)) return;
          }
        }
      }
      ballPos = pitchPos(pitch, Math.min(s, pitch.sEnd));
      if (pitch.steal) updateRunners(dt, pitch.t);   // 盗塁の走者は投球と同時にスタート
      // バッティングでまだ振っていなければ、振り遅れの許容幅が終わるまで判定を待つ
      const lateEnd = pitch.T * hitS() + D.win - HIT_LEAD;
      if (s >= pitch.sEnd && (mode !== 'bat' || pitch.swung || pitch.t >= lateEnd)) endPitch();
    } else if (st === 'hbp') {
      const v = pitch.vel;
      v[1] -= G * dt;
      ballPos = add(ballPos, mul(v, dt));
      if (ballPos[1] < BALL_R) { ballPos[1] = BALL_R; v[1] = Math.abs(v[1]) * 0.4; v[0] *= 0.7; v[2] *= 0.7; }
      if (game.st >= 0.8) endPitch();
    } else if (st === 'hitstop') {
      if (game.st >= 0.09) { game.state = 'play'; game.st = 0; }
    } else if (st === 'play') {
      const pl = play;
      pl.t += dt;
      for (const e of pl.events) if (!e.done && pl.t >= e.t) { e.done = true; e.fn(); }
      ballPos = playBallPos();
      ballTrail.push(ballPos.slice());
      if (ballTrail.length > 16) ballTrail.shift();
      updateFielders(dt);
      updateRunners(dt, pl.t);
      if (pl.t < pl.liveEnd) setLive(hdist(ballPos).toFixed(1) + ' m');
      else if (pl.kind === 'hr' || pl.liveEnd === 0) setLive('');
      if (pl.t >= pl.endT) finishPlay();
    } else if (st === 'between') {
      updateRunners(dt, game.st);
      for (const f of fielders) {
        const k = 1 - Math.exp(-4 * dt);
        f.x = lerp(f.x, f.hx, k); f.z = lerp(f.z, f.hz, k);
        f.moving = false; f.hasBall = false;
        f.face = Math.atan2(-f.hx, -f.hz);
      }
      if (game.st >= game.betweenDur) {
        settleRunners();
        updateHUD();
        const t = vs && vsTotals();
        // 最終回以降の裏に後攻が勝ち越したらサヨナラ
        if (vs && !isTop() && game.inning >= vsm.innings && t[bottomSide()] > t[topSide()]) { vsm.walkoff = true; gameOver(); }
        else if (vs && game.outs >= 3) endHalf();
        else if (game.outs >= 3 && mode === 'pitch' && game.inning < INNINGS) nextInning();
        else if (game.outs >= 3) gameOver();
        else if (!koCheck() && !gearCheck()) startNext();
      }
    }

    // 速い球ほど残像を長く引く
    if (ballPos && st === 'pitch') { ballTrail.push(ballPos.slice()); while (ballTrail.length > FX[pitch.fx || 0].len) ballTrail.shift(); }

    // キャッチャーミット（ピッチングでは狙ったコースに構える）
    const mt = pitch && st === 'pitch' ? pitchPos(pitch, pitch.sEnd)
      : mode === 'pitch' && (st === 'aim' || st === 'windup') ? [cursor.x, cursor.y, -0.9] : [0, 0.75, -0.9];
    catcherMitt = approach(catcherMitt, mt, 8, dt);

    // 紙吹雪
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.vy += 160 * dt; p.vx *= 0.99;
      p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt; p.life -= dt;
      if (p.life <= 0 || p.y > H + 20) particles.splice(i, 1);
    }
    flash = Math.max(0, flash - dt * 3);

    updateCamera(dt, now);
  }

  function startWindup() {
    game.state = 'windup'; game.st = 0;
    pitch = null; play = null; ballPos = null; ballTrail = []; lastCross = null;
    swingStart = -1; batterVisible = !practice;
    resetFielders(true);
  }

  function updateCamera(dt, now) {
    const st = game.state;
    let P, T, F, rp, rt;
    if (st === 'title' || st === 'over') {
      const a = now * 0.00007;
      P = [Math.sin(a) * 62, 30, 42 - Math.cos(a) * 62]; T = [0, 2, 45]; F = 0.85; rp = rt = 3;
    } else if (st === 'hitstop') {
      return;
    } else if (st === 'play') {
      const b = ballPos, pl = play;
      const hl = Math.hypot(b[0], b[2]);
      if (hl > 4) pl.camDir = [b[0] / hl, b[2] / hl];
      const d = pl.camDir;
      const back = 16 + Math.min(8, b[1] * 0.2);
      const chase = [b[0] - d[0] * back, clamp(b[1] * 0.85 + 5, 3, 40), b[2] - d[1] * back];
      const k = smooth(clamp((pl.t - 0.12) / 0.9, 0, 1));
      const hc = homeCam();
      P = mix(hc.pos, chase, k); T = b; F = lerp(hc.fs, 0.95, k);
      rp = 3.5; rt = lerp(14, 7, k);
    } else {
      const hc = homeCam();
      P = hc.pos; T = hc.tgt; F = hc.fs;
      const back = st === 'between';
      rp = back ? 2.6 : 9; rt = back ? 3.2 : 9;
    }
    cam.pos = approach(cam.pos, P, rp, dt);
    cam.tgt = approach(cam.tgt, T, rt, dt);
    cam.fs = lerp(cam.fs, F, 1 - Math.exp(-rp * dt));
    // スタンドの内側に制限
    const r = Math.hypot(cam.pos[0], cam.pos[2]);
    const th = Math.atan2(cam.pos[0], cam.pos[2]);
    const Rm = wallR(th) - 2.5;
    if (r > Rm) { cam.pos[0] *= Rm / r; cam.pos[2] *= Rm / r; }
    cam.pos[1] = clamp(cam.pos[1], 0.8, 40);
  }

  // =========================================================
  //  描画
  // =========================================================
  const SKIN = '#e9b48a';
  // under: アンダーシャツ, sock: ストッキング・文字色, team: 胸マーク, helmet: 打者・走者はヘルメット
  // 実在球団と似た配色を避ける（守備: ウォームグレー×深緑、打撃: アイボリー×紫）
  const DEF_COL = { shirt: '#c9c4b8', pants: '#c9c4b8', cap: '#0f6b5f', under: '#0c5a50', sock: '#0f6b5f', belt: '#083d36', team: 'BLAZE' };
  const BAT_COL = { shirt: '#f3ecdb', pants: '#f3ecdb', cap: '#55307a', under: '#55307a', sock: '#55307a', belt: '#3a1f56', team: 'STARS', helmet: true };
  const OUTLINE = 'rgba(16,22,38,0.9)', SHOE = '#1b1d22', C_GEAR = '#2c3446', HAIR = '#2a1d16';
  const UNI_NUM = { P: 18, C: 27, '1B': 3, '2B': 4, SS: 6, '3B': 5, LF: 7, CF: 8, RF: 9 };

  function poseJoints(pose, ph) {
    switch (pose) {
      case 'run': {
        const s = Math.sin(ph);
        return { fl: [-0.12, Math.max(0, s) * 0.18, -s * 0.42 + 0.05], fr: [0.12, Math.max(0, -s) * 0.18, s * 0.42 + 0.05], hip: [0, 0.92, 0], sh: [0, 1.42, 0.1], hl: [-0.26, 1.05, s * 0.3 + 0.05], hr: [0.26, 1.05, -s * 0.3 + 0.05], head: [0, 1.62, 0.14] };
      }
      case 'ready':
        return { fl: [-0.3, 0, 0], fr: [0.3, 0, 0], hip: [0, 0.8, -0.05], sh: [0, 1.27, 0.14], hl: [-0.2, 0.72, 0.38], hr: [0.2, 0.72, 0.38], head: [0, 1.47, 0.2] };
      case 'crouch':
        return { fl: [-0.32, 0, 0.1], fr: [0.32, 0, 0.1], hip: [0, 0.52, -0.15], sh: [0, 0.98, 0], hl: [-0.2, 0.75, 0.3], hr: [0.18, 0.7, 0.2], head: [0, 1.16, 0.05] };
      default:
        return { fl: [-0.14, 0, 0], fr: [0.14, 0, 0], hip: [0, 0.95, 0], sh: [0, 1.45, 0], hl: [-0.24, 0.96, 0.06], hr: [0.24, 0.96, 0.06], head: [0, 1.64, 0] };
    }
  }
  // サイドスロー・アンダースローの腕の通り道と体の傾き（back: テイクバック, top: 振り出し, rel: リリース）
  const ARM_POSE = {
    side:  { back: [0.75, 1.3, -0.5], top: [0.95, 1.3, 0.15], rel: [0.9, 1.25, 0.85],
             hip: [0, 0.8, 0.3], sh: [0.08, 1.3, 0.35], head: [0.12, 1.5, 0.42], follow: [-0.45, 1.05, 0.55] },
    under: { back: [0.5, 0.8, -0.6], top: [0.62, 0.45, 0.2], rel: [0.55, 0.55, 0.85],
             hip: [0, 0.7, 0.3], sh: [0.06, 1.12, 0.48], head: [0.08, 1.3, 0.6], follow: [-0.2, 1.35, 0.75] },
  };
  function pitcherJoints(mode, p, arm = 'over') {
    const J = poseJoints('stand');
    const AP = ARM_POSE[arm];
    if (mode === 'set') { J.hl = [-0.05, 1.25, 0.18]; J.hr = [0.05, 1.25, 0.18]; }
    else if (mode === 'wind' && AP && p >= 0.35) {
      if (p < 0.75) {
        const u = smooth((p - 0.35) / 0.4);
        J.fl = [lerp(-0.15, -0.22, u), lerp(0.55, 0, u), lerp(0.15, 0.95, u)];
        J.hr = mix([0.05, 1.35, 0.18], AP.back, u);
        J.hl = mix([-0.05, 1.35, 0.18], [-0.35, 1.25, 0.5], u);
        J.hip = mix([0, 0.95, -0.05], AP.hip, u);
        J.sh = mix([0, 1.45, 0], AP.sh, u);
        J.head = mix([0, 1.64, 0], AP.head, u);
      } else {
        const u = (p - 0.75) / 0.25;
        J.hr = u < 0.5 ? mix(AP.back, AP.top, u * 2) : mix(AP.top, AP.rel, (u - 0.5) * 2);
        J.fl = [-0.22, 0, 0.95]; J.hl = [-0.3, 1.0, 0.4];
        J.hip = AP.hip; J.sh = AP.sh; J.head = AP.head;
      }
    } else if (mode === 'follow' && AP) {
      J.fl = [-0.22, 0, 0.95]; J.fr = [0.2, 0.25, -0.3];
      J.hr = AP.follow; J.hl = [-0.35, 0.95, 0.1];
      J.hip = [0, AP.hip[1] - 0.05, 0.35]; J.sh = [AP.sh[0], AP.sh[1] - 0.1, 0.6]; J.head = [AP.head[0], AP.head[1] - 0.1, 0.72];
    }
    else if (mode === 'wind') {
      if (p < 0.35) {
        const u = smooth(p / 0.35);
        J.fl = [-0.15, 0.55 * u, 0.15 * u];
        J.hl = [-0.05, 1.25 + 0.1 * u, 0.18]; J.hr = [0.05, 1.25 + 0.1 * u, 0.18];
        J.hip = [0, 0.95, -0.05 * u];
      } else if (p < 0.75) {
        const u = smooth((p - 0.35) / 0.4);
        J.fl = [lerp(-0.15, -0.22, u), lerp(0.55, 0, u), lerp(0.15, 0.95, u)];
        J.hr = mix([0.05, 1.35, 0.18], [0.6, 1.55, -0.55], u);
        J.hl = mix([-0.05, 1.35, 0.18], [-0.35, 1.35, 0.5], u);
        J.hip = [0, lerp(0.95, 0.82, u), lerp(-0.05, 0.25, u)];
        J.sh = [0, lerp(1.45, 1.35, u), lerp(0, 0.2, u)];
        J.head = [0, lerp(1.64, 1.55, u), lerp(0, 0.22, u)];
      } else {
        const u = (p - 0.75) / 0.25;
        const a = [0.6, 1.55, -0.55], b = [0.5, 2.05, 0.1], c = [0.4, 1.85, 0.85];
        J.hr = u < 0.5 ? mix(a, b, u * 2) : mix(b, c, (u - 0.5) * 2);
        J.fl = [-0.22, 0, 0.95]; J.hl = [-0.3, 1.1, 0.4];
        J.hip = [0, 0.82, 0.3]; J.sh = [0, 1.35, 0.35]; J.head = [0, 1.55, 0.42];
      }
    } else if (mode === 'follow') {
      J.fl = [-0.22, 0, 0.95]; J.fr = [0.2, 0.25, -0.3];
      J.hr = [-0.25, 0.95, 0.75]; J.hl = [-0.35, 1.0, 0.1];
      J.hip = [0, 0.8, 0.35]; J.sh = [0, 1.25, 0.6]; J.head = [0, 1.42, 0.72];
    }
    return J;
  }
  // 左右反転したポーズ（左投手用）
  const MIRROR = { hl: 'hr', hr: 'hl', fl: 'fr', fr: 'fl' };
  function mirrorJoints(J) {
    const M = {};
    for (const k in J) M[MIRROR[k] || k] = [-J[k][0], J[k][1], J[k][2]];
    return M;
  }

  function drawPerson(o) {
    const s = Math.sin(o.face), c = Math.cos(o.face);
    const toW = l => [o.x + c * l[0] + s * l[2], l[1], o.z - s * l[0] + c * l[2]];
    const J = o.J;
    const w = {};
    for (const k in J) w[k] = toW(J[k]);
    if (o.ovW) for (const k in o.ovW) w[k] = o.ovW[k];
    const hipL = toW(add(J.hip, [-0.11, 0, 0])), hipR = toW(add(J.hip, [0.11, 0, 0]));
    const knee = (h, f) => toW([(h[0] + f[0]) / 2, (J.hip[1] + f[1]) / 2 + 0.03, (J.hip[2] + f[2]) / 2 + 0.13]);
    const kneeL = knee([-0.11], J.fl), kneeR = knee([0.11], J.fr);
    const shL = toW(add(J.sh, [-0.19, -0.04, 0])), shR = toW(add(J.sh, [0.19, -0.04, 0]));
    const col = o.col, fwd = [s, 0, c], rgt = [c, 0, -s];
    // ひじ: 肩と手の距離が腕の長さより短ければ、外側・下側へ曲げる
    const ARM = 0.3;
    const elbow = (sh, h) => {
      const v = sub(h, sh), d = Math.hypot(v[0], v[1], v[2]) || 1e-6, u = mul(v, 1 / d);
      const out = add(sub(sh, w.sh), [0, -0.25, 0]);
      const perp = sub(out, mul(u, dot(out, u)));
      const pl = Math.hypot(perp[0], perp[1], perp[2]) || 1e-6;
      return add(mix(sh, h, 0.5), mul(perp, Math.sqrt(Math.max(0, ARM * ARM - d * d / 4)) / pl));
    };
    const elL = elbow(shL, w.hl), elR = elbow(shR, w.hr);
    // すね: 膝下の 45% まではパンツ、その先はストッキング
    const shinL = mix(kneeL, w.fl, 0.45), shinR = mix(kneeR, w.fr, 0.45);
    const toe = f => add(f, add(mul(fwd, 0.13), [0, 0.03, 0]));
    const chest = mix(w.hip, w.sh, 0.55);
    const cc = toCam(chest);
    if (cc[2] <= NEAR) return;
    // 近くの選手だけ輪郭線や顔・文字を描く（遠くでは黒くつぶれるため）
    const big = cam.f * 0.3 / cc[2] > 7;
    const view = norm(sub(cam.pos, chest)), facing = dot(fwd, view);
    const sees = d => dot(norm(d), view) > 0.12;
    const loc = l => toW(add(J.hip, l));   // 腰からの相対位置
    const catcher = o.mitt;
    ctx.globalAlpha = o.alpha == null ? 1 : o.alpha;

    const draw = segs => {
      if (big) for (const g of segs) limb(g[0], g[1], g[2] + 0.035, OUTLINE);
      for (const g of segs) limb(g[0], g[1], g[2], g[3]);
    };
    const dot2 = (p, r, fill, line = big) => {
      const pc = toCam(p);
      if (pc[2] <= NEAR) return null;
      const ps = proj(pc), pr = Math.max(1, cam.f * r / pc[2]);
      if (line) { ctx.fillStyle = OUTLINE; ctx.beginPath(); ctx.arc(ps[0], ps[1], pr + cam.f * 0.018 / pc[2], 0, PI * 2); ctx.fill(); }
      ctx.fillStyle = fill;
      ctx.beginPath(); ctx.arc(ps[0], ps[1], pr, 0, PI * 2); ctx.fill();
      return [ps, pr];
    };
    const poly = (pts, fill) => {
      if (!polyPath(pts)) return;
      ctx.fillStyle = fill; ctx.fill();
      if (big) { ctx.strokeStyle = OUTLINE; ctx.lineWidth = Math.max(1, cam.f * 0.016 / cc[2]); ctx.stroke(); }
    };
    // 体の表面に貼る文字（左右の端を投影して、遠近と向きに合わせて伸縮）
    const decal = (ctr, hw, h, text, fill, stroke) => {
      const a = toCam(add(ctr, mul(rgt, hw))), b = toCam(sub(ctr, mul(rgt, hw)));
      if (a[2] <= NEAR || b[2] <= NEAR) return;
      let p1 = proj(a), p2 = proj(b);
      if (p2[0] < p1[0]) [p1, p2] = [p2, p1];
      const wpx = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      if (wpx < 6) return;
      const fs = cam.f * h / ((a[2] + b[2]) / 2);
      ctx.save();
      ctx.translate((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2);
      ctx.rotate(Math.atan2(p2[1] - p1[1], p2[0] - p1[0]));
      ctx.font = `900 ${fs}px "Arial Black", Impact, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.scale(wpx / ctx.measureText(text).width, 1);
      if (stroke) { ctx.lineWidth = fs * 0.16; ctx.strokeStyle = stroke; ctx.strokeText(text, 0, 0); }
      ctx.fillStyle = fill; ctx.fillText(text, 0, 0);
      ctx.restore();
    };

    // ---- 脚（捕手はレガース） ----
    const legs = [[w.fl, toe(w.fl), 0.1, SHOE], [w.fr, toe(w.fr), 0.1, SHOE],
      [hipL, kneeL, 0.14, col.pants], [hipR, kneeR, 0.14, col.pants]];
    if (catcher) legs.push([kneeL, w.fl, 0.13, C_GEAR], [kneeR, w.fr, 0.13, C_GEAR]);
    else legs.push([kneeL, shinL, 0.12, col.pants], [shinL, w.fl, 0.095, col.sock],
      [kneeR, shinR, 0.12, col.pants], [shinR, w.fr, 0.095, col.sock]);
    draw(legs);

    // ---- 腕（カメラから見て胴体の奥にある腕は先に描く） ----
    const arm = (sh, el, h, left) => ({
      z: toCam(el)[2],
      draw() {
        draw([[sh, el, 0.095, col.shirt], [el, h, 0.075, col.under]]);
        // 左投げはグラブを右手に、ボールを左手に持つ
        if (left !== !!o.lefty && o.glove) {
          const r = o.mitt ? 0.13 : 0.095;
          dot2(h, r, '#8a5427');
          dot2(add(h, [0, 0.01, 0]), r * 0.62, '#a8693a', false);   // 革の明るい面
          dot2(add(h, [0, 0.01, 0]), r * 0.22, '#6a3d1c', false);   // ポケット
        } else if (left === !!o.lefty && o.ball) {
          dot2(h, 0.04, '#fff');
        } else dot2(h, 0.045, o.bat ? col.under : SKIN);   // 打者は手袋
      },
    });
    const arms = [arm(shL, elL, w.hl, true), arm(shR, elR, w.hr, false)].sort((a, b) => b.z - a.z);
    const back = arms.filter(a => a.z > cc[2] + 0.04), front = arms.filter(a => a.z <= cc[2] + 0.04);
    for (const a of back) a.draw();

    // ---- 胴体 ----
    const bz = 0.06;
    draw([[loc([0, 0.1, 0]), chest, 0.28, col.shirt], [chest, w.sh, 0.32, col.shirt], [shL, shR, 0.12, col.shirt], [w.sh, w.head, 0.08, SKIN]]);
    // 腰（パンツ）でシャツの裾を隠す
    draw([[loc([-0.06, 0, 0]), loc([0.06, 0, 0]), 0.17, col.pants]]);
    // ベルト（腰回りの帯）
    if (big) limb(loc([-0.14, bz, 0]), loc([0.14, bz, 0]), 0.07, OUTLINE);
    limb(loc([-0.13, bz, 0]), loc([0.13, bz, 0]), 0.045, col.belt);
    const torsoUp = mix(J.hip, J.sh, 0.62);
    const surf = (z, y = 0) => toW(add(torsoUp, [0, y, z]));
    if (catcher && facing > 0) {
      // プロテクター
      poly([loc([-0.15, 0.12, 0.15]), loc([0.15, 0.12, 0.15]), toW(add(J.sh, [0.17, -0.03, 0.12])), toW(add(J.sh, [-0.17, -0.03, 0.12]))], C_GEAR);
    } else if (big && facing > 0.2) {
      // 前立てのパイピングと胸マーク
      limb(toW(add(J.sh, [0, -0.02, 0.15])), loc([0, bz + 0.03, 0.15]), 0.012, col.sock);
      decal(surf(0.165, 0.02), 0.13, 0.085, col.team, col.sock, 'rgba(255,255,255,0.9)');
    } else if (big && facing < -0.2 && o.num != null) {
      // 背番号
      decal(surf(-0.165, 0.04), 0.07 + 0.035 * String(o.num).length, 0.17, String(o.num), col.sock, OUTLINE);
    }

    // ---- 頭 ----
    const hw = w.head;
    // 耳は頭の前に描くと顔に重なるので先に描く。ヘルメットのイヤーフラップ（投手側=左）は後で上から描く
    const flapSide = col.helmet && !catcher ? -1 : 0;
    const ear = sgn => {
      const d = mul(rgt, sgn);
      if (!big || !sees(d)) return;
      if (sgn === flapSide) return;
      dot2(add(hw, add(mul(d, 0.105), [0, -0.01, 0])), 0.03, SKIN);
    };
    const flap = () => {
      const d = mul(rgt, flapSide);
      if (!flapSide || !sees(add(d, mul(fwd, 0.3)))) return;
      dot2(add(hw, add(add(mul(d, 0.08), mul(fwd, 0.01)), [0, -0.025, 0])), 0.068, col.cap);
    };
    // つば（後ろ向きのときは頭の陰に隠れるので先に描く）
    const brim = () => {
      if (catcher) return;
      const by = col.helmet ? 0.035 : 0.055, near = col.helmet ? 0.09 : 0.07, far = col.helmet ? 0.17 : 0.21;
      const at = (f, r, y) => add(hw, add(add(mul(fwd, f), mul(rgt, r)), [0, y, 0]));
      poly([at(near, -0.105, by), at(near, 0.105, by), at(far, 0.075, by - 0.02), at(far, -0.075, by - 0.02)], col.cap);
    };
    if (facing < 0) brim();
    ear(1); ear(-1);
    const hd = dot2(hw, 0.115, SKIN);
    if (hd) {
      const [hs, hr] = hd;
      // 横・後ろから見ると髪が見える
      if (big && facing < 0.4 && !col.helmet) {
        ctx.save();
        ctx.beginPath(); ctx.arc(hs[0], hs[1], hr, 0, PI * 2); ctx.clip();
        // 後頭部の方向へずらした楕円を頭の形で切り抜く（下端は丸く、襟足は肌を見せる）
        const bc = toCam(add(hw, mul(fwd, -0.07)));
        const bp = bc[2] > NEAR ? proj(bc) : hs;
        ctx.fillStyle = HAIR;
        ctx.beginPath(); ctx.ellipse(bp[0], hs[1] - hr * 0.3, hr * 0.92, hr * 0.85, 0, 0, PI * 2); ctx.fill();
        ctx.restore();
      }
      // 目（顔がこちらを向いているときだけ）
      if (big && facing > 0.1) {
        ctx.fillStyle = '#1d1a1f';
        for (const sg of [-1, 1]) {
          const ed = add(mul(fwd, 0.9), mul(rgt, 0.42 * sg));
          if (!sees(ed)) continue;
          const ec = toCam(add(hw, add(add(mul(fwd, 0.1), mul(rgt, 0.04 * sg)), [0, -0.005, 0])));
          if (ec[2] <= NEAR) continue;
          const es = proj(ec), er = cam.f * 0.016 / ec[2];
          ctx.beginPath(); ctx.ellipse(es[0], es[1], er * 0.8, er * 1.15, 0, 0, PI * 2); ctx.fill();
        }
        // 頬の赤み
        ctx.fillStyle = 'rgba(230,110,90,0.22)';
        for (const sg of [-1, 1]) {
          if (!sees(add(fwd, mul(rgt, 0.8 * sg)))) continue;
          const kc = toCam(add(hw, add(add(mul(fwd, 0.085), mul(rgt, 0.06 * sg)), [0, -0.04, 0])));
          if (kc[2] <= NEAR) continue;
          const ks = proj(kc);
          ctx.beginPath(); ctx.arc(ks[0], ks[1], cam.f * 0.022 / kc[2], 0, PI * 2); ctx.fill();
        }
      }
      // 帽子・ヘルメットのドーム
      const cr = col.helmet || catcher ? 1.16 : 1.06, cy = hs[1] - hr * (col.helmet || catcher ? 0.04 : 0.14);
      ctx.fillStyle = catcher ? C_GEAR : col.cap;
      ctx.beginPath(); ctx.arc(hs[0], cy, hr * cr, PI, 0); ctx.closePath(); ctx.fill();
      if (big) { ctx.strokeStyle = OUTLINE; ctx.lineWidth = Math.max(1, hr * 0.12); ctx.stroke(); }
      ctx.fillStyle = 'rgba(255,255,255,0.28)';   // つや
      ctx.beginPath(); ctx.ellipse(hs[0] - hr * 0.38, cy - hr * 0.6, hr * 0.3, hr * 0.13, -0.45, 0, PI * 2); ctx.fill();
      // 帽子のマーク
      if (big && !col.helmet && !catcher && facing > 0.3) {
        ctx.fillStyle = '#fff';
        ctx.font = `900 ${hr * 0.62}px "Arial Black", sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(col.team[0], hs[0], cy - hr * 0.45);
      }
      // 捕手のマスク
      if (catcher && facing > 0.2 && big) {
        ctx.strokeStyle = '#2b2f38'; ctx.lineWidth = Math.max(1, hr * 0.12);
        ctx.beginPath(); ctx.roundRect(hs[0] - hr * 0.8, hs[1] - hr * 0.35, hr * 1.6, hr * 1.25, hr * 0.4); ctx.stroke();
        ctx.beginPath();
        for (const k of [0.15, 0.5]) { ctx.moveTo(hs[0] - hr * 0.8, hs[1] + hr * k); ctx.lineTo(hs[0] + hr * 0.8, hs[1] + hr * k); }
        ctx.moveTo(hs[0], hs[1] - hr * 0.35); ctx.lineTo(hs[0], hs[1] + hr * 0.9);
        ctx.stroke();
      }
    }
    flap();
    if (facing >= 0) brim();

    for (const a of front) a.draw();
    ctx.globalAlpha = 1;
  }

  // バットの姿勢
  function batPose() {
    const READY_H = [-0.72, 1.3, -0.22], READY_D = norm([0.25, 0.85, -0.45]);
    if (swingStart < 0) {
      // バントの構え: バットを寝かせて、芯がカーソルの位置に来るように前へ出す（姿勢は標準位置基準）
      const want = mode === 'bat' && bunt && !(game.state === 'pitch' && pitch && pitch.pulled) ? 1 : 0;
      buntK = lerp(buntK, want, 0.25);
      if (buntK < 0.01) return { h: READY_H, d: READY_D, p: 0 };
      // バットの角度は打撃の四角の向きに合わせる（縦なら立てて、斜めなら傾けて構える）
      const a = batRot(), BD = norm([Math.cos(a), Math.sin(a) + 0.04, 0.05]);
      const BH = [cursor.x - BD[0] * 0.6 - (bX() - BATTER_X), cursor.y - BD[1] * 0.6, 0.02 - bZ()];
      return { h: mix(READY_H, BH, buntK), d: norm(mix(READY_D, BD, buntK)), p: 0 };
    }
    const p = (clock() - swingStart) / 300;
    const cy = clamp(swingCY, 0.3, 1.4);
    const CONTACT_H = [-0.52, cy + 0.03, 0.02];
    const FINISH_H = [-0.72, 1.35, 0.22];
    const vy0 = clamp((cy - 1.15) * 0.7, -0.5, 0.05);
    const planar = (th, vy) => norm([Math.cos(th), vy, Math.sin(th)]);
    if (p < 0.4) {
      const u = p / 0.4, e = u * u;
      const th = lerp(-150, 0, e) * DEG;
      return { h: mix(READY_H, CONTACT_H, smooth(u)), d: norm(mix(READY_D, planar(th, vy0), smooth(u))), p };
    }
    const u = clamp((p - 0.4) / 0.6, 0, 1);
    return { h: mix(CONTACT_H, FINISH_H, smooth(u)), d: planar(lerp(0, 165, smooth(u)) * DEG, lerp(vy0, 0.45, u)), p };
  }
  function drawBatter() {
    const bp = batPose();
    const off = [bX() - BATTER_X, 0, bZ()];   // バットの姿勢は標準位置基準なので立ち位置ぶんずらす
    bp.h = add(bp.h, off);
    const sw = clamp(bp.p, 0, 1);
    const J = {
      fl: [-0.4, 0, 0.05], fr: [0.38, 0, 0],
      hip: [-0.08 * sw, 0.88, -0.05], sh: [-0.1 * sw, 1.38, -0.02],
      hl: [0, 0, 0], hr: [0, 0, 0], head: [-0.04 - 0.08 * sw, 1.58, 0.02],
    };
    drawPerson({ x: bX(), z: bZ(), face: PI / 2, J, col: BAT_COL, ovW: { hl: bp.h, hr: bp.h }, bat: true, num: mode === 'pitch' ? game.batter % lineup().length + 1 : 51 });
    const mid = add(bp.h, mul(bp.d, 0.42)), tip = add(bp.h, mul(bp.d, 0.86));
    limb(bp.h, mid, 0.035, '#c9995e');
    limb(mid, tip, 0.065, '#d9b07a');
  }

  function drawBall() {
    if (!ballPos) return;
    const lv = game.state === 'pitch' && pitch ? pitch.fx || 0 : 0;
    const fx = FX[lv];
    const c = toCam(ballPos);
    const s = c[2] >= NEAR ? proj(c) : null, r = s ? Math.max(2.2, cam.f * BALL_R / c[2]) : 0;
    // 170km/h 以上: 球に向かう集中線（毎フレーム引き直してちらつかせる）。190km/h 以上は画面の縁も光る
    if (s && fx.lines) {
      if (lv >= 4) {
        const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
        vg.addColorStop(0, 'rgba(255,80,210,0)'); vg.addColorStop(1, `rgba(255,80,210,${0.18 + Math.random() * 0.12})`);
        ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
      }
      const far = Math.hypot(W, H);
      ctx.strokeStyle = `rgba(255,255,255,${0.1 + lv * 0.05})`;
      for (let i = 0; i < fx.lines; i++) {
        const ang = Math.random() * PI * 2, r0 = Math.max(r * 5, 50) + Math.random() * Math.min(W, H) * 0.3;
        const dx = Math.cos(ang), dy = Math.sin(ang);
        ctx.lineWidth = 1 + Math.random() * (lv - 1);
        ctx.beginPath(); ctx.moveTo(s[0] + dx * r0, s[1] + dy * r0); ctx.lineTo(s[0] + dx * far, s[1] + dy * far); ctx.stroke();
      }
    }
    if (ballTrail.length > 1) {
      for (let i = 1; i < ballTrail.length; i++) {
        const a = toCam(ballTrail[i - 1]), b = toCam(ballTrail[i]);
        if (a[2] < NEAR || b[2] < NEAR) continue;
        const sa = proj(a), sb = proj(b);
        const k = i / ballTrail.length;
        const w = Math.max(1.5, cam.f * BALL_R * fx.w / b[2]);
        ctx.strokeStyle = `rgba(${fx.rgb},${k * fx.a})`;
        ctx.lineWidth = w;
        ctx.beginPath(); ctx.moveTo(sa[0], sa[1]); ctx.lineTo(sb[0], sb[1]); ctx.stroke();
        // 170km/h 以上は残像の芯を白く光らせる
        if (lv >= 2) {
          ctx.strokeStyle = `rgba(255,255,255,${k * 0.7})`;
          ctx.lineWidth = w * 0.4;
          ctx.beginPath(); ctx.moveTo(sa[0], sa[1]); ctx.lineTo(sb[0], sb[1]); ctx.stroke();
        }
      }
    }
    if (!s) return;
    // 170km/h 以上: 球のまわりの光（速いほど大きく）
    if (lv >= 2) {
      const gr = r * (1.6 + lv * 0.7);
      const gl = ctx.createRadialGradient(s[0], s[1], r * 0.5, s[0], s[1], gr);
      gl.addColorStop(0, `rgba(${fx.rgb},0.75)`); gl.addColorStop(1, `rgba(${fx.rgb},0)`);
      ctx.fillStyle = gl;
      ctx.beginPath(); ctx.arc(s[0], s[1], gr, 0, PI * 2); ctx.fill();
    }
    const g = ctx.createRadialGradient(s[0] - r * 0.3, s[1] - r * 0.3, r * 0.1, s[0], s[1], r);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.7, '#f1efe8'); g.addColorStop(1, '#b9b4a8');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(s[0], s[1], r, 0, PI * 2); ctx.fill();
    if (r > 6) {
      ctx.strokeStyle = '#d23b3b'; ctx.lineWidth = Math.max(1, r * 0.12);
      ctx.beginPath(); ctx.arc(s[0] - r * 0.9, s[1], r * 0.7, -0.9, 0.9); ctx.stroke();
      ctx.beginPath(); ctx.arc(s[0] + r * 0.9, s[1], r * 0.7, PI - 0.9, PI + 0.9); ctx.stroke();
    }
    if (r < 4 && game.state === 'play') {
      ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(s[0], s[1], r + 5, 0, PI * 2); ctx.stroke();
    }
  }

  function drawZone() {
    const { x0, x1, y0, y1 } = ZONE;
    const q = [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]];
    if (polyPath(q)) {
      ctx.fillStyle = 'rgba(255,255,255,0.06)'; ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 2; ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 1;
    for (let i = 1; i < 3; i++) {
      const x = lerp(x0, x1, i / 3), y = lerp(y0, y1, i / 3);
      for (const [a, b] of [[[x, y0, 0], [x, y1, 0]], [[x0, y, 0], [x1, y, 0]]]) {
        const ca = toCam(a), cb = toCam(b);
        if (ca[2] < NEAR || cb[2] < NEAR) continue;
        const sa = proj(ca), sb = proj(cb);
        ctx.beginPath(); ctx.moveTo(sa[0], sa[1]); ctx.lineTo(sb[0], sb[1]); ctx.stroke();
      }
    }
    if (lastCross && lastCross.p && game.state === 'between') {
      const pts = [];
      for (let i = 0; i < 20; i++) { const a = i / 20 * PI * 2; pts.push([lastCross.p[0] + Math.cos(a) * BALL_R * 1.2, lastCross.p[1] + Math.sin(a) * BALL_R * 1.2, 0]); }
      if (polyPath(pts)) { ctx.strokeStyle = lastCross.strike ? '#ffd84a' : '#5fe07a'; ctx.lineWidth = 2.5; ctx.stroke(); }
    }
  }
  // タイミングガイド: 今スイングすれば当たるタイミングなら 0〜1（1 がジャスト）、それ以外は 0
  function timingGlow() {
    if (!timingAid || game.state !== 'pitch' || !pitch || pitch.swung) return 0;
    const early = pitch.T * hitS() - ((clock() - pitch.t0) / 1000 + HIT_LEAD);
    const k = Math.abs(early) / D.win;
    return k > 1 ? 0 : 1 - k * k;
  }
  // バントの構え: 横長の帯（寝かせたバット）。引いたら薄くする
  function drawBuntCursor() {
    const pulled = game.state === 'pitch' && pitch && pitch.pulled;
    const rot = batRot();
    if (polyPath(boxPts(cursor.x, cursor.y, BUNT.rx, BUNT.ry, rot))) {
      ctx.fillStyle = pulled ? 'rgba(200,200,220,0.06)' : 'rgba(210,150,255,0.2)'; ctx.fill();
      ctx.strokeStyle = pulled ? 'rgba(200,200,220,0.4)' : 'rgba(225,175,255,0.95)'; ctx.lineWidth = 2.5; ctx.stroke();
    }
    // 中央の線 = バット
    const ux = Math.cos(rot) * BUNT.rx, uy = Math.sin(rot) * BUNT.rx;
    const a = toCam([cursor.x - ux, cursor.y - uy, 0]), b = toCam([cursor.x + ux, cursor.y + uy, 0]);
    if (a[2] < NEAR || b[2] < NEAR) return;
    const sa = proj(a), sb = proj(b);
    ctx.strokeStyle = pulled ? 'rgba(220,220,230,0.35)' : 'rgba(255,240,255,0.9)'; ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath(); ctx.moveTo(sa[0], sa[1]); ctx.lineTo(sb[0], sb[1]); ctx.stroke();
    ctx.setLineDash([]);
  }
  function drawCursor() {
    if (bunt) { drawBuntCursor(); return; }
    const rot = batRot();
    const tg = timingGlow();
    if (polyPath(boxPts(cursor.x, cursor.y, D.rx, D.ry, rot))) {
      if (tg > 0) {
        // 打ち頃: 枠を緑に光らせる（ジャストに近いほど明るく太く）
        ctx.fillStyle = `rgba(80,255,120,${0.14 + 0.2 * tg})`; ctx.fill();
        ctx.strokeStyle = `rgba(90,255,130,${0.75 + 0.25 * tg})`; ctx.lineWidth = 3 + 3 * tg;
        ctx.shadowColor = 'rgba(80,255,120,0.9)'; ctx.shadowBlur = 8 + 12 * tg;
        ctx.stroke();
        ctx.shadowBlur = 0;
      } else {
        ctx.fillStyle = 'rgba(255,216,40,0.16)'; ctx.fill();
        ctx.strokeStyle = 'rgba(255,216,40,0.95)'; ctx.lineWidth = 2.5; ctx.stroke();
      }
    }
    // ヒットの四角
    const s = D.ry * HIT_SQ;
    if (polyPath(boxPts(cursor.x, cursor.y, s, s, rot))) {
      ctx.fillStyle = 'rgba(120,230,255,0.14)'; ctx.fill();
      ctx.strokeStyle = 'rgba(120,230,255,0.9)'; ctx.lineWidth = 2; ctx.stroke();
    }
    const cc = toCam([cursor.x, cursor.y, 0]);
    if (cc[2] < NEAR) return;
    const c = proj(cc);
    // ホームランの円
    const r = cam.f * D.ry * HR_R / cc[2];
    ctx.fillStyle = 'rgba(255,120,80,0.2)';
    ctx.beginPath(); ctx.arc(c[0], c[1], r, 0, PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,240,150,0.9)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(c[0], c[1], r, 0, PI * 2); ctx.stroke();
    // 照準の線は四角の長い辺の向きに合わせる（画面の y は下向きなので sin を反転）
    const ux = Math.cos(rot), uy = -Math.sin(rot);
    ctx.beginPath();
    ctx.moveTo(c[0] - ux * r * 1.8, c[1] - uy * r * 1.8); ctx.lineTo(c[0] - ux * r * 0.6, c[1] - uy * r * 0.6);
    ctx.moveTo(c[0] + ux * r * 0.6, c[1] + uy * r * 0.6); ctx.lineTo(c[0] + ux * r * 1.8, c[1] + uy * r * 1.8);
    ctx.stroke();
  }

  function zoneCircle(x, y, r, n = 40) {
    const pts = [];
    for (let i = 0; i < n; i++) { const a = i / n * PI * 2; pts.push([x + Math.cos(a) * r, y + Math.sin(a) * r, 0]); }
    return polyPath(pts);
  }
  // ピッチング: 狙いの的・予想軌道・コントロールリング
  function drawAim() {
    const st = game.state;
    if (st === 'aim') {
      const p = idealPitch(selPitch);
      ctx.setLineDash([3, 5]);
      ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 2;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= 30; i++) {
        const c = toCam(pitchPos(p, i / 30));
        if (c[2] < NEAR) continue;
        const s = proj(c);
        if (started) ctx.lineTo(s[0], s[1]); else { ctx.moveTo(s[0], s[1]); started = true; }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const g = meter && meter.acc !== null ? meter.grade : '';
    const col = g === 'PERFECT' ? '#6fe8ff' : g === 'GOOD' ? '#5fe07a' : g === 'BAD' ? '#ff6464' : 'rgba(255,216,40,0.95)';
    if (zoneCircle(cursor.x, cursor.y, RING_HIT)) {
      ctx.fillStyle = 'rgba(255,216,40,0.2)'; ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 2.5; ctx.stroke();
    }
    const cc = toCam([cursor.x, cursor.y, 0]);
    if (cc[2] > NEAR) {
      const c = proj(cc), r = Math.max(5, cam.f * RING_HIT / cc[2]);
      ctx.strokeStyle = col; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(c[0] - r - 9, c[1]); ctx.lineTo(c[0] - r - 2, c[1]);
      ctx.moveTo(c[0] + r + 2, c[1]); ctx.lineTo(c[0] + r + 9, c[1]);
      ctx.moveTo(c[0], c[1] - r - 9); ctx.lineTo(c[0], c[1] - r - 2);
      ctx.moveTo(c[0], c[1] + r + 2); ctx.lineTo(c[0], c[1] + r + 9);
      ctx.stroke();
    }
    if (st === 'windup' && meter && meter.acc === null && game.st >= 0.1) {
      const r = ringR(game.st);
      if (r > 0 && zoneCircle(cursor.x, cursor.y, r)) { ctx.strokeStyle = 'rgba(255,140,60,0.95)'; ctx.lineWidth = 3; ctx.stroke(); }
    }
  }

  function drawGround() {
    const F = field;
    fillPoly(GEO.outline, F.grass);
    if (F.stripe !== F.grass) for (const s of GEO.stripes) fillPoly(s, F.stripe);
    fillPoly(GEO.track, F.track);
    fillPoly(GEO.dirt, F.dirt);
    fillPoly(GEO.infieldGrass, F.infield);
    for (const b of GEO.baseDirt) fillPoly(b, '#c4935f');
    fillPoly(GEO.homeDirt, '#c4935f');
    fillPoly(GEO.mound, '#c99a66');
    fillPoly(GEO.rubber, '#f4f4f0');
    for (const l of GEO.lines) fillPoly(l, 'rgba(250,250,245,0.92)');
    fillPoly(GEO.plate, '#fafaf5');
    for (const b of GEO.bases) fillPoly(b, '#fafaf5');
  }
  function drawFar() {
    if (!farSorted.length) farSorted.push(...GEO.far);
    const p = cam.pos;
    for (const q of farSorted) { const c = q.c; q.d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2; }
    farSorted.sort((a, b) => b.d - a.d);
    ctx.lineWidth = 1;
    for (const q of farSorted) {
      if (q.pole) { limb(q.a, q.b, 0.35, q.color); continue; }
      if (!polyPath(q.pts)) continue;
      ctx.fillStyle = q.color; ctx.fill();
      if (q.seam) { ctx.strokeStyle = q.color; ctx.lineWidth = 1; ctx.stroke(); }
      if (q.top) limb(q.pts[3], q.pts[2], 0.25, q.top);
    }
  }

  function render() {
    updateBasis();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const st = game.state;
    const inGame = st !== 'title' && st !== 'over';
    const rainy = weather.rain && inGame, night = weather.night && inGame;
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    const SKY = field.roof ? ['#8d939c', '#b4bac3', '#d2d6dc']   // ドームは屋根の内側（屋根の帯は drawFar で描く）
      : night ? (rainy ? ['#0a0f17', '#1b2330', '#343e4c'] : ['#040a1a', '#10203f', '#2c3f66'])   // ナイター（地平線は照明で少し明るい）
      : rainy ? ['#4f5d6e', '#8c9aab', '#c2cbd5'] : ['#2b67bd', '#86bff0', '#d6edfc'];   // 雨は曇り空
    sky.addColorStop(0, SKY[0]); sky.addColorStop(0.55, SKY[1]); sky.addColorStop(1, SKY[2]);
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
    if (night && !rainy) drawStars();

    drawGround();
    drawFar();
    if (night) drawNight();

    const batting = st === 'aim' || st === 'windup' || st === 'pitch' || st === 'hbp' || st === 'between' || st === 'hitstop';

    // 投球練習はブルペンのイメージで投手と捕手だけ
    const crew = practice && st !== 'title' ? fielders.slice(0, 2) : fielders;

    // 影
    for (const f of crew) groundEllipse(f.x, f.z, 0.45, 'rgba(0,0,0,0.25)');
    for (const r of runners) { const p = runnerPos(r.b); groundEllipse(p[0], p[2], 0.45, 'rgba(0,0,0,0.25)'); }
    if (ballPos && st !== 'pitch') {
      const a = clamp(0.45 - ballPos[1] * 0.006, 0.12, 0.45);
      groundEllipse(ballPos[0], ballPos[2], 0.14 + Math.min(0.6, ballPos[1] * 0.004), `rgba(0,0,0,${a})`);
    }

    // 奥から手前に並べて描画
    const objs = [];
    const push = (p, fn) => { const c = toCam(p); if (c[2] > NEAR) objs.push({ d: c[2], fn }); };

    crew.forEach((f, i) => {
      let J, alpha = 1, glove = true, mitt = false, ovW = null, ball = false;
      if (i === 0 && (st === 'aim' || st === 'windup' || st === 'pitch' || st === 'hbp' || st === 'hitstop' || (st === 'play' && play.t < reactT(f)))) {
        const arm = armKey();
        J = st === 'aim' ? pitcherJoints('set')
          : st === 'windup' ? pitcherJoints(game.st < 0.25 ? 'set' : 'wind', clamp((game.st - 0.25) / (WINDUP - 0.25), 0, 1), arm) : pitcherJoints('follow', 0, arm);
        ball = st === 'windup' || st === 'aim';
      } else if (i === 1 && batting) {
        // 打席視点ではキャッチャーの体がゾーンに重なるのでミットだけ描く
        if (cam.pos[2] < 0) {
          push(catcherMitt, () => {
            const c = toCam(catcherMitt);
            if (c[2] < NEAR) return;
            const s = proj(c);
            ctx.fillStyle = 'rgba(122,74,34,0.55)';
            ctx.beginPath(); ctx.arc(s[0], s[1], cam.f * 0.13 / c[2], 0, PI * 2); ctx.fill();
          });
          return;
        }
        J = poseJoints('crouch'); mitt = true;
        ovW = { hl: catcherMitt };
      } else if (f.moving) J = poseJoints('run', f.phase);
      else if (st === 'play' || st === 'between') J = poseJoints('stand');
      else J = poseJoints('ready');
      if (f.hasBall) ball = true;
      // 投手が左投げなら左右反転して描く
      const lefty = i === 0 && isLefty();
      if (lefty) J = mirrorJoints(J);
      push([f.x, 1, f.z], () => drawPerson({ x: f.x, z: f.z, face: f.face, J, col: DEF_COL, alpha, glove, mitt, ovW, ball, lefty, num: UNI_NUM[f.id] }));
    });

    for (const r of runners) {
      if (r.out && st === 'between') continue;
      const p = runnerPos(r.b);
      const i = clamp(Math.floor(r.b), 0, 3);
      const nb = BASES[Math.min(i + 1, 4)], pb = BASES[i];
      const face = Math.atan2(nb[0] - pb[0], nb[2] - pb[2]);
      const moving = r.b < r.target && (st === 'play' || st === 'between');
      const J = moving ? poseJoints('run', r.b * 27.43 * 2.4) : poseJoints('stand');
      push([p[0], 1, p[2]], () => drawPerson({ x: p[0], z: p[2], face, J, col: BAT_COL }));
    }

    if (batterVisible && st !== 'title' && st !== 'over') push([bX(), 1, bZ()], drawBatter);
    if (batting) push([0, 0.78, 0], drawZone);
    if (ballPos) push(ballPos, drawBall);

    objs.sort((a, b) => b.d - a.d);
    for (const o of objs) o.fn();

    if (mode === 'bat' && (st === 'windup' || st === 'pitch')) drawCursor();
    if (mode === 'pitch' && (st === 'aim' || st === 'windup')) drawAim();
    if (rainy) drawRain();

    // 紙吹雪
    for (const p of particles) {
      ctx.save();
      ctx.translate(p.x, p.y); ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      ctx.globalAlpha = clamp(p.life, 0, 1);
      ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      ctx.restore();
    }
    if (flash > 0) { ctx.fillStyle = `rgba(255,255,255,${flash * 0.5})`; ctx.fillRect(0, 0, W, H); }
  }

  // ---- ナイター ----
  // 夜空の星（画面の上の方に固定で散らす）
  function drawStars() {
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    for (let i = 0; i < 70; i++) {
      const x = ((i * 0.6180339) % 1) * W, y = ((i * 0.7548777) % 1) * H * 0.45, s = 1 + (i % 3) * 0.5;
      ctx.fillRect(x, y, s, s);
    }
  }
  // 外野とスタンドを夜の暗さに沈め、照明塔を描いて光らせる（このあと描く選手・ボールは照明に照らされて明るいまま）
  function drawNight() {
    ctx.fillStyle = 'rgba(8,16,40,0.32)';
    ctx.fillRect(0, 0, W, H);
    for (const L of GEO.lights) limb(L.base, L.top, 0.5, '#2a2f3a');
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const L of GEO.lights) {
      const c = toCam(L.top);
      if (c[2] < NEAR) continue;
      const s = proj(c), r = Math.max(2, cam.f * 3 / c[2]);   // 照明の板は幅 6m ほど
      const g = ctx.createRadialGradient(s[0], s[1], 0, s[0], s[1], r * 7);
      g.addColorStop(0, 'rgba(255,248,220,0.55)');
      g.addColorStop(0.25, 'rgba(255,240,200,0.18)');
      g.addColorStop(1, 'rgba(255,240,200,0)');
      ctx.fillStyle = g;
      ctx.fillRect(s[0] - r * 7, s[1] - r * 7, r * 14, r * 14);
      ctx.fillStyle = '#fffbe8';
      ctx.fillRect(s[0] - r, s[1] - r * 0.55, r * 2, r * 1.1);
    }
    ctx.restore();
  }
  // 雨: 画面全体に斜めの雨筋を流す（位置は番号から決まるので毎フレーム同じ並びで動く）
  function drawRain() {
    const t = performance.now() / 1000;
    ctx.strokeStyle = 'rgba(215,228,245,0.38)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < 120; i++) {
      const sx = (i * 0.6180339) % 1, sy = (i * 0.7548777) % 1, sp = 0.9 + ((i * 0.5698403) % 1) * 0.6;
      const x = ((sx + t * 0.05) % 1) * (W + 40) - 20, y = ((sy + t * sp) % 1) * (H + 40) - 20;
      ctx.moveTo(x, y); ctx.lineTo(x - 4, y + 18);
    }
    ctx.stroke();
  }
  function confetti(n = 180) {
    const cols = ['#ffd43a', '#ff5a5a', '#5fe07a', '#6fc8ff', '#ffffff', '#ff9a3a'];
    for (let i = 0; i < n; i++) {
      particles.push({ x: rand(0, W), y: rand(-H * 0.3, -10), vx: rand(-60, 60), vy: rand(40, 180), r: rand(0, PI), vr: rand(-8, 8), c: cols[i % cols.length], s: rand(6, 12), life: rand(2.5, 4.5) });
    }
  }

  // =========================================================
  //  トーナメント（プロを除く9校＋自分の10チーム）
  //  6チームがシードで2回戦から登場し、残りの4チームが1回戦を戦う。自分の枠も抽選で、シードなら3連勝、1回戦からなら4連勝で優勝
  // =========================================================
  const TOUR_TEAMS = Object.keys(SCHOOLS).filter(k => k !== 'pro');
  const TOUR_ROUNDS = ['1回戦', '2回戦', '準決勝', '決勝'];
  const TOUR_SEEDS = 6;
  // CPU 同士の試合の強さ（atk: 打力, def: 投手力と守備力。中堅校が 1）
  const TOUR_POWER = {
    weak:   { atk: 0.55, def: 0.6 },
    mid:    { atk: 1.0,  def: 1.0 },
    slug:   { atk: 1.4,  def: 0.9 },
    ace:    { atk: 0.95, def: 1.5 },
    speed:  { atk: 1.15, def: 1.2 },
    soft:   { atk: 0.95, def: 1.3 },
    wall:   { atk: 0.8,  def: 1.45 },
    strong: { atk: 1.25, def: 1.3 },
    king:   { atk: 1.6,  def: 1.7 },
  };
  // pre: 1回戦の4チーム（左から2チームずつ対戦。'me' が自分）
  // slots: 2回戦の8枠（左から2つずつ対戦）。学校名ならシード校、数字 i なら1回戦の i 番目の試合の勝者
  // res[r][i]: r 回戦目（0: 1回戦）の左から i 番目の試合の結果 { s: [左の得点, 右の得点], w: 勝ったチーム }
  // round: 自分が次に戦う回戦, out: 敗退した, champ: 優勝したチーム
  // start: 自分が最初に戦う回戦（シードなら 1）
  const tour = { pre: [], slots: [], res: [], round: 0, start: 0, out: false, champ: null };
  const teamName = k => (k === 'me' ? '自分' : SCHOOLS[k].name);
  // r 回戦目の i 番目の試合で当たる2チーム（前の回戦の試合が終わっていなければ undefined）
  const tourTeams = (r, i) => {
    if (r === 0) return [tour.pre[2 * i], tour.pre[2 * i + 1]];
    if (r === 1) return [tour.slots[2 * i], tour.slots[2 * i + 1]].map(s => (typeof s === 'number' ? tour.res[0][s] && tour.res[0][s].w : s));
    return [tour.res[r - 1][2 * i], tour.res[r - 1][2 * i + 1]].map(m => m && m.w);
  };
  const tourN = r => (r ? tour.slots.length >> r : tour.pre.length >> 1);   // r 回戦目の試合数
  // 自分がシードなら2回戦からは自分の枠の位置、1回戦からなら自分の1回戦の勝者が入る枠の位置で決まる
  const myMatch = r => {
    if (!r) return tour.pre.indexOf('me') >> 1;
    const p = tour.slots.indexOf('me');
    return (p >= 0 ? p : tour.slots.indexOf(tour.pre.indexOf('me') >> 1)) >> r;
  };
  const tourOpp = () => tourTeams(tour.round, myMatch(tour.round)).find(k => k !== 'me');
  const tourDone = () => tour.out || tour.champ === 'me';
  function newTour() {
    const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    // 強さ（打力×投手力）の順に並べ、上位がシード
    const P = TOUR_POWER, rank = [...TOUR_TEAMS].sort((a, b) => P[b].atk * P[b].def - P[a].atk * P[a].def);
    // 自分の枠も抽選: 10枠のうちシード枠（6つ）を引けば2回戦から、そうでなければ1回戦から
    const meSeed = Math.random() < TOUR_SEEDS / (TOUR_TEAMS.length + 1);
    let seeds, pre;
    if (meSeed) {
      seeds = rank.slice(0, TOUR_SEEDS - 1);
      seeds.splice(Math.floor(Math.random() * TOUR_SEEDS), 0, 'me');   // シードの中のどこに入るかも抽選
      pre = shuffle(rank.slice(TOUR_SEEDS - 1));
    } else {
      seeds = rank.slice(0, TOUR_SEEDS);
      pre = shuffle(['me', ...rank.slice(TOUR_SEEDS)]);
    }
    // 第1・第2シードは両端に置いて決勝まで当たらないようにし、それぞれ1回戦の勝者と戦う。残りのシードは抽選で真ん中へ
    const mid = shuffle(seeds.slice(2));
    let slots = [seeds[0], 0, ...mid, 1, seeds[1]];
    if (Math.random() < 0.5) slots = slots.reverse();
    const start = meSeed ? 1 : 0;
    Object.assign(tour, { pre, slots, res: TOUR_ROUNDS.map(() => []), round: start, start, out: false, champ: null });
    if (meSeed) simRound(0);   // シードの自分は1回戦が終わるのを待って、その勝者と当たる
  }
  // CPU 同士の試合（b が後攻）。1イニングの得点は平均 l の幾何分布（無得点の回が多く、ときどき大量点）
  function simGame(a, b) {
    const n = vsm.innings, P = TOUR_POWER;
    const half = (x, y, tb) => {
      const l = 0.5 * P[x].atk / P[y].def + (tb ? 0.9 : 0);   // タイブレークは走者がいるので点が入りやすい
      let r = 0;
      while (Math.random() < l / (1 + l)) r++;
      return r;
    };
    let sa = 0, sb = 0;
    for (let inn = 1; ; inn++) {
      const tb = inn > n;
      sa += half(a, b, tb);
      if (inn >= n && sb > sa) break;   // 最終回の表を終えて後攻がリードしていれば裏は無し
      const r = half(b, a, tb);
      // サヨナラ: 決勝点が入った時点で終わる（たまにホームランなどでまとめて入る）
      if (inn >= n && sb + r > sa) { sb += Math.random() < 0.3 ? r : sa - sb + 1; break; }
      sb += r;
      if (inn >= n && sa !== sb) break;
      if (inn >= n + 15) { sb++; break; }   // 念のための打ち切り（まず起きない）
    }
    return { s: [sa, sb], w: sa > sb ? a : b };
  }
  function simRound(r) {
    for (let i = 0; i < tourN(r); i++) if (!tour.res[r][i]) tour.res[r][i] = simGame(...tourTeams(r, i));
  }
  // 自分の試合の結果を書き込み、同じ回戦の他の試合も決める。負けたら決勝まで進めて優勝校を決める
  function tourRecord(me, cpu) {
    const r = tour.round, [a, b] = tourTeams(r, myMatch(r));
    tour.res[r][myMatch(r)] = { s: a === 'me' ? [me, cpu] : [cpu, me], w: me > cpu ? 'me' : a === 'me' ? b : a };
    simRound(r);
    if (me > cpu) { if (++tour.round >= TOUR_ROUNDS.length) tour.champ = 'me'; return; }
    tour.out = true;
    for (let k = r + 1; k < TOUR_ROUNDS.length; k++) simRound(k);
    tour.champ = tour.res[TOUR_ROUNDS.length - 1][0].w;
  }
  // 試合を終えたときの一言（結果を記録して、他の試合も進める）
  function tourNote(t, base) {
    const r = tour.round, last = r === TOUR_ROUNDS.length - 1, win = t.me > t.cpu;
    tourRecord(t.me, t.cpu);
    $('ovLbl').textContent = `${TOUR_ROUNDS[r]}　自分 - ${SCHOOLS[selSchool].name}`;
    let note = win ? (last ? (base === '勝利！' ? '優勝！' : base.replace('！', 'で優勝！')) : `${base}　${TOUR_ROUNDS[r + 1]}進出`)
      : (vsm.walkoff ? 'サヨナラ負けで' : '') + (last ? '準優勝' : `${TOUR_ROUNDS[r]}敗退…`);
    if (game.inning > vsm.innings) note = `延長${game.inning}回　${note}`;
    if (tour.champ === 'me') setTimeout(() => { confetti(240); sfx.score(); }, 400);
    return note;
  }
  // 組み合わせ表: 下に縦書きの学校名、上へ線を伸ばし、勝ち上がりを金色でつなぐ。得点は線の内側に書く
  // シード校の線は学校名から2回戦の高さまでまっすぐ伸ばす
  function bracketHTML() {
    const CW = 60, Y = [198, 160, 122, 84, 46];   // CW: 1チームの幅, Y[0]: 学校名の上端, Y[r + 1]: r 回戦目の横線の高さ
    const d = { b: '', n: '', w: '' };      // b: まだ・負け, n: これから自分が戦う試合, w: 勝ち上がり
    const lost = new Set(), cols = [];      // cols: 左から並ぶ学校
    let txt = '';
    const leaf = k => ({ x: CW * (cols.push(k) - 0.5), y: Y[0] });
    // r 回戦目の i 番目の試合（左右の線の下端が a, b）を描き、勝者の線が上へ伸びる点を返す
    const match = (r, i, a, b) => {
      const y = Y[r + 1], xm = (a.x + b.x) / 2;
      const [ta, tb] = tourTeams(r, i), m = tour.res[r][i];
      const pa = `M${a.x} ${a.y}V${y}H${xm}`, pb = `M${b.x} ${b.y}V${y}H${xm}`;
      if (m) {
        d[m.w === ta ? 'w' : 'b'] += pa;
        d[m.w === tb ? 'w' : 'b'] += pb;
        lost.add(m.w === ta ? tb : ta);
        txt += `<text x="${a.x + 6}" y="${y + 21}"${m.w === ta ? ' class="on"' : ''}>${m.s[0]}</text>`
          + `<text x="${b.x - 6}" y="${y + 21}" text-anchor="end"${m.w === tb ? ' class="on"' : ''}>${m.s[1]}</text>`;
      } else d[!tourDone() && r === tour.round && (ta === 'me' || tb === 'me') ? 'n' : 'b'] += pa + pb;
      return { x: xm, y };
    };
    let nodes = tour.slots.map(s => (typeof s === 'number' ? match(0, s, leaf(tour.pre[2 * s]), leaf(tour.pre[2 * s + 1])) : leaf(s)));
    for (let r = 1; r < TOUR_ROUNDS.length; r++) {
      const nx = [];
      for (let i = 0; i < nodes.length / 2; i++) nx.push(match(r, i, nodes[2 * i], nodes[2 * i + 1]));
      nodes = nx;
    }
    const c = tour.champ;
    d[c ? 'w' : 'b'] += `M${nodes[0].x} ${nodes[0].y}V0`;   // 決勝から優勝枠へ
    const champ = `<div class="tr-champ${c ? ' on' : ''}${c === 'me' ? ' me' : ''}">優勝<b>${c ? teamName(c) : '？'}</b></div>`;
    const svg = `<svg viewBox="0 0 ${CW * cols.length} ${Y[0]}" aria-hidden="true">`
      + ['b', 'n', 'w'].map(k => (d[k] ? `<path class="tr-${k}" d="${d[k]}"/>` : '')).join('') + txt + '</svg>';
    const names = cols.map((k, i) =>
      `<span class="${k === 'me' ? 'me' : ''}${lost.has(k) ? ' lost' : ''}${c === k ? ' champ' : ''}" style="--i:${i}">${teamName(k)}</span>`).join('');
    return `${champ}${svg}<div class="tr-names" style="--n:${cols.length}">${names}</div>`;
  }
  // トーナメント表の画面。fresh: 抽選したばかり（学校名を順に出す）
  function showTour(fresh = false) {
    ['title', 'over', 'hud', 'arsenal'].forEach(id => $(id).classList.add('hidden'));
    document.body.classList.remove('playing');
    const el = $('bracket');
    el.innerHTML = bracketHTML();
    el.classList.toggle('draw', fresh);
    const r = tour.round, R = TOUR_ROUNDS.length;
    let ttl = 'トーナメント表', msg, desc = '', go = 'プレイボール';
    if (tour.champ === 'me') {
      ttl = '優勝！';
      msg = `<span class="me">自分</span>が${R - tour.start}連勝で頂点に立った！`;
      go = '新しいトーナメントへ';
      confetti(160);
    } else if (tour.out) {
      msg = `${r === R - 1 ? '準優勝' : TOUR_ROUNDS[r] + '敗退…'}　優勝は <b>${teamName(tour.champ)}</b>`;
      go = 'もう一度挑戦する';
    } else {
      const o = tourOpp();
      msg = `${TOUR_ROUNDS[r]}　<span class="me">自分</span> vs <b>${SCHOOLS[o].name}</b>`;
      desc = SCHOOLS[o].desc;
    }
    $('tourTtl').textContent = ttl;
    $('tourMsg').innerHTML = msg;
    $('tourDesc').textContent = desc;
    $('tourGo').textContent = go;
    $('tour').classList.remove('hidden');
  }

  // =========================================================
  //  ゲーム進行
  // =========================================================
  function resetGame() {
    Object.assign(game, { outs: 0, balls: 0, strikes: 0, runs: 0, hits: 0, hrs: 0, best: 0, inning: 1, ks: 0, bb: 0, pitches: 0, batter: 0 });
    runners = []; pitch = null; play = null; ballPos = null; ballTrail = [];
    $('pitchInfo').classList.remove('show');
    batterVisible = !practice; swingStart = -1;
    stamina = 100; meter = null; relievers = RELIEVERS;
    setBunt(false); buntK = 0; setStealSign(false);
    Object.assign(prac, { strikes: 0, perfect: 0, best: 0, miss: 0 });
    cpuMem.kmh = 146; cpuMem.last = '';
    lockPitchUI(true);
    $('pSpeed').textContent = '';
    resetFielders(true);
    cursor.x = 0; cursor.y = 0.78;
    updateHUD();
  }
  function applyModeUI() {
    const P = mode === 'pitch', touch = document.body.classList.contains('touch');
    document.body.classList.toggle('pmode', P);
    document.body.classList.toggle('practice', practice);
    document.body.classList.toggle('vs', vs);
    document.body.classList.toggle('tour', tourOn);
    $('startBtn').textContent = tourOn ? '組み合わせ抽選' : 'プレイボール';
    $('help').textContent = practice
      ? 'マウスで狙う ／ クリックで投球 → リングが的に重なる瞬間にもう一度クリック ／ 1〜0・-・^・¥・@・[・;・:・,・.・/キーで球種 ／ Escで終了'
      : P ? 'マウスで狙う ／ クリックで投球 → 縮むリングが的に重なる瞬間にもう一度クリック ／ 1〜6キーで球種 ／ Cで投手交代 ／ Eで申告敬遠'
      : touch ? '画面をなぞってカーソル移動 ／ ボタンでスイング' : 'マウスでカーソル移動 ／ クリック・スペースでスイング ／ I・J・K・Lで立ち位置 ／ Xでパス';
    $('swingBtn').textContent = P ? '投げる' : 'スイング';
    // 試合では対戦校を左上（スコアの上）に出す
    const lbl = $('runsLbl');
    if (vs) lbl.innerHTML = `自分 - <b class="vs-name">${SCHOOLS[selSchool].name}</b>`;
    else lbl.textContent = practice ? '球数' : P ? '失点' : '得点';
    lbl.classList.toggle('vs-lbl', vs);
  }
  // ピッチャー視点の変化方向（+x は画面左）
  function pitchArrow(n, lefty = myLefty, arm = myArm) {
    const d = PITCHES[n], A = ARM_STYLES[arm];
    const by = vBreak(d, A) + (d.drop || 0), bx = (lefty ? -d.bx : d.bx) * A.bx;
    return d.knuckle ? '?' : d.arc ? '⌒' : Math.hypot(bx, by) < 0.15 ? '●'
      : `<span class="arw" style="transform:rotate(${Math.round(Math.atan2(-by, -bx) / DEG)}deg)">→</span>`;
  }
  function buildPitchButtons() {
    myPitches = practice ? P_TYPES.slice() : P_TYPES.filter(n => n === 'ストレート' || curArsenal.includes(n));
    $('pitchBtns').innerHTML = myPitches.map((n, i) =>
      `<button data-p="${n}"><i>${P_KEYS[i]}</i>${pitchArrow(n)}<span class="pc-only">${n}</span><span class="touch-only">${P_SHORT[n] || n}</span></button>`
    ).join('');
    document.querySelectorAll('#pitchBtns button').forEach(b => b.addEventListener('click', () => selectPitch(b.dataset.p)));
    selectPitch(myPitches.includes(selPitch) ? selPitch : myPitches[0]);
  }

  // ---- 持ち球選択（試合前: 'start'、試合中の投手交代: 'relief'） ----
  let picking = [];
  let arsMode = '';
  const pk = { lefty: false, arm: 'over' };   // 選んでいる投手の腕・フォーム
  function renderArsenal() {
    const full = picking.length >= ARSENAL_SIZE;
    $('arsList').innerHTML = P_TYPES.filter(n => P_DESC[n]).map(n => {
      const on = picking.includes(n);
      return `<button class="ars${on ? ' sel' : ''}${full && !on ? ' off' : ''}" data-p="${n}">
        <span class="ars-head">${pitchArrow(n, pk.lefty, pk.arm)}<b>${n}</b><em>${Math.round(P_VMAX * PITCHES[n].sp * ARM_STYLES[pk.arm].sp * 0.975)}km/h</em></span>
        <small>${(pk.lefty && P_DESC_L[n]) || P_DESC[n]}</small></button>`;
    }).join('');
    $('arsCount').textContent = `${picking.length} / ${ARSENAL_SIZE}`;
    $('arsGo').disabled = !full;
  }
  $('arsList').addEventListener('click', e => {
    const b = e.target.closest('button.ars');
    if (!b) return;
    const n = b.dataset.p, i = picking.indexOf(n);
    if (i >= 0) picking.splice(i, 1);
    else if (picking.length < ARSENAL_SIZE) picking.push(n);
    renderArsenal();
  });
  function setArsText(ttl, lead, go, back) {
    $('arsTtl').textContent = ttl;
    $('arsLead').innerHTML = lead;
    $('arsGo').textContent = go;
    $('arsBack').textContent = back;
  }
  function openArsenal() {
    arsMode = 'start';
    pk.lefty = prefLefty; pk.arm = prefArm;
    picking = arsenal.slice();
    // 次の試合の天候はここで決めて見せる（戻って開き直しても変わらない）
    nextWeather = nextWeather || rollWeather();
    const w = nextWeather;
    const lead = (tourOn ? `${TOUR_ROUNDS[tour.round]}の相手は<b>${SCHOOLS[tourOpp()].name}</b>。ストレートに加えて使う球種を<b>5つ</b>選ぼう`
      : 'ストレートに加えて、試合で使う球種を<b>5つ</b>選ぼう')
      + `<span class="ars-wx">球場 <b>${w.fieldLbl}</b>　${w.field.desc}</span>`
      + `<span class="ars-wx">天候 <b>${w.lbl}</b>${w.sub ? `　${w.sub}` : ''}</span>`;
    setArsText('持ち球を選ぶ', lead, 'この球種で試合開始', '戻る');
    $('relHandLbl').textContent = '投げる腕';
    syncReliefSel();
    $('arsenal').classList.remove('relief');
    renderArsenal();
    $('title').classList.add('hidden');
    $('tour').classList.add('hidden');
    $('arsenal').classList.remove('hidden');
  }
  $('arsGo').addEventListener('click', () => {
    if (picking.length !== ARSENAL_SIZE) return;
    if (arsMode === 'relief') { doRelief(); return; }
    if (arsMode !== 'start') return;
    arsMode = '';
    arsenal = picking.slice();
    try { localStorage.setItem(ARSENAL_KEY, JSON.stringify(arsenal)); } catch (e) { /* 保存できなくても続行 */ }
    setPrefPitcher(pk.lefty, pk.arm);   // 選んだ腕・フォームが先発になり、次回も最初から選ばれる
    startGame();
  });
  $('arsBack').addEventListener('click', () => {
    if (arsMode === 'relief') { closeRelief(); return; }
    arsMode = '';
    $('arsenal').classList.add('hidden');
    $(tourOn ? 'tour' : 'title').classList.remove('hidden');
  });

  // ---- 投手交代（ピッチング・試合で自分が投げているとき、狙いを決めている間だけ） ----
  //   ブルペンから新しい投手を送る。腕・フォーム・持ち球を選び直せて、スタミナは満タンから。
  //   打者は新しい投手の球速・球種にまだ慣れていない。1試合 RELIEVERS 人まで
  function openRelief() {
    if (practice || mode !== 'pitch' || game.state !== 'aim' || paused || relievers <= 0) return;
    arsMode = 'relief';
    pk.lefty = myLefty; pk.arm = myArm;
    picking = curArsenal.slice();
    setArsText('投手交代', `ブルペンから新しい投手を送る（残り <b>${relievers}人</b>）。スタミナは満タンから`, 'この投手に交代', 'やめる');
    $('relHandLbl').textContent = '新しい投手の腕';
    syncReliefSel();
    $('arsenal').classList.add('relief');
    renderArsenal();
    freeze(true);
    $('arsenal').classList.remove('hidden');
  }
  function closeRelief() {
    arsMode = '';
    $('arsenal').classList.add('hidden');
    freeze(false);
  }
  function doRelief() {
    myLefty = pk.lefty; myArm = pk.arm;
    curArsenal = picking.slice();
    relievers--;
    stamina = 100;
    cpuMem.kmh = 146; cpuMem.last = '';   // 打者はまだ新しい投手の球に慣れていない
    buildPitchButtons();
    closeRelief();
    updateHUD();
    showMsg('投手交代', pitcherLbl(myLefty, myArm) + 'がマウンドへ', 'neutral', 1.8);
    sfx.ooh();
  }
  function syncReliefSel() {
    document.querySelectorAll('#relHand button').forEach(b => b.classList.toggle('sel', (b.dataset.hand === 'L') === pk.lefty));
    document.querySelectorAll('#relArm button').forEach(b => b.classList.toggle('sel', b.dataset.arm === pk.arm));
    $('relArmDesc').textContent = ARM_DESC[pk.arm];
  }
  // 先発（タイトルで選んだ投手）に戻す
  function resetMyPitcher() {
    myLefty = prefLefty; myArm = prefArm;
    curArsenal = arsenal.slice();
  }

  function startGame() {
    ac();
    resetMyPitcher();
    weather = !practice && nextWeather || rollWeather();
    nextWeather = null;
    setField(weather.field);
    if (vs) {
      if (tourOn) selSchool = tourOpp();
      mode = vsm.first;
      Object.assign(vsm, { line: { me: [], cpu: [] }, saved: {}, skip: false, walkoff: false });
      vsLineup = makeLineup(selSchool);
    }
    gear = 0; gearDue = false;
    $('gear').classList.remove('show');
    D = diffFor(mode);
    rollLefty();
    applyModeUI();
    if (mode === 'pitch' || vs) buildPitchButtons();
    resetGame();
    $('title').classList.add('hidden');
    $('arsenal').classList.add('hidden');
    $('tour').classList.add('hidden');
    $('over').classList.add('hidden');
    $('hud').classList.remove('hidden');
    document.body.classList.add('playing');
    if (vs) startHalf();
    else {
      if (!practice) showMsg(weather.fieldLbl, `${weather.lbl}${weather.sub ? '　' + weather.sub : ''}`, 'neutral', 2.4);   // 最初に球場と天候を知らせる
      toBetween(1.8);
    }
  }
  function gameOver() {
    game.state = 'over';
    document.body.classList.remove('playing');
    const P = mode === 'pitch';
    $('ovLbl').textContent = practice ? '投球数' : P ? '失点' : '得点';
    $('ovRuns').textContent = practice ? game.pitches : game.runs;
    $('ovUnit').textContent = practice ? '球' : '点';
    const n = game.pitches || 1;
    const rows = practice
      ? [['ストライク率', game.pitches ? Math.round(prac.strikes / n * 100) + '%' : '-'], ['平均のズレ', game.pitches ? Math.round(prac.miss / n * 100) + 'cm' : '-'], ['最速', prac.best ? prac.best + 'km/h' : '-']]
      : P
      ? [['奪三振', game.ks + 'K'],['被安打', game.hits], ['球数', game.pitches]]
      : [['安打', game.hits], ['本塁打', game.hrs], ['最長飛距離', game.best ? Math.round(game.best) + 'm' : '-']];
    rows.forEach(([k, v], i) => { $('ovK' + (i + 1)).textContent = k; $('ovV' + (i + 1)).textContent = v; });
    let note = '';
    if (practice) note = prac.perfect ? `PERFECT ${prac.perfect}回` : '';
    else if (P && game.runs === 0) note = game.hits === 0 ? (game.bb === 0 ? '完全試合！' : 'ノーヒットノーラン！') : '完封！';
    else if (P && game.runs <= 2) note = 'ナイスピッチング！';
    $('ovLine').innerHTML = '';
    if (vs) {
      const t = vsTotals();
      const bat = mode === 'bat' ? pickSide() : vsm.saved.bat || SIDE0, pit = mode === 'pitch' ? pickSide() : vsm.saved.pitch || SIDE0;
      $('ovLbl').textContent = '自分 - ' + SCHOOLS[selSchool].name;
      $('ovRuns').textContent = `${t.me} - ${t.cpu}`;
      $('ovUnit').textContent = '';
      [['安打', bat.hits], ['本塁打', bat.hrs], ['奪三振', pit.ks + 'K']].forEach(([k, v], i) => { $('ovK' + (i + 1)).textContent = k; $('ovV' + (i + 1)).textContent = v; });
      note = t.me > t.cpu ? (vsm.walkoff ? 'サヨナラ勝ち！' : t.cpu === 0 ? '完封勝利！' : '勝利！') : t.me < t.cpu ? (vsm.walkoff ? 'サヨナラ負け…' : '敗戦…') : '引き分け';
      note = tourOn ? tourNote(t, note) : `vs ${SCHOOLS[selSchool].name}　${note}`;
      renderLine();
    }
    $('ovNote').textContent = note;
    $('retryBtn').textContent = tourOn ? 'トーナメント表へ' : 'もう一度';
    setTimeout(() => $('over').classList.remove('hidden'), 400);
  }

  function radio(groupId, fn) {
    const btns = document.querySelectorAll(`#${groupId} button`);
    btns.forEach(b => b.addEventListener('click', () => {
      btns.forEach(x => x.classList.toggle('sel', x === b));
      fn(b);
    }));
  }
  radio('modeSel', b => {
    const m = b.dataset.mode;
    practice = m === 'practice';
    tourOn = m === 'tour';
    vs = m === 'match' || tourOn;
    mode = practice ? 'pitch' : vs ? 'bat' : m;
    nextWeather = null;   // トーナメントかどうかで球場の決め方が変わるので決め直す
    applyModeUI();
  });
  // 球場（トーナメント・投球練習以外）: ランダムか、決めた球場か。選んだ球場はタイトルの背景にも映す
  $('fieldSel').innerHTML = `<button data-field="random">🎲 ランダム</button>`
    + FIELDS.map(f => `<button data-field="${f.id}">${f.icon} ${f.name}</button>`).join('');
  const syncFieldSel = () => {
    document.querySelectorAll('#fieldSel button').forEach(b => b.classList.toggle('sel', b.dataset.field === selField));
    const f = FIELDS.find(x => x.id === selField);
    $('fieldDesc').textContent = f ? f.desc : '試合ごとに6つの球場から選ばれる';
    if (f) setField(f);
  };
  radio('fieldSel', b => {
    selField = b.dataset.field;
    nextWeather = null;
    try { localStorage.setItem(FIELD_KEY, selField); } catch (e) { /* 保存できなくても続行 */ }
    syncFieldSel();
  });
  syncFieldSel();
  document.querySelectorAll('#stance button').forEach(b => b.addEventListener('click', () => {
    const [dx, dz] = b.dataset.mv.split(',').map(Number);
    moveStance(dx, dz);
  }));
  updateStanceLabel();
  radio('diffSel', b => { selDiff = b.dataset.diff; });
  // 先発投手の腕・フォームを決めて保存し、タイトル（投球練習）の選択にも反映する
  //   投球練習はタイトルで、試合・トーナメントは持ち球を選ぶ画面で選ぶ
  function setPrefPitcher(lefty, arm) {
    myLefty = prefLefty = lefty;
    myArm = prefArm = arm;
    document.querySelectorAll('#handSel button').forEach(b => b.classList.toggle('sel', (b.dataset.hand === 'L') === lefty));
    document.querySelectorAll('#armSel button').forEach(b => b.classList.toggle('sel', b.dataset.arm === arm));
    $('armDesc').textContent = ARM_DESC[arm];
    try { localStorage.setItem(HAND_KEY, lefty ? 'L' : 'R'); localStorage.setItem(ARM_KEY, arm); } catch (e) { /* 保存できなくても続行 */ }
  }
  setPrefPitcher(myLefty, myArm);
  radio('handSel', b => setPrefPitcher(b.dataset.hand === 'L', prefArm));
  radio('armSel', b => setPrefPitcher(prefLefty, b.dataset.arm));
  // 持ち球・投手交代の画面の腕・フォーム（選ぶと球種の矢印・球速も変わる）
  radio('relHand', b => { pk.lefty = b.dataset.hand === 'L'; syncReliefSel(); renderArsenal(); });
  radio('relArm', b => { pk.arm = b.dataset.arm; syncReliefSel(); renderArsenal(); });
  $('reliefBtn').addEventListener('click', e => { e.currentTarget.blur(); openRelief(); });
  $('ibbBtn').addEventListener('click', e => { e.currentTarget.blur(); intentionalWalk(); });
  $('passBtn').addEventListener('click', e => { e.currentTarget.blur(); passBat(); });
  radio('schoolSel', b => { selSchool = b.dataset.school; $('schoolDesc').textContent = SCHOOLS[selSchool].desc; });
  $('schoolDesc').textContent = SCHOOLS[selSchool].desc;
  radio('innSel', b => { vsm.innings = +b.dataset.inn; });
  radio('firstSel', b => { vsm.first = b.dataset.first; });
  buildPitchButtons();
  if (COARSE) enableTouch();
  applyModeUI();
  $('startBtn').addEventListener('click', () => {
    if (tourOn) { ac(); newTour(); showTour(true); }   // トーナメントは組み合わせを抽選してから、試合ごとに持ち球を選ぶ
    else if ((mode === 'pitch' && !practice) || vs) openArsenal();
    else startGame();
  });
  $('quitBtn').addEventListener('click', quitPractice);
  $('retryBtn').addEventListener('click', () => (tourOn ? showTour() : startGame()));
  function toTitle() {
    ['over', 'hud', 'tour'].forEach(id => $(id).classList.add('hidden'));
    $('title').classList.remove('hidden');
    game.state = 'title';
    // トーナメントで入れ替えた対戦校を、タイトルで選んでいる学校に戻す
    selSchool = document.querySelector('#schoolSel button.sel').dataset.school;
    if (vs) { mode = 'bat'; applyModeUI(); }
  }
  $('titleBtn').addEventListener('click', toTitle);
  // 優勝・敗退したら新しい組み合わせで最初から。勝ち残っていれば次の試合の持ち球選びへ
  $('tourGo').addEventListener('click', () => {
    if (tourDone()) { newTour(); showTour(true); } else openArsenal();
  });
  $('tourQuit').addEventListener('click', toTitle);

  // 一時停止: 止めている間の時間はゲーム内時計 (clock) から差し引く
  function freeze(on) {
    if (on === paused) return;
    paused = on;
    if (on) pauseAt = performance.now();
    else { pauseOff += performance.now() - pauseAt; drag = null; for (const k in keys) keys[k] = false; }
  }
  function togglePause(on = !paused) {
    if (on === paused || arsMode === 'relief') return;
    if (on && !document.body.classList.contains('playing')) return;
    freeze(on);
    $('pause').classList.toggle('hidden', !on);
  }
  $('pauseBtn').addEventListener('click', () => togglePause(true));
  // 音のオン・オフ（タイトルと一時停止の画面）。オンにしたときはその操作の中で AudioContext を作る（iOS は操作中でないと鳴らせない）
  const toggleSound = () => { setSound(!soundOn); if (soundOn) ac(); };
  document.querySelectorAll('.sound-btn').forEach(b => b.addEventListener('click', e => { toggleSound(); e.currentTarget.blur(); }));
  setSound(soundOn);
  // フォーカスを残すとスペースキー（スイング）でボタンまで押されてしまうので外す
  $('timingBtn').addEventListener('click', e => { setTimingAid(!timingAid); e.currentTarget.blur(); });
  setTimingAid(timingAid);
  $('buntBtn').addEventListener('click', e => { setBunt(!bunt); e.currentTarget.blur(); });
  $('stealBtn').addEventListener('click', e => { setStealSign(!stealSign); e.currentTarget.blur(); });
  $('rotBtn').addEventListener('click', e => { setRot(rotI + 1); e.currentTarget.blur(); });
  setRot(rotI);
  $('resumeBtn').addEventListener('click', () => togglePause(false));
  $('pauseTitleBtn').addEventListener('click', () => {
    togglePause(false);
    document.body.classList.remove('playing');
    $('titleBtn').click();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) togglePause(true); });

  resetFielders(true);
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    // 1 フレームで例外が出てもループを止めない（止まると画面が固まって何も操作できなくなる）
    requestAnimationFrame(frame);
    try {
      if (!paused) update(dt, now - pauseOff);
      render();
    } catch (e) { console.error(e); }
  }
  requestAnimationFrame(frame);
})();
