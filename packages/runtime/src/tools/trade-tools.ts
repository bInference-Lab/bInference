import { BinferenceError } from "@binference/core";
import { createFormatter } from "@binference/i18n";
import {
  type BridgeTerms,
  bridgeTermsSchema,
  type BuyTerms,
  buyTermsSchema,
  type ClaimTerms,
  claimTermsSchema,
  type IntentRequest,
  orderProposalAnswer,
  type OrderTerms,
  orderTermsSchema,
  proposalAnswer,
  type RevokeApprovalTerms,
  revokeApprovalTermsSchema,
  type SellTerms,
  sellTermsSchema,
  type SendTerms,
  sendTermsSchema,
  type StakeTerms,
  stakeTermsSchema,
  type SwapTerms,
  swapTermsSchema,
} from "@binference/protocol";
import { z } from "zod";
import type { ToolOutcome, ToolRunContext } from "../loop/turn-records.js";
import { agentToolTexts } from "./agent-tool-texts.js";
import { type AgentTool, defineTool } from "./define-tool.js";
import { withTokenSymbols } from "./token-symbols.js";
import { failedAnswer, isEngineRefusal, isRefusedState } from "./tool-answer.js";
import type { AgentToolParts, ToolClient } from "./tool-client.js";

// The agent's propose tools (runtime spec, sections 5.1 and 6.1). The model gives the terms and
// its reason; the tool names the agent of its turn and no wallet, so the engine picks it: the
// agent's launch wallet for a live trade on a launch's own curve, else its default wallet
// (decisions 0217 and 0218). Each call sends the call's key as its idempotency key, so a resend on
// a new connection returns the first intent. The answer names the intent or the order and says
// it waits for the owner, and nothing more: the card speaks for the proposal, and the next turn
// reads its outcome. It never waits for the tap.

// A refusal the engine answered is a result; anything uncertain throws, so the loop takes the
// proposal's outcome as unknown and never sends it again.
function refusedOrThrow(tool: string, error: BinferenceError): ToolOutcome {
  if (!isEngineRefusal(error)) {
    throw error;
  }
  return failedAnswer(tool, error);
}

async function proposeIntent(
  client: ToolClient,
  request: IntentRequest,
  { signal, idempotencyKey }: ToolRunContext,
): Promise<ToolOutcome> {
  try {
    const intent = await client.call("intent/propose", request, { signal, key: idempotencyKey });
    return { text: proposalAnswer(intent), isError: isRefusedState(intent.state) };
  } catch (error) {
    if (error instanceof BinferenceError) {
      return refusedOrThrow(request.kind, error);
    }
    throw error;
  }
}

function swapTool({ agent, client }: AgentToolParts): AgentTool {
  return defineTool<SwapTerms>({
    name: "swap",
    kind: "propose",
    description: agentToolTexts.swap,
    args: swapTermsSchema,
    run: async (terms, context) =>
      proposeIntent(client, { ...terms, agent, kind: "swap" }, context),
  });
}

function buyTool({ agent, client }: AgentToolParts): AgentTool {
  return defineTool<BuyTerms>({
    name: "buy",
    kind: "propose",
    description: agentToolTexts.buy,
    args: buyTermsSchema,
    run: async (terms, context) => proposeIntent(client, { ...terms, agent, kind: "buy" }, context),
  });
}

function sellTool({ agent, client }: AgentToolParts): AgentTool {
  return defineTool<SellTerms>({
    name: "sell",
    kind: "propose",
    description: agentToolTexts.sell,
    args: sellTermsSchema,
    run: async (terms, context) =>
      proposeIntent(client, { ...terms, agent, kind: "sell" }, context),
  });
}

function sendTool({ agent, client }: AgentToolParts): AgentTool {
  return defineTool<SendTerms>({
    name: "send",
    kind: "propose",
    description: agentToolTexts.send,
    args: sendTermsSchema,
    run: async (terms, context) =>
      proposeIntent(client, { ...terms, agent, kind: "send" }, context),
  });
}

function bridgeTool({ agent, client }: AgentToolParts): AgentTool {
  return defineTool<BridgeTerms>({
    name: "bridge",
    kind: "propose",
    description: agentToolTexts.bridge,
    args: bridgeTermsSchema,
    run: async (terms, context) =>
      proposeIntent(client, { ...terms, agent, kind: "bridge" }, context),
  });
}

// Always a card, never auto mode: the engine revokes only a spender its registry lists and the
// wallet's ceiling names, and refuses any other before the card (decision 0309).
function approvalRevokeTool({ agent, client }: AgentToolParts): AgentTool {
  return defineTool<RevokeApprovalTerms>({
    name: "approval_revoke",
    kind: "propose",
    description: agentToolTexts.approval_revoke,
    args: revokeApprovalTermsSchema,
    run: async (terms, context) =>
      proposeIntent(client, { ...terms, agent, kind: "revokeApproval" }, context),
  });
}

// A staking move's tool, one per action: the tool names the action and the model the rest.
function stakingTool({ agent, client }: AgentToolParts, action: "stake" | "unstake"): AgentTool {
  return defineTool<StakeTerms>({
    name: action,
    kind: "propose",
    description: agentToolTexts[action],
    args: stakeTermsSchema,
    run: async (terms, context) =>
      proposeIntent(client, { ...terms, agent, kind: "stake", action }, context),
  });
}

function claimTool({ agent, client }: AgentToolParts): AgentTool {
  return defineTool<ClaimTerms>({
    name: "claim",
    kind: "propose",
    description: agentToolTexts.claim,
    args: claimTermsSchema,
    run: async (terms, context) =>
      proposeIntent(client, { ...terms, agent, kind: "stake", action: "claim" }, context),
  });
}

/**
 * What `order_create` takes: the order, one of six kinds. A model's tool takes an object at its
 * root, so the order's union sits in one field.
 */
interface OrderCreateArgs {
  readonly order: OrderTerms;
}

const orderCreateArgs: z.ZodType<OrderCreateArgs> = z.strictObject({ order: orderTermsSchema });

// A refusal whose next step the agent should pass on to the owner, in the owner's English words.
const english = createFormatter({ locale: "en", timeZone: "UTC" });
const orderRefusals: Readonly<Record<string, string>> = {
  "order.expiry_limit": `order_create failed with order.expiry_limit: ${english.message("error.order.expiry_limit")}`,
};

function orderCreateTool({ agent, client }: AgentToolParts): AgentTool {
  return defineTool<OrderCreateArgs>({
    name: "order_create",
    kind: "propose",
    description: agentToolTexts.order_create,
    args: orderCreateArgs,
    run: async ({ order: terms }, { signal, idempotencyKey }) => {
      try {
        const request = { ...terms, agent };
        const order = await client.call("order/create", request, { signal, key: idempotencyKey });
        return { text: orderProposalAnswer(order), isError: false };
      } catch (error) {
        if (error instanceof BinferenceError) {
          const text = orderRefusals[error.code];
          return text === undefined
            ? refusedOrThrow("order_create", error)
            : { text, isError: true };
        }
        throw error;
      }
    },
  });
}

/** The agent's propose tools, in the order the model sees them. */
export function tradeTools(parts: AgentToolParts): readonly AgentTool[] {
  return [
    withTokenSymbols(swapTool(parts), [["from"], ["to"]], parts),
    withTokenSymbols(buyTool(parts), [["token"], ["spend", "asset"]], parts),
    withTokenSymbols(sellTool(parts), [["token"], ["receive"]], parts),
    withTokenSymbols(sendTool(parts), [["amount", "asset"]], parts),
    approvalRevokeTool(parts),
    orderCreateTool(parts),
    stakingTool(parts, "stake"),
    stakingTool(parts, "unstake"),
    claimTool(parts),
    withTokenSymbols(bridgeTool(parts), [["amount", "asset"]], parts),
  ];
}
