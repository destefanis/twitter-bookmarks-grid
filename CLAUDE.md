# Codex Workflow Notes

## 项目目标
- 启动并维护 `twitter-bookmarks-grid` 的本地开发流程
- 完成前端实现、验证、提交与部署

## Codex 等价执行规则
- 原课程里提到的 `claude` 命令，在本项目中统一替换为 `codex`
- 原课程里提到的 Claude 专属诊断指令（如 `/doctor`），改为：
  - 先运行 `codex --version`
  - 再运行项目验证命令（如 `npm run start`、`npm run build`、`npm run lint`，按项目实际脚本为准）
  - 根据报错逐项修复

## 常用命令
```bash
# 安装依赖
npm install

# 启动服务
npm start

# 手动导出书签数据（如需要）
node export-bookmarks.js

# 同步分组（如需要）
node sync-folders.js
```

## 执行约定
- 每次改动后至少做一次可运行性验证（启动成功且页面可访问）
- 提交前做一次完整自检：依赖、启动、关键功能
- 记录失败原因与修复动作，避免重复问题
