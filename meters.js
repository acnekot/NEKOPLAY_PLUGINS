// @id meters
// @name 音频仪表
// @name:en Audio Meters
// @name:ja オーディオメーター
// @type meter
// @version 1.2.0
// @minHost 0.7.1
// @author NEKOPLAY
// @desc 实时频谱、波形、相位、示波器、响度（LUFS）与瀑布频谱；桌面吸附屏幕边缘置顶，手机在播放页显示仪表带
// @desc:en Real-time spectrum, waveform, phase, oscilloscope, loudness (LUFS) and waterfall; snaps to screen edges and stays on top on desktop, shows a meter strip on the phone player page
// @desc:ja リアルタイムのスペクトラム、波形、位相、オシロスコープ、ラウドネス（LUFS）、ウォーターフォール。デスクトップでは画面端に吸着して最前面に、スマホでは再生画面にメーターを表示
// @details 桌面：设置 → 播放 → 打开「桌面仪表条」，吸附在屏幕上 / 下边缘置顶显示；拖分隔线调宽度，右键切换布局和吸附位置
// @details 手机：播放页封面下面的仪表带左右滑切换仪表，点一下进入全屏仪表；横屏自动铺成一排
// @details 频谱默认是按倍频程分段的柱状图（带峰值小帽和频率刻度），「极简」布局用平滑曲线；颜色跟着深浅色和外观主题走
// @details 频谱悬停（手机按住拖动）显示频率、音高和电平；点响度表清零积分响度
// @details 响度按 ITU-R BS.1770 / EBU R128 计算（瞬时 M、短时 S、积分 I），换歌时自动重新积分
// @details 只做声明：采样、分析和绘制都由本体完成，插件拿不到原始音频，也不占插件 CPU
// @screenshots screenshots/meters-1.jpg, screenshots/meters-2.jpg
// @api 4
//
// 仪表积木（type）与可用参数：
//   spectrum     options: range [低, 高] dB、slope 倾斜 dB/oct、release 回落 dB/s、hold 峰值保持
//                         style 'bars' 柱状（默认）| 'curve' 曲线 | 'mirror' 倒影 | 'line' 只画曲线（老的 'fill' 等于 'curve'）
//                         bands 柱状 / 倒影每倍频程几根柱（默认 'auto' 按宽度挑）、axis 底部频率刻度（默认够高才画）
//                colors:  line（柱子 / 曲线）、fill（曲线下的填充）、hold（峰值）、grid
//   spectrogram  options: range [低, 高] dB、colWidth 每列像素      colors: map 色带（2 个以上颜色）
//   waveform     options: seconds 显示秒数、color 'bands' | 'mono'   colors: low、mid、high（三段混色）、line（单色）
//   oscilloscope options: window 毫秒                             colors: line、grid
//   stereometer                                                   colors: dot、grid、good（同相）、bad（反相）
//   loudness     options: target 目标 LUFS、big 大号数字 'M' | 'S' | 'I'   colors: bar、over、track
//   所有仪表：options.label = false 隐藏左上角标题
// 颜色：#RRGGBB / #RRGGBBAA，或主题变量 $accent $k $s $l1 $l2 $l3 $bg $sheet $bad（跟随皮肤和深浅色）
//
// 布局：presets[].bar 是一排格子，w 是宽度权重；{ stack: [...] } 在一格里竖着叠几个仪表。
// mobile.strip：手机播放页仪表带里能左右滑的仪表（不写就自动挑），响度表固定显示在仪表带右边。
// 用户拖分隔线改的宽度单独保存，插件更新不会覆盖。

nk.registerMeters({
  meters: [
    { id: 'wave', type: 'waveform', title: 'Waveform',
      options: { seconds: 6, color: 'bands' },
      colors: { low: '#FF4D6D', mid: '#4DFFB0', high: '#4DA6FF' } },

    // 频谱默认跟主题：柱子和曲线用强调色，峰值用文字色，换深浅色、外观主题自动跟着变
    { id: 'spec', type: 'spectrum', title: 'Spectrum',
      options: { range: [-84, -6], slope: 4.5, release: 36, hold: true, style: 'bars' },
      colors: { line: '$accent', grid: '$l1' } },

    { id: 'specLine', type: 'spectrum', title: 'Spectrum',
      options: { range: [-90, 0], slope: 3, release: 48, style: 'curve', hold: false },
      colors: { line: '$accent', grid: '$l1' } },

    { id: 'stereo', type: 'stereometer', title: 'Stereo',
      colors: { dot: '#7EE7FF', grid: '$l1', good: '#3FB950', bad: '$bad' } },

    { id: 'scope', type: 'oscilloscope', title: 'Scope',
      options: { window: 18 },
      colors: { line: '#FFD166', grid: '$l1' } },

    { id: 'lufs', type: 'loudness', title: 'Loudness',
      options: { target: -14, big: 'S' },
      colors: { bar: '$accent', over: '$bad', track: '$l1' } },

    { id: 'lufsI', type: 'loudness', title: 'Integrated',
      options: { target: -14, big: 'I' },
      colors: { bar: '#3FB950', over: '$bad', track: '$l1' } },

    { id: 'sgram', type: 'spectrogram', title: 'Spectrogram',
      options: { range: [-96, -18], colWidth: 2 },
      colors: { map: ['#000004', '#3B0F70', '#8C2981', '#DE4968', '#FE9F6D', '#FCFDBF'] } },
  ],

  presets: [
    { id: 'full', title: '全套', bar: [
      { meter: 'wave', w: 3 },
      { meter: 'spec', w: 3 },
      { meter: 'stereo', w: 1.2 },
      { meter: 'scope', w: 1.4 },
      { meter: 'lufs', w: 1.6 },
      { meter: 'sgram', w: 2.4 },
    ], mobile: { strip: ['wave', 'spec', 'sgram', 'stereo'] } },

    { id: 'mix', title: '混音监听', bar: [
      { meter: 'spec', w: 4 },
      { stack: [ { meter: 'stereo' }, { meter: 'scope' } ], w: 1.2 },
      { meter: 'lufs', w: 1.6 },
    ], mobile: { strip: ['spec', 'stereo', 'scope'] } },

    { id: 'loud', title: '响度监测', bar: [
      { meter: 'lufsI', w: 1.6 },
      { meter: 'lufs', w: 1.6 },
      { meter: 'wave', w: 4 },
    ], mobile: { strip: ['wave'] } },

    { id: 'chill', title: '极简', bar: [
      { meter: 'wave', w: 5 },
      { meter: 'specLine', w: 2 },
    ], mobile: { strip: ['wave', 'specLine'] } },
  ],
});
