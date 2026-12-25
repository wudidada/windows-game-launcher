# 游迹的阅读书源引擎

本目录选取自 [hadc188/reader 1.7.6](https://github.com/hadc188/reader/tree/107917c9e4fc3edfb0f1a086fa34918b1acdd607)。原作者 adc，使用 MIT 许可，见 LICENSE。保留上游目录和符号，便于对照更新。分发程序时在 resources 中附带 Reader-LICENSE.txt。

- 保留书源模型、URL 分析器、抓取器、书源会话、解析器、QuickJS 和在线书籍服务。去掉主程序、数据库、网页面板 IPC 和本地格式处理。未接入上游的交互式浏览器登录与验证窗口。
- guard.rs 集中处理公网 DNS、重定向和脚本预算。保留证书校验，不使用系统代理或书源传入的代理。只开放 HTTP/HTTPS 的常规端口和 GET、HEAD、POST 方法。JavaScript 在 QuickJS 内执行，不能直接调用 Tauri。
- 游迹通过 READ_CONTEXT 传递书名、作者和章节信息。保留目录解析的分页逻辑并对预览章去重。正文不落盘到上游文件缓存，短时复用由 src-tauri/src/books/rules.rs 管理。
- 用户书库、文件归档、进度和 WebDAV 由游迹管理。引擎只接收当前操作的书源和书目数据。
