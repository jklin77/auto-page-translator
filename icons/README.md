这个目录存放扩展图标：icon16.png / icon32.png / icon48.png / icon128.png。

仓库不提交二进制文件，克隆后运行一次即可生成：

```bash
node tools/make-icons.js
```

脚本内部是纯 JS 绘制的渐变圆角方块 + 双向箭头，只用 Node 自带的 zlib 编码 PNG，不需要安装任何依赖。
