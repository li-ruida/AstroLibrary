# AstroLibrary

面向天文摄影的 macOS 本地图库。直接浏览 FIT/FITS，按拍摄目标整理素材，把原始图像、SUB 单帧和精选成片放在同一个工作流程中。

[快速开始](#快速开始) · [用户指南](docs/USER_GUIDE.md) · [开发与打包](docs/DEVELOPMENT.md)

![AstroLibrary macOS 实机：以 M31 为中心的照片卡片视图](docs/screenshots/astrolibrary-macos.jpg)

## 浏览照片

默认以层叠卡片展示完整画幅，边框贴合照片。左右滑动、拖动或使用方向键切换，点击当前照片进入大图；需要同时查看多个目标时，可切换网格或列表。

![AstroLibrary macOS 实机：按目标浏览的网格视图](docs/screenshots/astrolibrary-grid.jpg)

- **FIT 优先**：同一目标优先展示 FIT/FITS，也可单独浏览原始图像或精选成片。
- **筛选与整理**：按目标、日期、设备、标签和评分查找照片，记录收藏及待处理、处理中、已完成状态。
- **SUB 单帧**：按目标、拍摄日期和设备分组，连续查看同组帧。

## 查看 FITS

支持灰度、RGB、Bayer 和 IMAGE 扩展，提供智能预览、自动拉伸、黑场、亮度与背景中和调节。预览使用面积加权缩略采样，保留细小星点。

![AstroLibrary macOS 实机：M31 FITS 预览与显示调节](docs/screenshots/astrolibrary-fits-preview.jpg)

FITS 浏览预览最长边为 960 像素。“预览 1:1”指预览像素，不代表原图像素或科学测光。

## 管理素材

| 功能 | 用途 |
| --- | --- |
| Seestar 导入 | 从已下载目录增量复制 FIT、照片和 SUB，同名跳过，保留原文件 |
| 精选成片 | 用独立目录管理处理后的 JPG、PNG、TIFF，原始图库离线时仍可浏览 |
| 导出副本 | 按所选范围复制图库到独立目录 |
| 文件清理 | 清理 JPG、目标素材或已核对导入的 Seestar 文件，移入 macOS 废纸篓 |
| Cloudflare R2 | 同步移除元数据的 JPEG 预览，不上传原始 FIT 和 SUB 文件 |

图库支持内置磁盘、已挂载的外置硬盘和 NAS 目录。评分、标签和处理状态保存在本机，不写入原始照片。

## 快速开始

需要 **macOS 14 或更高版本**。从源码构建 App 需要完整 Xcode；应用使用 SwiftUI / WebKit 界面与 C++17 后端。

```bash
git clone https://github.com/li-ruida/AstroLibrary.git
cd AstroLibrary
./script/build_and_run.sh
```

启动后按 `⌘,` 打开设置，在“通用”中选择图库目录并保存。App 会扫描子目录；Seestar 导入与精选成片目录可按需配置。

| 操作 | 方式 |
| --- | --- |
| 切换照片 | 卡片区域左右滑动、拖动，或聚焦后按 `←` / `→` |
| 打开大图 | 点击当前照片，或在卡片区域按 `Enter` |
| 关闭预览 | `Esc` |
| 搜索图库 | `⌘K` |
| 查看目标详情 | 点击照片标题 |

只构建：`./script/build_and_run.sh --build-only`。打包：`./script/build_and_run.sh --package`，生成 `dist/AstroLibrary.app` 和 `dist/AstroLibrary.dmg`。构建脚本使用 ad hoc 签名；隔离配置、测试与分发说明见[开发文档](docs/DEVELOPMENT.md)。

## 命令行

CLI 可使用 Xcode Command Line Tools 或完整 Xcode 构建。

```bash
./script/build_native.sh

# 在浏览器中打开图库
./build/native/astrolibrary serve --library "/path/to/gallery" --open-browser

# 检查导出范围
./build/native/astrolibrary export -s "/path/to/gallery" -d "/path/to/export" --dry-run

# 配置浏览器访问账号
./build/native/astrolibrary auth --username admin
```

App 和 CLI 共用本地配置，默认服务地址为 `http://127.0.0.1:8765`。完整参数见 `--help`。

## 文档

- [用户指南](docs/USER_GUIDE.md)：图库设置、预览、筛片、导入导出与清理。
- [开发与打包](docs/DEVELOPMENT.md)：项目结构、构建、测试与接口约定。
- [配置与安全](docs/SECURITY.md)：本地访问、账号保护与 R2 凭据管理。
- [性能记录](docs/PERFORMANCE.md) · [发布检查](docs/PUBLISHING.md) · [架构与体验记录](docs/REFACTOR_REVIEW.md)
