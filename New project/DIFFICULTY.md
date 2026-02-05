# 动态难度调整说明

## 目的
根据玩家得分动态调整蛇的移动速度（等同于“敌人”移动速度），得分越高速度越快，得分越低速度越慢。

## 核心配置
文件：`snake.js`

- `DIFFICULTY.baseTickMs`：初始速度（毫秒/步），越大越慢。
- `DIFFICULTY.minTickMs`：最高难度下的最快速度。
- `DIFFICULTY.minLevel / maxLevel`：难度级别范围。
- `DIFFICULTY.scoreScale`：得分增长影响强度，值越小难度提升越快。

## 算法
`adjustDifficulty(score)` 使用非线性（指数衰减 + 幂次缓动）将分数映射到难度级别，并转换为移动间隔：

1. 用 `1 - exp(-score / scoreScale)` 计算难度增长比例。
2. 将比例映射到 `[minLevel, maxLevel]`。
3. 通过 `tickMs = baseTickMs - (baseTickMs - minTickMs) * eased` 计算速度。

这样能在低分阶段上升平缓，高分阶段上升更明显。

## 集成方式
- `createInitialState()` 初始化时调用 `adjustDifficulty(0)` 设置初始难度与速度。
- `nextState()` 在玩家吃到食物后（分数变动时）调用 `adjustDifficulty(newScore)` 更新 `difficultyLevel` 和 `tickMs`。
- `step()` 检测 `tickMs` 是否变化，变化时重启计时器以应用新速度。

## 使用示例
你可以直接调用：

```js
const { level, tickMs } = adjustDifficulty(score);
```

如果要让升级更慢：增大 `DIFFICULTY.scoreScale`；如果要更快：减小它。
