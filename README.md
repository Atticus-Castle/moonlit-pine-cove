# 松湾月升 · Moonlit Pine Cove

从湖岸看山口的明月，松梢随风轻摆，湖中的小石截断水面的碎银。[在线观景](https://atticus-castle.github.io/moonlit-pine-cove/)

拖动或按方向键移动视角，手机支持单指拖动。点左下角的扬声器，可聆听萨蒂的钢琴曲《第一号吉姆诺佩迪》，再点一次即可关闭。按空格暂停或继续景物动态，按 Home 回到初始视角。

## 本地运行

使用 Node.js 22.12 或更高版本，在项目目录运行以下命令。

```sh
npm ci
npm run dev
```

运行 `npm run build` 生成静态站点 `dist/`，运行 `npm run preview` 预览构建结果。推送到 `main` 后，GitHub Actions 会自动构建并发布到 GitHub Pages。

Three.js 从 `public/moonlit-cove.glb` 读取场景、相机和内嵌材质，天空底图单独加载。[场景素材署名](public/credits.md)
