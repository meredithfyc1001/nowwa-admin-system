# 挪瓦行政管理系统

中文行政工作台，包含固定资产、物资出入库与撤销、门禁卡、合同扫描件、付款计划、行政费用账单和仪表盘。后端使用 Node.js 内置模块，前端为原生 HTML、CSS 和 JavaScript。运行系统无需安装 npm 依赖。

## 首次试运行

安装 Node.js 18 或更高版本，在克隆的项目目录中打开 PowerShell，运行以下命令。首次启动会在指定目录生成示例资产和物资。

```powershell
$env:WMS_DATA_DIR = Join-Path $PWD 'tmp\demo'
$env:CONTRACT_FILES_DIR = Join-Path $PWD 'tmp\demo-scans'
$env:WMS_ISOLATED = '1'
$env:WMS_HOST = '127.0.0.1'
$env:WMS_STRICT_PORT = '1'
$env:PORT = '8195'
node server.js
```

打开[试用仪表盘](http://127.0.0.1:8195/#/dashboard)或[行政费用账单](http://127.0.0.1:8195/#/expenses)。在这个终端按 Ctrl+C 停止试用。正式 Windows 服务默认端口为 8090。

## 接手与维护

部署清单、数据与扫描件的迁移、账单口径、备份恢复及回归测试见[系统交接文档](系统交接文档.md)。
