import { describe } from "bun:test";
import xuanwuPolicyExtension from "./xuanwuPolicyExtension.ts";

import { registerResponseCommandIdData } from "./providerResponseCommandIdData.cases.ts";
import { registerReadSessionPiSessionTranscript } from "./providerReadSessionPiSessionTranscript.cases.ts";
import { registerSession } from "./providerSession.cases.ts";
import { registerApprovalBridgeLoadFailureIsTerminal } from "./providerApprovalBridgeLoadFailureIsTerminal.cases.ts";
import { registerManifestNativeReadList } from "./providerManifestNativeReadList.cases.ts";



describe("P10: Pi RPC transport 协议", () => {
  registerResponseCommandIdData();
});

describe("P10: Pi executor（fake transport）", () => {
  registerReadSessionPiSessionTranscript();
  registerSession();
  registerApprovalBridgeLoadFailureIsTerminal();
});

describe("P10: Pi factory 与 manifest", () => {
  registerManifestNativeReadList();
});
