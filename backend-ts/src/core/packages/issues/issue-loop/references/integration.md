# 本机看板交接入口

此接口供主人在已登录的本机看板使用。查询走 GET，操作走同源 POST，Content-Type 为 `application/json`，均沿用看板的登录态。不要把登录凭据放入脚本。外部录单命令和模型工具无权登记这些确认。

## 接口缺项

等主脑读完诊断信后，查询 `/api/page?id=issues&item=contract%3Fissue%3D1`，把示例中的 1 换成原卡号。核对 key、修订、候选版本和每个反例。主人确认实际接手人后，向 `/api/page` 提交以下字段。

```json
{"id":"issues","act":"contract","issue":1,"key":"查询返回的 key","owner":"实际接手人"}
```

确认修订已交回原作者的工作目录，再用同一请求附上 `baseline`（完整提交号）和 `evidence`（修订证据）。复查时仍须核实原授权，原作者开工前会核对真实基线。

## 跨机集成

查询 `/api/page?id=issues&item=integration%3Fissue%3D3`，示例中的 3 为接线卡号。核对 target、sources 和每项 accepted，再向 `/api/page` 提交本次实际核实过的记录。以下示例保留待放行。

```json
{
  "id":"issues","act":"integration","issue":3,"batch":"本次批号",
  "basis":"本次查询的 basis","base":"共同基线完整提交号","head":"本机当前集成完整提交号",
  "transfer":true,"merge":true,"checks":"本版的组合验收记录",
  "mapping":[{"issue":1,"source":"来源完整提交号","integrated":"实际合入完整提交号"}],
  "release":false
}
```

每张前置卡各填一个 mapping。提交号不同时附上 replacement 写明替代实现和验证依据。transfer、merge 分别表示主人已核实传输、合入均有授权。此入口只读取本机已有 Git 对象，不会拉取或合并。集成目录须在本机。确认可启动后重新查询并核对同版材料，提交完整记录且 release 为 true。尚未开工时可用 `{"id":"issues","act":"integration","issue":3,"basis":"最新查询返回的 basis","revoke":true}` 撤销许可。已经开工的任务按原有停止入口处理。
