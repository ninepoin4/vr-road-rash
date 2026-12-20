# 落日暴走 VR · Sunset Rash PBR

基于 **Three.js + WebXR** 的第一人称 PBR 写实风格暴力摩托游戏，专为 **PICO 4（单目 2.5K）** 调优，同时支持电脑键盘试驾。

在线游玩（HTTPS）：**https://ninepoin4.github.io/vr-road-rash/**

## 特色亮点
- **写实 PBR 贴图 + HDR 级环境反射**：2K 无缝加州落日全景（经 `PMREMGenerator` 烘焙至金属漆油箱/镀铬车把/后视镜/头盔面罩）、柏油法线与粗糙度贴图（逆光流金轮胎轨反光）、层叠红褐峭壁法线、斜纹碳纤维与定制 GLSL 落日海波。
- **精雕重机车驾驶舱**：Clearcoat 酒红曲面油箱、金色倒置液压前叉、双镀铬后视镜、居中实时 TFT 仪表盘（模拟转速表/档位/KM/H/氮气/耐久）。
- **近身肉搏与竞速**：合金球棒 / 狂暴铁链 / 重拳飞踹、敌方暴走骑手与蓝红警灯交警、民用汽车擦身加氮气、顿帧 Hitstop 与金属火星击飞。

## 操作说明
- **电脑键鼠**：`A/D` 左右压弯 · `W/S` 加减速 · `Shift` 氮气加速 · `左键/E` 右挥 · `右键/Q` 左挥 · `Space` 飞踹 · `1/2/3` 切换武器
- **PICO 4 WebXR**：左摇杆左右压弯 · 左扳机氮气 · 右手挥动武器直接击打对手 · 右扳机加速 · B 切武器

## 本地开发
```bash
npm install
npm run dev      # http://localhost:5175
npm run dev:vr   # https://<局域网IP>:5175
npm run build
```
