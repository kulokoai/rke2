import { NextResponse } from "next/server";
import {
  CHAT_MODEL_OPTIONS,
  formatChatModelDisplayLabel,
  getOllamaChatModelGeneral,
  getOllamaChatModelPhi4
} from "@/lib/chat/modelConfig";

const DEFAULT_NODE_RED_URL = "http://localhost:1880";

function getNodeRedUrl() {
  return process.env.NEXT_PUBLIC_API_BASE_URL || DEFAULT_NODE_RED_URL;
}

export async function GET() {
  const url = `${getNodeRedUrl().replace(/\/$/, "")}/query`;
  const chatModelGeneral = getOllamaChatModelGeneral();
  const chatModelPhi4 = getOllamaChatModelPhi4();

  // SYS-30: this is the UI process's own liveness (the compose healthcheck
  // and deploy.sh read `ok`) plus its env-configured settings. It contacts
  // NOTHING — not Node-RED, not the API — so `ok` means "this Next.js
  // server answered", never "the appliance is healthy". Service health for
  // administrators is GET /api/dashboard/health (kuloko-api), and the chat
  // badge prefers the catalog default over the env model names below.
  return NextResponse.json({
    ok: true,
    probes: [],
    scope: "ui-process",
    nodeRedBaseUrl: getNodeRedUrl(),
    expectedQueryEndpoint: url,
    chatModelGeneral,
    chatModelPhi4,
    chatModelLabel: formatChatModelDisplayLabel(chatModelGeneral),
    chatModelOptions: CHAT_MODEL_OPTIONS.map((option) => ({
      ...option,
      label: formatChatModelDisplayLabel(option.id)
    }))
  });
}
