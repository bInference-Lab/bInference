---
title: 发射代币
description: 从发射钱包在 Flap、four.meme、Genius.fun 或 Brew 上发射代币；Agent 可以起草，只有你可以开始。
---

binference 可以在 BNB Smart Chain 上的四个发射台发射代币：Flap、four.meme、Genius.fun 和 Brew。只有你可以开始发射。Agent 可以根据你在 Telegram 中的对话起草一次发射，在你点按“开始发射”并确认卡片之前，什么都不会公开。binference 不从任何发射中收取佣金。

发射会永久公开代币的名称、文字和图片，因此只能在实盘进行：模拟模式下发射会被拒绝。自动模式从不发射。

## 发射钱包

每次发射都从 Agent 的发射钱包进行：这是一个独立的小钱包，只有它的上限允许发射台的创建调用。用你的所有者密钥创建它：

```sh
binference wallet create --launch --label launch
```

请从你自己的钱包给它充值。Agent 的其他钱包都不能给它转账，它也不能作为你的紧急转出地址或已保存的地址，因此盗走引擎密钥的人最多只能损失它里面的资金。紧急转出会像清空其他 Agent 钱包一样清空它。每个 Agent 有一个发射钱包。

发射钱包也负责 Agent 在发射代币自己的联合曲线上的实盘交易，例如 Genius.fun 代币。

发射台必须在 Agent 的平台列表中。Flap 默认就在；要添加 four.meme、Genius.fun 或 Brew，运行 `binference limit set limits.venues=<已有的平台>,fourmeme`，或在控制台的「交易限额」页面添加，它在 24 小时后生效。`binference limit` 和该页面显示 Agent 已有的平台。

## 在 Telegram 中起草发射

1. 在机器人的对话中告诉 Agent 要发射什么：发射台、名称和代币符号、描述和链接、与什么配对交易，以及首笔买入。在 Flap、four.meme 或 Brew 上发射时，把图片随这条消息一起发送。
2. Agent 起草这次发射。机器人会连同图片显示草稿的每一行，并附上两个按钮：“开始发射”和“放弃”。草稿 10 分钟内有效，更新的草稿会替换它。
3. 点按“开始发射”。binference 以你的点按发起提议，而不是 Agent 的。
4. 随后会出现发射卡片，列出每项设置、费用和首笔买入。请在 10 分钟内确认它。

控制台会显示草稿，但不能开始发射：请在 Telegram 中开始。Agent 和 MCP 客户端都不能自己提议发射（`intent.owner_only`），每个 Agent 同一时间只能进行一次发射。

## 在终端发射

`binference launch` 在运行 binference 的机器上开始你自己的发射，然后显示其卡片供你确认：

```sh
binference launch --venue flap --name "Moon Cat" --symbol MCAT --picture ./cat.png \
  --first-buy 0.1 --set buyTaxBps=300 --set sellTaxBps=300 --set taxRecipient=0x… --set taxDays=30
```

`--pair` 指定与代币配对交易的代币，不填时为该链的原生币；每个 `--set` 设置发射台的一项设置。binference
按美元计算首笔买入，用于你的单笔上限和 24 小时上限。对于它没有美元价格的配对代币，请用 `--first-buy-usd`
给出你自己的金额，例如 `--first-buy-usd 250`：上限按它计算，卡片也会写明。Agent 写的草稿从不带这个金额，因此以这类代币配对并带首笔买入的草稿会以
`no_price` 停止；请改在终端开始这个发射。

## 发射台

### Flap

- binference 把图片和文字上传到 Flap，然后最多等待 5 分钟，等 Flap 固定它们后再打开卡片。如果 Flap 没有按时固定，发射会停止并发送 [`launchStopped`](/zh-cn/reference/notices/#launchstopped) 通知，此时图片和文字可能已经公开。
- `tokenKind` 选择代币：`taxed`（默认，带交易税的代币）或 `plain`（普通代币）。不提供 Flap 的金库发射和交易池发射。
- 带交易税的代币需要 `buyTaxBps` 和 `sellTaxBps`，每项为 0 或 100 到 1,000（1% 到 10%），且至少一侧有税，以及 `taxDays`，1 到 36,500。交易税可以拆分：`burnShareBps` 销毁，`dividendShareBps` 作为分红付给持有者，`liquidityShareBps` 加入交易池，未设置的份额为 0。剩余部分付给 `taxRecipient`，有剩余时必须填写。
- 分红需要 `dividendMinimum`，即持有者获得分红所需的最低持有量，至少 10,000 枚。分红默认以交易对资产支付；`dividendToken` 可以填 `self`（代币本身），或该链上 Flap 能从交易对兑换得到的代币的小写符号，例如 `cake`。卡片按其符号显示，例如 Cake。
- `antiFarmerHours` 最多 8,760，在发射后这段时间内阻止套取分红，且必须至少在交易税结束前一天结束：2 天的交易税最多 24 小时，1 天的交易税不能设置。`commissionReceiver` 填写你在 binference 之外的地址，它获得交易税的佣金，比例由 Flap 按税率确定；binference 不收取任何佣金。
- 普通代币没有交易税：迁移到 PancakeSwap Infinity 后，其交易池的手续费以交易对资产作为分红付给持有者。它需要 `dividendMinimum`，不接受任何交易税设置。
- `saltLock` 设为 `true` 时，会在创建调用之前锁定代币地址，使其他人无法抢先在该地址发射代币。Flap 目前为此收取 0.01 BNB，即卡片上的发射手续费。
- `agentGate` 设为 `true` 时，在代币迁移到交易池之前，只有持有 Agent ID 的钱包或已验证身份的真人才能在曲线上交易，每个钱包最多买入供应量的 2%。卡片会写明计入他们的合集，报价时 Flap 必须仍然允许该合集。如有首笔买入，发射钱包也必须是这样的持有者。
- 可以与 BNB、USDT、USD1 或 USDC 配对交易，这些也是 binference 在 Flap 曲线上交易所用的配对资产，前提是报价时 Flap 仍接受以该配对发射。除地址锁定外，Flap 不收发射手续费。
- 首笔买入在创建调用内进行，链上没有最低数量。卡片显示前，模拟会确保它达到最低数量，卡片也会就此提醒你。
- 在这些设置之前创建的发射钱包仍可像以前一样发射带交易税的代币。从它发射普通代币或使用地址锁定时，会以 `ceiling_lacks_call` 停止，直到你用所有者密钥运行 `binference ceiling set` 为它加入 Flap 的新调用。

在终端发射一个带地址锁定和首笔买入的普通代币：

```sh
binference launch --venue flap --name "Moon Cat" --symbol MCAT --picture ./cat.png \
  --first-buy 0.1 --set tokenKind=plain --set dividendMinimum=10000 --set saltLock=true
```

### four.meme

- binference 用 four.meme 登录消息的一次签名，让你的发射钱包登录 four.meme；只有发射钱包的上限允许这条消息，其他都不允许。随后它上传图片和文字，four.meme 只为你的发射钱包签署创建调用。
- four.meme 的签名有效 90 秒，因此卡片会在此前 20 秒关闭，也就是打开后约一分钟：请在卡片过期前确认。如果剩余时间不足 30 秒，发射会在卡片出现前以 `create_lapsing` 停止，不发送任何内容：请重新开始。
- 设置：标签（`label`：`meme`、`ai`、`defi`、`games`、`infra`、`deSci`、`social`、`depin`、`charity` 或 `others`），以及防狙击费（`antiSniperFee`），开启后最初几个区块内的买入要付高额费用，并逐块下降；你的首笔买入不付。
- 带税代币设置买入税和卖出税（`buyTaxBps`、`sellTaxBps`），每项 1%、3%、5% 或 10%，并分给 `burnShareBps`、`dividendShareBps`（持有者）、`liquidityShareBps`、`recipientShareBps`（支付到 `taxRecipient`，一个在 binference 之外的地址），以及慈善份额 `giggleCharityShareBps` 和 `binanceCharityShareBps`。各份额为整数百分比，合计 100%；为 0 的份额不要填写。持有至少 `dividendMinimum` 枚代币的持有者参与分红，格式为 1 到 9 的一位数字后跟至少四个零，例如 `100000`。
- 可以与 four.meme 公开配置中开放的任何募集代币配对，例如 BNB、USDT 或 USD1。它尚未开放的募集代币会在上传任何内容前以 `pair_closed` 停止。报价时读取 TokenManager2 的发射手续费。
- 首笔买入在创建调用内进行，链上没有最低数量。卡片显示前，模拟会确保它达到最低数量，卡片也会就此提醒你。
- four.meme 拒绝上传时，发射会在卡片出现前停止，并说明原因和你的下一步：来自你的机器或地区的请求（`upload_region`；设置 `network.proxy`）、来自本机的发射过多（`upload_busy`；等约 3 分钟）、图片（`upload_picture`）、已关闭的募集代币（`upload_pair_closed`）、某项设置（`upload_settings`），或文字或链接（`upload_words`）。
- four.meme 按其公开配置公布的募集额签名创建调用。签名的募集额与公布的相差超过 5%，或在该募集额下首次买入得到的少于卡片所示，发射会在卡片出现前以 `raise_moved` 停止：请重新开始。
- 以代币配对时，创建调用之前会先对 TokenManager2 做一次精确授权。如果之后创建调用在链上失败，通知会写明仍然有效的授权及其被授权方：请让你的 Agent 撤销它，或由新的发射重新设置它。

### Genius.fun

- Genius.fun 没有图片上传接口：请提供一个你自己托管的图片地址，`ipfs://` 或 `https://`。binference 从不打开它。
- 指定创建者费用接收地址，即领取每笔交易手续费中创建者部分的地址。它不能是你的任何 Agent 钱包，因为 binference 无法领取这些费用。
- 可以与 BNB、USDT 或 USDC 配对交易。发射手续费在报价时从 Genius.fun 的合约读取。
- 首笔买入在链上保留最低数量。

### Brew

- 图片直接写入创建调用，因此必须很小：图片和文字共用 2,048 字节。
- 代币从一个手续费为 1% 的交易池开始，全部 1,000,000,000 的供应量放在一个价格区间内，锁定在 Brew 的锁仓合约中。起始市值为 8 BNB、5,000 USDT 或 USDC，其他配对资产则按 binference 的价格约为 $5,000，除非你另行指定。
- 指定交易池手续费的接收地址，或者开启持有者奖励：这样交易池手续费中创建者的部分会用于买入该代币并永久销毁。
- 可以与 BNB、USDT、USDC、FDUSD、BTCB、ETH、Cake、slisBNB 或 USD1 配对交易。发射手续费在报价时从 Brew 的合约读取。
- 每张 Brew 卡片都会提醒：Brew 的网站称其不向美国公民提供服务。

## 发射停止时

- [`launchStopped`](/zh-cn/reference/notices/#launchstopped)：发射在显示卡片之前结束，例如没有等到固定。
- [`launchNotSigned`](/zh-cn/reference/notices/#launchnotsigned)：你确认之后、签名之前 binference 停止了。没有创建代币。
- [`launchStepUnsent`](/zh-cn/reference/notices/#launchstepunsent)：地址锁定或授权已上链，但创建调用从未签名。通知会写明不会退回的锁定费用，以及发射台仍可以花费的数量。

停止之后，binference 从不再为这次发射签名。如果你仍想发射，请重新提议。

## 另请参阅

- [命令](/zh-cn/reference/commands/)：`wallet create --launch`。
- [自动订单和提醒](/zh-cn/guides/auto-orders/)：发射提醒。
- [安全](/zh-cn/guides/safety/)：上限。
