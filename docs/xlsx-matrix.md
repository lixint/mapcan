# Excel 通讯矩阵导入 / 导出（开发版）

这是独立于 mapcan 官方 Excel 导出器的固定模板适配器。官方 `export xlsx` 和原有 Excel 菜单保持不变。

- 单 Sheet 文件直接导入；多 Sheet 文件必须手动选择，支持多选。非通讯矩阵表头的 Sheet 不可选。每张选中的工作表对应一条 CAN 总线；A:AE 共 31 列，中英文双语表头保留原模板的拼写（包括 Date Type、Reption）。
- 报文行包含 A:G；后续信号行填写 H:AB，AC:AE 为报文快速周期、次数、延时。空白行跳过。
- 导入完全忽略 D 列的值，以 C 列 CAN ID 为准。全为扩展帧的工作表按 J1939 处理，通过原生 j1939_decode 提取 18 位 PGN、优先级、SA、PDU1 DA；默认不创建节点，报文直接保留在总线下并使用显式 ID；勾选自动创建节点时按 SA 建立 ECU_XX 节点，不根据 D 列推断收发关系。标准帧或混合工作表保持显式 CAN ID。导出时扩展帧 D 列写入由当前 ID 计算的 PGN，标准帧 D 列留空。
- 信号原始名称可含空格和连字符，使用合法且唯一的内部标识符，原始名称保留在 title。
- Intel 起始位按 LSB；Motorola 默认按 DBC MSB（GUI），CLI 可指定 `--motorola lsb`。模板样例全部为 Intel，不能从文件确认 Motorola 约定。
- 导入诊断显示 Excel 工作表、具体单元格、报文名称、信号名称、字段及原始值。原生校验消息也映射回原始 Excel 位置，不会关闭任何原有校验规则；无法精确对应单列时提示相关单元格。
- 初始值为原始值，转换为 mapcan 的物理初始值。默认使用数值型信号，AA 列数值定义保留在备注中；勾选使用枚举（Enum）信号后，仅将符合条件的数值定义转换为枚举，不强制转换其他信号。字段超出位宽时警告并保留原值于备注，不生成不可表示的物理范围。
- 快速周期、快速发送次数、延时、信号发送类型、非使能值、SPN 等没有一一对应的原生字段时，保存在备注中的 JSON 元数据，不承诺原生 DBC 表达这些属性。未支持的格式（例如 CANopen、复用、位域、浮点、字节数组）导出时明确拒绝，避免无声丢失。
- 目前重建模板的 31 列、双语表头、列宽、分块行布局和基本格式；未复制原始工作簿、原始数据或全部样式。原始附件不进入公开仓库。

## CLI
```powershell
uv run mapcan import xlsx-matrix input.xlsx --lang zh -o protocol.yaml
# 可选：自动创建 J1939 节点、转换符合条件的枚举信号
uv run mapcan import xlsx-matrix input.xlsx --auto-create-nodes --use-enum -o protocol.yaml
# 多 Sheet 必须明确指定（可重复使用 --sheet），或主动指定 --all-sheets
uv run mapcan import xlsx-matrix input.xlsx --sheet CAN0 --sheet CAN1 -o protocol.yaml
uv run mapcan export xlsx-matrix protocol.yaml -o protocol-matrix.xlsx
uv run mapcan export xlsx protocol.yaml
```

## 导出报文名称后缀

导出菜单可勾选“报文名称附加周期（通讯矩阵 Excel / DBC）”，默认关闭，仅影响这两种导出文件，不修改源协议或原版 Excel 导出。周期报文追加 `_10ms` 等，事件报文追加 `_Event`，周期与事件追加 `_10ms_Event`，请求报文追加 `_OnRequest`，未指定发送方式保持原名。相同后缀不会重复追加；DBC 导出名称冲突会报错。

```powershell
uv run mapcan export xlsx-matrix protocol.yaml --append-timing
uv run mapcan export dbc protocol.yaml --append-timing
```

## GUI

文件 → 导入 Excel 通讯矩阵，导出 → Excel（通讯矩阵）。使用现有软件文件浏览界面，系统原生文件选择器暂未适配 Excel。旧的 DBC 导入和官方 Excel 导出不变。

## 测试

```powershell
uv sync --locked --extra desktop
uv run pytest tests/test_matrix.py
npm ci
npm run build -w mapcan-web
uv run mapcan app
```

待验证：真实附件往返、所有字段的工程语义、Windows GUI、完整回归测试和打包。此分支尚未编译或执行 pytest，暂不作为生产版本。
