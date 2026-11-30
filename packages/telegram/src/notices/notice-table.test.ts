import { messages } from "@binference/i18n";
import { noticeTable } from "@binference/i18n/testing";
import { describe, expect, it } from "vitest";
import { ownerId } from "../testing/update-fixtures.js";
import { asRead, sentNoticeTable } from "./notice-table-fixtures.js";

const paper = String.fromCodePoint(0x1f9ea);
const done = String.fromCodePoint(0x2705);
const warning = String.fromCodePoint(0x26a0, 0xfe0f);
const red = String.fromCodePoint(0x1f534);
const green = String.fromCodePoint(0x1f7e2);

// Every notice of spec 4, section 4, with sections 4.2 and 4.3, as the owner reads it in English.
const expected: Readonly<Record<string, string>> = {
  "notice.fill": `${paper} ${done} Take-profit filled: sold 1.65 FAKE for $12.40 at $0.0000075`,
  "notice.skipped": `${warning} Stop-loss skipped: the wallet holds too little of this token. The order stays active.`,
  "notice.lowGas": `${warning} Main has 0.001 FAKE left for network fees. Add BNB.`,
  "notice.orderExpiring": "Limit order ends Oct 11, 2026, 09:30:00",
  "notice.daily": [
    "Daily summary for main, the last 24 hours",
    `${red} Live: $1,200.00, +$50.00 in 24 hours; realized P&L +$12.40`,
    `${paper} Paper: $600.00; realized P&L $0.00`,
    "Auto orders: 1 filled, 1 skipped, 2 open",
    "Model spend: $1.20, against a daily model budget of $3.00",
    "1 card waits for your answer",
    "1 skip: the wallet holds too little of this token",
  ].join("\n"),
  "notice.frozen": `${red} main is frozen from Telegram. Unfreeze on the Safety screen of the console or the Mini App, or with \`binference unfreeze\` in the terminal.`,
  "notice.unfrozen": `${green} main is unfrozen from the console.`,
  "notice.breakerPulled": `${red} bInference pulled its breaker, so every agent it runs is frozen: the cards that waited were cancelled and auto orders paused. Your funds stay in your wallets, and a rescue to your rescue address still works. You will be told when it lifts.`,
  "notice.breakerLifted": `${green} bInference lifted its breaker: your agents can trade again, but your own freeze still holds main, second. Unfreeze them when you want them to trade.`,
  "notice.breakerApprovalLeft": `${warning} A trade stopped part way while bInference's breaker held it, and the approval its first step gave still stands: 0x10ED…024E may still spend up to 1.8 FAKE from 0x9F3c…41aB. If you no longer want that, revoke the approval.`,
  "notice.rescue": `${red} Rescue confirmed: moving everything to 0x9F3c…41aB, but 0.002 FAKE stays in each wallet to pay network fees`,
  "notice.newDevice": "A new console device was paired: Laptop",
  "notice.signInsLocked": `${warning} Too many failed attempts to sign in with the console device Laptop, so binference refuses them until Oct 11, 2026, 09:30:00. None of them signed in.`,
  "notice.limitChange":
    "Limit changed by the CLI: the per-trade cap changes at Oct 11, 2026, 09:30:00. Not you? Cancel now.",
  "notice.limitChangeCancelled":
    "Limit change cancelled for the 24-hour cap; the limit in effect stays",
  "notice.ceilingChange": `${warning} The owner key changed the ceiling of main's wallets from the CLI: the most one contract call may carry. Not you? Freeze now.`,
  "notice.dayCapAdded":
    "A 24-hour cap on approvals of ETH now holds main's wallets. Until this change, approvals of ETH had no 24-hour cap.",
  "notice.rescueBridged":
    "Once your new rescue address 0x9F3c…41aB takes effect at Oct 11, 2026, 09:30:00, bridges from main's wallets may pay it on Base, Arbitrum: it holds no code there or on its own chain, so it is most likely a plain wallet with the same key there.",
  "notice.signerRevoked": `${warning} The owner key removed the agent key of signer office-mac from every wallet, from the CLI. The machine that held it signs nothing more. Not you? Freeze now.`,
  "notice.sendLevel": "Send level 2 → 1 at Oct 11, 2026, 09:30:00",
  "notice.sendLevelCancelled": "Send level change to 0 cancelled; it stays 2",
  "notice.rescueStopped": `${red} A rescue stopped part way: the rescue address changed while it ran. What was not sent stays in the wallets. Check them, then start a rescue again.`,
  "notice.rescueAddress": `${warning} Rescue address changes to 0x9F3c…41aB at Oct 11, 2026, 09:30:00. Not you? Cancel now.`,
  "notice.rescueAddressCancelled": "Rescue address change to 0x9F3c…41aB cancelled",
  "notice.ceilingOutdated": `${warning} The wallets' ceilings still let sends pay 0x9F3c…41aB. Run \`binference rescue set\` with the owner key to update them.`,
  "notice.plainSecret": `${warning} A secret is written as plain text in config. Run \`binference check --fix\`.`,
  "notice.budget":
    "main used today's model budget ($3.00). Chat resumes Oct 11, 2026, 09:30:00; orders keep running.",
  "notice.scheduleSet":
    "New schedule for main, set from Telegram, next run Oct 11, 2026, 09:30:00: Review my portfolio.",
  "notice.scheduleCancelled": "Schedule of main cancelled by the agent: Review my portfolio.",
  "notice.shellAllowed":
    "2 commands are now allowed from Telegram, in /srv/project: git log -1; head -n 3",
  "notice.shellDisallowed":
    "A command is no longer allowed, removed from the CLI: git status in /srv/project",
  "notice.loop": "main repeated the same step and was stopped",
  "notice.watcherLag": `${warning} Prices on BNB Smart Chain are read 14 blocks behind the chain, so auto orders may fill late. Add a paid RPC under \`chains.rpc\` in config.json5, or check this machine's network.`,
  "notice.watcherUnpriced": `${warning} Price watching on BNB Smart Chain has no price for 2 watched tokens, 0x9F3c…41aB first, so their auto orders cannot trigger until a price returns. A price comes from a launchpad curve, or a PancakeSwap pool that trades at least $1,000 of WBNB or a stablecoin.`,
  "notice.walletOverflow": `${warning} Whale's trades in 3 blocks were too many to read; copy orders and alerts missed them.`,
  "notice.watcherStopped": `${red} Price watching on BNB Smart Chain stopped on a fault and starts again by itself; auto orders there fill nothing until it does. Run \`binference logs\` to see why.`,
  "notice.resumed":
    "Engine was off 2 hours: 3 orders checked, 1 filled, 2 skipped\n" +
    "1 skipped: the price now does not reach its trigger price; the order waits on\n" +
    "1 skipped for other reasons",
  "notice.update":
    "binference 2027.1.0 is out. Run `binference update`. What changed: Stop-loss orders fill faster",
  "notice.updateBare":
    "binference 2027.1.0 is out. To install it, run binference stop, then npm install --global " +
    "binference@2027.1.0, then binference start.",
  "notice.updated": "binference is now 2027.1.0. What changed: Stop-loss orders fill faster",
  "notice.updatedBare": "binference is now 2027.1.0.",
  "notice.updateRolledBack": `${warning} binference 2027.1.0 did not pass after the update, so binference went back to 2026.12.2. Your settings and records are as they were before the update; messages and alerts that came while it was checked are not kept.`,
  "notice.backupFailed": `${warning} Last night's backup failed: its second copy in backups.copyTo could not be written`,
  "notice.locked": `${red} binference restarted and is locked. Run \`binference unlock\`.`,
  "notice.restarted": "binference restarted, as you asked, and serves again.",
  "notice.restartedForConfig":
    "binference restarted to apply your settings and serves again: models.imageMaking, engine.port.",
  "notice.signerStopped": `${red} The signer stopped, so binference signs nothing. Fix what \`binference logs\` shows, then run \`binference unlock\`.`,
  "notice.skillProposed": `main proposes the skill "dip-buyer". Its scan found problems, so it cannot be applied as it stands. Review it with /skills, in the console, or with \`binference skill show skp_0190f1c2-3a4b-7c5d-8e6f-000000000001\`.`,
  "notice.skillApplied": `Skill "dip-buyer" of main was applied from telegram. It loads from the agent's next turn.`,
  "notice.skillRejected": `The proposal for skill "dip-buyer" of main was rejected from cli.`,
  "notice.skillHeld": `${warning} Skill "dip-buyer" in the workspace of main is new or changed, so it does not load until you accept it. Check its files, then accept it with /skills, in the console, or with \`binference skill accept dip-buyer\`.`,
  "notice.skillAccepted": `Skill "dip-buyer" of main was accepted from console as its files are now. It loads from the agent's next turn.`,
  "notice.signerRefused": `${warning} The signer refused to sign a step of a trade: its amounts are not the trade's. Nothing was sent for it.`,
  "notice.daySums": `${warning} Not sent: it would pass your 24-hour cap of 10 FAKE on BNB Smart Chain, of which 9.5 FAKE is used. Room frees at Oct 11, 2026, 09:30:00. To raise the cap, change it on binference.io.`,
  "notice.privyUnreachable": `${red} binference could not reach Privy for five minutes after it started, so it stays locked. Check this machine's network, then run \`binference unlock\`.`,
  "notice.webhookPortTaken": `${warning} binference cannot take alerts for your alert rules: port 7457 is in use. Set \`engine.webhookPort\` in config.json5 to a free port, then restart binference.`,
  "notice.webhookRotated":
    'The URL of alert rule "BNB breakout" changed from the CLI; the old one no longer works. Not you? Delete the rule now.',
  "notice.pluginHostRefused": `${warning} Plugin fear-index tried to reach \`other.example.net\`, which it does not declare. binference refused it.`,
  "notice.pluginStopped": `${red} Plugin fear-index crashed 5 times in 10 minutes, so binference stopped it. Enable it again with \`binference plugin enable fear-index\`.`,
  "notice.pluginHostsHeld":
    "Plugin fear-index asked for 3 more hosts it does not declare in the last hour. binference refused them all.",
  "notice.pluginStalled": `${warning} Plugin fear-index stopped reading what binference sent it, so binference ended it. It starts again on its own.`,
  "notice.pluginChanged": `${red} Plugin fear-index did not start: its files are no longer the ones you added. Remove it with \`binference plugin remove fear-index\` and add it again.`,
  "notice.pluginRevoked": `${red} bInference revoked the listing of plugin fear-index 1.2.0, so binference turned this version off. Remove it, or add a version bInference lists.`,
  "notice.pluginsHeld": `${warning} binference cannot check bInference's plugin listings right now, so it stopped your plugins until it can. They start again on their own.`,
  "notice.pluginSandboxOff": `${red} Community plugins cannot run on this machine: a plugin could start a program. Run \`binference check\` to see the fix.`,
  "notice.configInvalid": `${warning} binference kept the settings it runs on: config.json5 has a value telegram.mode does not take. Run \`binference check\` to see the fix.`,
  "notice.configChanged": "Settings changed in config.json5: owner.locale. They apply now.",
  "notice.unknownTx": `${warning} Main's nonce 42 was used by a transaction binference did not sign`,
  "notice.fillDiffers": `${warning} A trade settled more than 1% away from its simulation. Check the trade.`,
  "notice.blockShared": `${warning} Two trades of Main landed in one block, so its positions and P&L may count the coin that block paid it twice. Check the wallet.`,
  "notice.fillUnknown": `${warning} A trade settled, but no RPC can say what it received any more. Add a tracing RPC to the config and restart binference to finish it.`,
  "notice.notSigned": `${warning} A trade was cancelled before its first transaction was signed. Nothing was sent.`,
  "notice.confirmationLapsed": `${warning} A trade was not sent: its confirmation ran out before it could go out. Nothing was signed.`,
  "notice.feeAboveCap": `${warning} A trade waited because the network fee was above your cap, and its confirmation ran out. Confirm it again on its new card, or cancel it.`,
  "notice.launchUnsent": `${warning} A trade on a launch's curve was not sent: the launchpad no longer holds the token on that curve, as after its graduation. Nothing was signed.`,
  "notice.nameMoved": `${warning} A send to alice.bnb was not signed: the name now points to 0x2bA6…3c71, not 0x71C7…976F as on its card. Nothing was sent. Check the name, then propose the send again.`,
  "notice.claimReady": "2 FAKE you unstaked from 0x71C7…976F can be claimed now",
  "notice.claimedElsewhere":
    "2 FAKE you unstaked from 0x1adB…7fE6 was claimed outside binference and is back in your wallet",
  "notice.stakeMintedFewer": `${warning} Your stake of 2 FAKE with Pool landed after its rate moved: it minted 1.8 FAKE, less than the 1.81 FAKE its card promised. binference booked the 1.8 FAKE it minted.`,
  "notice.stakeApprovalLeft": `${warning} Your unstake from Pool stopped after its approval landed: Pool may still take 1.8 FAKE from this wallet, but only for an unstake the wallet itself asks for. Propose the unstake again if you still want it; it sets the approval anew.`,
  "notice.bridgeLate": `${warning} Your bridge of 20 FAKE to Base has not arrived after 2 hours. binference keeps checking. fake-cross's status: View on bridge.test`,
  "notice.bridgeArrived": `${done} Your late bridge to Base arrived: 0x71C7…976F received 19.96 FAKE`,
  "notice.bridgeRefunded": `${warning} fake-cross did not deliver your bridge to Base and paid 20 FAKE back to Main`,
  "notice.identityMismatch": `${warning} The identity registration of main landed, but the registry does not read back the account and registration file its card showed, so binference stored no identity. Check the registry before you rely on it.`,
  "notice.identityDuplicate": `${warning} A second identity registration of main landed, but binference keeps one identity per agent, so it stored none for this one. The wallet holds two identities now; check the registry.`,
  "notice.bridgeLapsed": `${warning} Your bridge to Base was not sent before its confirmation ran out: its quote expired, so propose it again. Nothing was signed.`,
  "notice.bridgeKeyNeeded": `${warning} fake-cross no longer says where your bridges stand without an API key it accepts. Until you set one, binference cannot tell when they arrive, and tells you of each one still out after 2 hours. Set venues.keys.fake-cross in config.json5 to a key from fake-cross's dashboard, then restart binference.`,
  "notice.rescueNotBridged":
    "Bridges from main's wallets do not pay your rescue address 0x9F3c…41aB on Base: it holds code there or on its own chain, so the same address there may not be yours. To bridge there, save an address you control on Base in the address book with your owner key.",
  "notice.launchStopped": `${warning} The launch of MCAT on pad stopped: the launchpad's signature would run out before you could confirm, so no transaction was signed, though it may already hold the picture. Start the launch again for a card with about a minute.`,
  "notice.stepUnsent": `${warning} A trade stopped part way: an earlier step landed on chain, but a later one was never signed. Check the wallet.`,
  "notice.launchNotSigned": `${warning} The launch of MCAT on pad stopped after you confirmed it: binference stopped before it signed the launch, and it never signs after a stop. No token was made and nothing was sent. Its picture and words may already be public on the launchpad. Propose the launch again if you still want it.`,
  "notice.launchStepUnsent": `${warning} The launch of MCAT on pad stopped part way: the launchpad's signature ran out before binference could sign the create call. No token was made. Its step that reserved the token's address landed and paid the launchpad 0.01 FAKE, which stays spent, as does the network fee. Its approval landed, so the launchpad may still spend 6 FAKE from the launch wallet through 0x5c95…762b: ask your agent to revoke that approval, or a new launch sets it again. Its picture and words may already be public on the launchpad. Propose the launch again if you still want it.`,
  "notice.stepDropped": `${warning} A trade was stuck and did not go through. Nothing moved, and the wallet is free again.`,
  "notice.stepDroppedPartWay": `${warning} A trade stopped part way: an earlier step landed on chain, but a later one was stuck and did not go through. The wallet is free again. Check the wallet.`,
  "notice.droppedLanded": `${red} A trade binference reported as stuck went through after all. binference has now counted it toward your limits and positions. Check the wallet.`,
  "notice.walletHeld": `${warning} A transaction of Main is stuck, so the wallet's later trades wait behind it. binference keeps sending it until a block holds it or every relay drops it.`,
  "notice.orderOverfilled": `${red} Stop-loss filled more often than it allows: 2 fills of 1. Check the wallet and the order.`,
  "notice.fillUnvalued": `${warning} Limit order filled on chain, but its trade cannot be valued yet. binference counted the fill on the order and keeps trying to value it.`,
  "notice.launchFailedPartWay": `${warning} The launch of MCAT on pad failed part way: its create call reverted on chain, so no token was made. Its step that reserved the token's address landed and paid the launchpad 0.01 FAKE, which stays spent, as does the network fee. Its approval landed, so the launchpad may still spend 6 FAKE from the launch wallet through 0x5c95…762b: ask your agent to revoke that approval, or a new launch sets it again. Its picture and words may already be public on the launchpad. Propose the launch again if you still want it.`,
  "notice.fillsFailing": `${warning} Take-profit stopped: its last 5 fills failed on chain. Check the token, and make a new order if you still want one.`,
  "notice.approvalReset": `${warning} A trade could not finish its last steps, so binference set the approval it had given for PEPE back to zero.`,
  "notice.approvalMode": "main is now in auto mode, from the CLI",
  "notice.alertPrice":
    "PEPE is at or above $0.00001: now $0.000011\nmain is looking into it.\n3 more matches did not wake main: at most 10 wake-ups an hour.",
  "notice.alertWallet": "Whale sold 2M PEPE, 40% of its holding, for $22.10",
  "notice.alertLaunch":
    "New launch passed your filters: PEPE 0x6982…1933 · Pad · 3 min ago · curve 42% · tax 1% · 2 insider wallets · creator's other launches in 30 days: 0",
  "notice.alertHeld": "main · 12 more matches this hour, see the console",
  "notice.copyHeld": "main · 12 more copy trades skipped this hour, see the console",
  "notice.webhookHeld":
    'main · Alert rule "BNB breakout": 12 more fills or skips this hour, see the console',
  "notice.webhookSkipped": `${warning} Alert rule "BNB breakout" skipped an alert: it could not start within a minute of its time, so it is not made up later. The rule stays active.`,
  "notice.webhookRuleCancelled": `${warning} Alert rule "BNB breakout" ended: you withdrew its fill before it was sent, and nothing was traded. The rule is deleted, so its URL takes no more alerts.`,
  "notice.webhookRuleFailing": `${warning} Alert rule "BNB breakout" ended: its last 5 fills failed on chain. The rule is deleted, so its URL takes no more alerts. Check the token, and make a new rule if you still want one.`,
  "notice.ordersEnded": "Take-profit sold all your PEPE, so your 2 other exit orders on it ended",
  "notice.exitEnded": "Trailing stop on PEPE ended: the wallet holds none of it any more",
};

describe("every notice in the owner's chat, in English", () => {
  it("holds one notice of each key the catalog has, and no other", () => {
    const catalog = Object.keys(messages.en).filter((key) => key.startsWith("notice."));
    expect(Object.keys(noticeTable).toSorted()).toStrictEqual(catalog.toSorted());
  });

  it("sends each notice to the owner's chat as the spec words it", async () => {
    const sent = await sentNoticeTable("en");
    expect(sent.chats).toStrictEqual([ownerId]);
    expect(sent.texts).toStrictEqual(asRead(expected));
  });
});
